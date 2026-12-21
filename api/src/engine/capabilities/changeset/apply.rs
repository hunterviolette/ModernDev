use std::{fs, path::{Path, PathBuf}, process::Command, time::Instant};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::engine::capabilities::{
    changeset::persistence::{
        insert_changeset_log_from_result,
        ChangesetAttemptContext,
        ChangesetFileEffectLog,
    },
    inference::model_output::extract_json_object_slice,
};
use crate::engine::capabilities::registry::{
    find_result,
    CapabilityContext,
    CapabilityInvocation,
    CapabilityInvocationRequest,
    CapabilityResult,
};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ApplyChangesetTarget {
    pub repo_ref: String,
    #[serde(default = "default_apply_git_ref")]
    pub git_ref: String,
}

fn default_apply_git_ref() -> String {
    "WORKTREE".to_string()
}

fn parse_apply_changeset_target(payload: Value) -> Result<ApplyChangesetTarget> {
    serde_json::from_value(payload).context("invalid apply_changeset target payload")
}

fn resolve_apply_changeset_target(ctx: &CapabilityContext<'_>, config: Value) -> Result<ApplyChangesetTarget> {
    let repo_resource = ctx
        .local_state
        .get("resources")
        .and_then(|v| v.get("repo"))
        .cloned()
        .unwrap_or_else(|| json!({
            "repo_ref": ctx.repo_ref,
            "git_ref": "WORKTREE"
        }));

    let capability_state = ctx
        .local_state
        .get("capabilities")
        .and_then(|v| v.get("changeset"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let mut payload = if config.is_null() || config == json!({}) {
        capability_state
    } else {
        config
    };

    if !payload.is_object() {
        payload = json!({});
    }

    if let Some(obj) = payload.as_object_mut() {
        if !obj.contains_key("repo_ref") {
            obj.insert(
                "repo_ref".to_string(),
                repo_resource
                    .get("repo_ref")
                    .cloned()
                    .unwrap_or_else(|| Value::String(ctx.repo_ref.to_string())),
            );
        }
        if !obj.contains_key("git_ref") {
            obj.insert(
                "git_ref".to_string(),
                repo_resource
                    .get("git_ref")
                    .cloned()
                    .unwrap_or_else(|| Value::String("WORKTREE".to_string())),
            );
        }
    }

    parse_apply_changeset_target(payload)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct ChangeSetPayload {
    version: u32,
    #[serde(default)]
    description: String,
    operations: Vec<Operation>,
}

#[derive(Debug, Clone, Serialize)]
struct FailingFileReport {
    path: String,
    operation_index: usize,
    operation_kind: String,
    failed_actions: Vec<EditActionFailure>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Operation {
    Write { path: String, contents: String },
    Delete { path: String },
    Move { from: String, to: String },
    Edit { path: String, changes: Vec<EditAction> },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct EditAction {
    action: String,
    #[serde(rename = "match")]
    match_spec: LiteralMatch,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    replacement: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct LiteralMatch {
    #[serde(rename = "type")]
    match_type: String,
    mode: String,
    must_match: String,
    occurrence: usize,
    text: String,
}

#[derive(Debug, Clone, Serialize)]
struct EditActionFailure {
    index: usize,
    action: String,
    error: String,
}

#[derive(Debug, Clone, Serialize, Default)]
struct EditSequenceReport {
    lines: Vec<String>,
    successful_actions: usize,
    failed: Vec<EditActionFailure>,
}

fn unwrap_inference_payload_text(raw: &str) -> String {
    let mut current = raw.trim().to_string();

    for _ in 0..4 {
        let Ok(value) = serde_json::from_str::<Value>(&current) else {
            break;
        };

        let next = value
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| {
                value
                    .get("result")
                    .and_then(|result| result.get("text"))
                    .and_then(Value::as_str)
            })
            .or_else(|| {
                value
                    .get("data")
                    .and_then(|data| data.get("text"))
                    .and_then(Value::as_str)
            });

        let Some(next) = next else {
            break;
        };

        let next = next.trim();
        if next.is_empty() || next == current {
            break;
        }

        current = next.to_string();
    }

    current
}

pub async fn execute(
    ctx: &CapabilityContext<'_>,
    prior_results: &[CapabilityResult],
    config: Value,
) -> Result<CapabilityResult> {
    let inference = find_result(prior_results, "inference");
    let payload_text = inference
        .and_then(|item| item.payload.get("result"))
        .and_then(|value| value.get("text"))
        .and_then(Value::as_str)
        .map(unwrap_inference_payload_text)
        .unwrap_or_default();

    if payload_text.trim().is_empty() {
        return Ok(CapabilityResult {
            ok: false,
            capability: "changeset".to_string(),
            payload: json!({
                "ok": false,
                "error_kind": "payload",
                "summary": "Inference returned an empty ChangeSet payload.",
                "payload_text": payload_text,
            }),
            follow_ups: CapabilityInvocationRequest::None,
        });
    }

    let source = config
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("workflow")
        .to_string();
    let target = resolve_apply_changeset_target(ctx, config)?;
    let run_id = ctx.run_id.to_string();
    let replay = crate::supervisor::archive::begin_changeset(&ctx.state.db, Some(run_id.as_str()), &target.repo_ref).await?;
    let started = Instant::now();

    let result = match normalize_changeset_payload_text(&payload_text) {
        Err(err) => json!({
            "ok": false,
            "error_kind": "payload",
            "mode": "changeset_apply",
            "summary": format!("Invalid ChangeSet payload: {:#}", err),
            "payload_text": payload_text,
            "lines": [format!("ChangeSet payload error :: {:#}", err)],
            "target": {
                "repo_ref": target.repo_ref,
                "git_ref": target.git_ref,
            },
            "stats": {
                "successful_operations": 0,
                "failed_operations": 0,
                "total_operations": 0,
                "successful_actions": 0,
                "failed_actions": 0,
                "total_actions": 0
            }
        }),
        Ok(_) => match execute_changeset_apply(
            PathBuf::from(&target.repo_ref).as_path(),
            &payload_text,
            &target.git_ref,
        ) {
            Ok(result) => result,
            Err(err) => json!({
                "ok": false,
                "error_kind": "apply",
                "mode": "changeset_apply",
                "summary": format!("ChangeSet apply failed: {:#}", err),
                "payload_text": payload_text,
                "lines": [format!("ChangeSet apply error :: {:#}", err)],
                "target": {
                    "repo_ref": target.repo_ref,
                    "git_ref": target.git_ref,
                },
                "stats": {
                    "successful_operations": 0,
                    "failed_operations": 1,
                    "total_operations": 0,
                    "successful_actions": 0,
                    "failed_actions": 1,
                    "total_actions": 1
                }
            }),
        },
    };

    let mut result = result;
    if let Some(obj) = result.as_object_mut() {
        obj.insert("target".to_string(), json!({
            "repo_ref": target.repo_ref,
            "git_ref": target.git_ref,
        }));
    }

    let (replay_delta, replay_error) = match replay.finish() {
        Ok(delta) => (delta, None),
        Err(error) => (None, Some(format!("{:#}", error))),
    };
    if let Some(error) = replay_error.as_ref() {
        result["archive_replay_error"] = json!(error);
    }
    let attempt_id = log_changeset_attempt(
        ctx,
        &target,
        &source,
        &payload_text,
        &result,
        started.elapsed().as_millis().min(i64::MAX as u128) as i64,
        replay_delta,
    ).await?;
    drop(replay);
    if let Some(error) = replay_error {
        bail!("changeset attempt saved but replay capture failed: {}", error);
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("changeset_attempt_id".to_string(), Value::String(attempt_id));
    }

    let ok = result
        .get("ok")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    if !ok {
        let lines = result
            .get("lines")
            .and_then(Value::as_array)
            .map(|lines| {
                lines
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();

        ctx.provide_prompt_text(
            "changeset_apply",
            "ChangeSet apply errors",
            lines,
        );
    }

    let successful_actions = result
        .get("stats")
        .and_then(|stats| stats.get("successful_actions"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    if successful_actions > 0 {
        crate::engine::capabilities::changeset::publish_changeset_event(json!({
            "repo_ref": target.repo_ref,
            "run_id": ctx.run_id.to_string(),
            "changeset_attempt_id": result.get("changeset_attempt_id"),
            "applied_actions": successful_actions
        }));
    }

    let repo_sync_connected = if successful_actions > 0 {
        ctx.state
            .repo_sync
            .outbound_auto_apply_connected(ctx.run_id.to_string().as_str())
            .await
            .unwrap_or(false)
    } else {
        false
    };

    Ok(CapabilityResult {
        ok,
        capability: "changeset".to_string(),
        payload: result,
        follow_ups: if repo_sync_connected {
            CapabilityInvocationRequest::One(CapabilityInvocation {
                capability: "repo_sync_changeset".to_string(),
                config: json!({}),
            })
        } else {
            CapabilityInvocationRequest::None
        },
    })
}

fn applied_line_diff(before: Option<&[u8]>, after: Option<&[u8]>) -> Option<(i64, i64)> {
    if before == after {
        return Some((0, 0));
    }
    let directory = std::env::temp_dir().join(format!("mdev-impact-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&directory).ok()?;
    let old_path = directory.join("before");
    let new_path = directory.join("after");
    let result = (|| {
        fs::write(&old_path, before.unwrap_or_default()).ok()?;
        fs::write(&new_path, after.unwrap_or_default()).ok()?;
        let output = Command::new("git")
            .args(["diff", "--no-index", "--numstat", "--no-ext-diff", "--"])
            .arg(&old_path)
            .arg(&new_path)
            .output()
            .ok()?;
        if !matches!(output.status.code(), Some(0) | Some(1)) {
            return None;
        }
        if output.status.code() == Some(0) {
            return Some((0, 0));
        }
        let text = String::from_utf8(output.stdout).ok()?;
        let fields = text.lines().next()?.split('\t').collect::<Vec<_>>();
        if fields.len() < 3 {
            return None;
        }
        Some((fields[0].parse().ok()?, fields[1].parse().ok()?))
    })();
    let _ = fs::remove_dir_all(&directory);
    result
}

pub fn execute_changeset_apply(repo: &Path, payload_text: &str, git_ref: &str) -> Result<Value> {
    let normalized = normalize_changeset_payload_text(payload_text)?;
    let payload: ChangeSetPayload = serde_json::from_str(&normalized)
        .context("failed to decode normalized changeset")?;

    let total_operations = payload.operations.len();
    let total_actions: usize = payload
        .operations
        .iter()
        .map(|op| match op {
            Operation::Edit { changes, .. } => changes.len(),
            _ => 1,
        })
        .sum();

    let mut lines = Vec::new();
    let mut successful_operations = 0usize;
    let mut successful_actions = 0usize;
    let mut applied_operations = Vec::<Operation>::new();
    let mut first_error = None::<String>;
    let mut lines_added = 0i64;
    let mut lines_removed = 0i64;
    let mut line_stats_complete = true;

    for (idx, op) in payload.operations.iter().enumerate() {
        let index = idx + 1;
        let label = operation_label_with_index(index, op);
        lines.push(label.clone());
        let diff_path = match op {
            Operation::Write { path, .. } | Operation::Delete { path } | Operation::Edit { path, .. } => Some(path.as_str()),
            Operation::Move { .. } => None,
        };
        let before_content = diff_path.and_then(|path| fs::read(repo.join(path)).ok());
        let previous_applied = applied_operations.len();

        match op {
            Operation::Edit { path, changes } => {
                let report = apply_edit_sequence(repo, path, changes)?;
                successful_actions += report.successful_actions;
                lines.extend(report.lines.clone());

                let applied_changes = changes
                    .iter()
                    .enumerate()
                    .filter(|(change_index, _)| {
                        !report
                            .failed
                            .iter()
                            .any(|failure| failure.index == change_index + 1)
                    })
                    .map(|(_, change)| change.clone())
                    .collect::<Vec<_>>();

                if !applied_changes.is_empty() {
                    applied_operations.push(Operation::Edit {
                        path: path.clone(),
                        changes: applied_changes,
                    });
                }

                if report.failed.is_empty() {
                    successful_operations += 1;
                    lines.push(format!("[{}] ok", index));
                } else {
                    if first_error.is_none() {
                        first_error = report
                            .failed
                            .first()
                            .map(|f| format!("edit[{}] {}: {}", f.index, f.action, f.error));
                    }

                    if report.successful_actions > 0 {
                        lines.push(format!(
                            "[{}] PARTIAL: {} passed, {} failed",
                            index,
                            report.successful_actions,
                            report.failed.len()
                        ));
                    } else {
                        lines.push(format!("[{}] FAILED: no edit actions applied successfully", index));
                    }
                }
            }
            _ => match apply_operation(repo, op) {
                Ok(report) => {
                    successful_operations += 1;
                    successful_actions += report.successful_actions;
                    applied_operations.push(op.clone());
                    lines.extend(report.lines.clone());
                    lines.push(format!("[{}] ok", index));
                }
                Err(err) => {
                    let err_text = format!("{:#}", err);
                    if first_error.is_none() {
                        first_error = Some(err_text.clone());
                    }
                    lines.push(format!("[{}] FAILED: {}", index, err_text));
                }
            },
        }

        if applied_operations.len() > previous_applied {
            if let Some(path) = diff_path {
                let after_content = fs::read(repo.join(path)).ok();
                match applied_line_diff(before_content.as_deref(), after_content.as_deref()) {
                    Some((added, removed)) => {
                        lines_added += added;
                        lines_removed += removed;
                    }
                    None => line_stats_complete = false,
                }
            }
        }
    }

    let failed_operations = total_operations.saturating_sub(successful_operations);
    let failed_actions = total_actions.saturating_sub(successful_actions);
    let summary = format_apply_summary(
        successful_operations,
        total_operations,
        successful_actions,
        total_actions,
    );
    let status = if failed_operations == 0 {
        "ChangeSet applied successfully.".to_string()
    } else if failed_operations == total_operations {
        match first_error {
            Some(err) => format!("All {} operations failed. First error: {}", total_operations, err),
            None => format!("All {} operations failed.", total_operations),
        }
    } else {
        match first_error {
            Some(err) => format!(
                "Partially applied ChangeSet: {} succeeded, {} failed. First error: {}",
                successful_operations,
                failed_operations,
                err
            ),
            None => format!(
                "Partially applied ChangeSet: {} succeeded, {} failed.",
                successful_operations,
                failed_operations
            ),
        }
    };

    let touched_files = payload
        .operations
        .iter()
        .filter_map(operation_primary_path)
        .collect::<Vec<_>>();

    let failing_files = payload
        .operations
        .iter()
        .enumerate()
        .filter_map(|(idx, op)| {
            let path = operation_primary_path(op)?;
            let op_label = operation_label_with_index(idx + 1, op);
            let failed_lines = lines
                .iter()
                .filter(|line| line.starts_with("  - FAIL ") || line.starts_with("      "))
                .cloned()
                .collect::<Vec<_>>();

            let failed_actions = match op {
                Operation::Edit { changes, .. } => {
                    let mut failures = Vec::new();
                    for (change_idx, change) in changes.iter().enumerate() {
                        let descriptor = describe_edit_change(change_idx + 1, change);
                        let fail_prefix = format!("  - FAIL {}", descriptor);
                        if let Some(pos) = lines.iter().position(|line| line == &fail_prefix) {
                            let error = lines
                                .get(pos + 1)
                                .map(|line| line.trim().to_string())
                                .unwrap_or_else(|| "unknown edit failure".to_string());
                            failures.push(EditActionFailure {
                                index: change_idx + 1,
                                action: change.action.clone(),
                                error,
                            });
                        }
                    }
                    failures
                }
                _ => {
                    if lines.iter().any(|line| line == &format!("[{}] FAILED: {}", idx + 1, op_label.trim_start_matches(&format!("[{}] ", idx + 1)))) {
                        vec![EditActionFailure {
                            index: 1,
                            action: operation_kind(op),
                            error: "operation failed".to_string(),
                        }]
                    } else {
                        Vec::new()
                    }
                }
            };

            if failed_actions.is_empty() {
                None
            } else {
                Some(FailingFileReport {
                    path,
                    operation_index: idx + 1,
                    operation_kind: operation_kind(op),
                    failed_actions,
                })
            }
        })
        .collect::<Vec<_>>();

    let applied_payload = serde_json::to_string_pretty(&ChangeSetPayload {
        version: payload.version,
        description: payload.description.clone(),
        operations: applied_operations,
    })?;

    Ok(json!({
        "ok": failed_operations == 0,
        "mode": "changeset_apply",
        "summary": summary,
        "status": status,
        "target": {
            "repo_ref": repo.to_string_lossy(),
            "git_ref": git_ref,
        },
        "stats": {
            "successful_operations": successful_operations,
            "failed_operations": failed_operations,
            "total_operations": total_operations,
            "successful_actions": successful_actions,
            "failed_actions": failed_actions,
            "total_actions": total_actions,
            "failed_files": failing_files.len(),
            "lines_added": if line_stats_complete { Some(lines_added) } else { None },
            "lines_removed": if line_stats_complete { Some(lines_removed) } else { None }
        },
        "lines": lines,
        "touched_files": touched_files,
        "failing_files": failing_files,
        "normalized_payload": normalized,
        "applied_payload": applied_payload,
    }))
}

async fn log_changeset_attempt(
    ctx: &CapabilityContext<'_>,
    target: &ApplyChangesetTarget,
    source: &str,
    payload_text: &str,
    result: &Value,
    duration_ms: i64,
    replay_delta: Option<crate::supervisor::archive::ReplayDelta>,
) -> Result<String> {
    let normalized_payload = result
        .get("normalized_payload")
        .and_then(Value::as_str)
        .unwrap_or(payload_text)
        .to_string();
    let parsed_payload = serde_json::from_str::<ChangeSetPayload>(&normalized_payload).ok();
    let file_effects = parsed_payload
        .as_ref()
        .map(|payload| build_file_effect_logs(payload, result))
        .unwrap_or_default();

    insert_changeset_log_from_result(
        &ctx.state.db,
        ChangesetAttemptContext {
            run_id: Some(ctx.run_id.to_string()),
            step_id: Some(ctx.step.id.clone()),
            workflow_key: None,
            repo_ref: target.repo_ref.as_str(),
            git_ref: target.git_ref.as_str(),
            source,
            payload_text,
            duration_ms,
        },
        result,
        file_effects,
        replay_delta,
    )
    .await
}


fn build_file_effect_logs(payload: &ChangeSetPayload, result: &Value) -> Vec<ChangesetFileEffectLog> {
    payload
        .operations
        .iter()
        .enumerate()
        .flat_map(|(idx, op)| operation_effect_logs(idx + 1, op, result))
        .collect()
}

fn operation_effect_logs(op_index: usize, op: &Operation, result: &Value) -> Vec<ChangesetFileEffectLog> {
    match op {
        Operation::Edit { path, changes } => changes
            .iter()
            .enumerate()
            .map(|(change_idx, change)| {
                let status = edit_action_status(op_index, change_idx + 1, change, result);
                let error = edit_action_error(op_index, change_idx + 1, result);
                ChangesetFileEffectLog {
                    op_index: op_index as i64,
                    action_index: (change_idx + 1) as i64,
                    action: change.action.clone(),
                    path_before: Some(path.clone()),
                    path_after: Some(path.clone()),
                    status,
                    forward_op_json: serde_json::to_string(change).unwrap_or_else(|_| "{}".to_string()),
                    error,
                }
            })
            .collect(),
        Operation::Write { path, .. } => vec![operation_effect_log(op_index, "write", None, Some(path.clone()), op, result)],
        Operation::Delete { path } => vec![operation_effect_log(op_index, "delete", Some(path.clone()), None, op, result)],
        Operation::Move { from, to } => vec![operation_effect_log(op_index, "move", Some(from.clone()), Some(to.clone()), op, result)],
    }
}

fn operation_effect_log(
    op_index: usize,
    action: &str,
    path_before: Option<String>,
    path_after: Option<String>,
    op: &Operation,
    result: &Value,
) -> ChangesetFileEffectLog {
    ChangesetFileEffectLog {
        op_index: op_index as i64,
        action_index: 1,
        action: action.to_string(),
        path_before,
        path_after,
        status: operation_status(op_index, result),
        forward_op_json: serde_json::to_string(op).unwrap_or_else(|_| "{}".to_string()),
        error: operation_error(op_index, result),
    }
}

fn result_lines(result: &Value) -> Vec<String> {
    result
        .get("lines")
        .and_then(Value::as_array)
        .map(|lines| lines.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn operation_status(op_index: usize, result: &Value) -> String {
    let ok_line = format!("[{}] ok", op_index);
    let failed_prefix = format!("[{}] FAILED:", op_index);
    let partial_prefix = format!("[{}] PARTIAL:", op_index);
    let lines = result_lines(result);
    if lines.iter().any(|line| line == &ok_line) {
        "applied".to_string()
    } else if lines.iter().any(|line| line.starts_with(&partial_prefix)) {
        "partial".to_string()
    } else if lines.iter().any(|line| line.starts_with(&failed_prefix)) {
        "failed".to_string()
    } else {
        "unknown".to_string()
    }
}

fn operation_error(op_index: usize, result: &Value) -> Option<String> {
    let failed_prefix = format!("[{}] FAILED: ", op_index);
    result_lines(result)
        .into_iter()
        .find_map(|line| line.strip_prefix(&failed_prefix).map(str::to_string))
}

fn edit_action_status(op_index: usize, action_index: usize, change: &EditAction, result: &Value) -> String {
    let descriptor = describe_edit_change(action_index, change);
    let pass = format!("  - {}", descriptor.replacen("edit[", "PASS edit[", 1));
    let fail = format!("  - {}", descriptor.replacen("edit[", "FAIL edit[", 1));
    let operation_header = format!("[{}] edit ", op_index);
    let next_header = format!("[{}] ", op_index + 1);
    let mut in_operation = false;

    for line in result_lines(result) {
        if line.starts_with(&operation_header) {
            in_operation = true;
            continue;
        }
        if in_operation && line.starts_with(&next_header) {
            break;
        }
        if in_operation && line == pass {
            return "applied".to_string();
        }
        if in_operation && line == fail {
            return "failed".to_string();
        }
    }

    "unknown".to_string()
}

fn edit_action_error(op_index: usize, action_index: usize, result: &Value) -> Option<String> {
    result
        .get("failing_files")
        .and_then(Value::as_array)
        .and_then(|files| {
            files.iter().find_map(|file| {
                let file_op_index = file.get("operation_index").and_then(Value::as_u64)? as usize;
                if file_op_index != op_index {
                    return None;
                }
                file.get("failed_actions")
                    .and_then(Value::as_array)?
                    .iter()
                    .find_map(|action| {
                        let failed_index = action.get("index").and_then(Value::as_u64)? as usize;
                        if failed_index == action_index {
                            action.get("error").and_then(Value::as_str).map(str::to_string)
                        } else {
                            None
                        }
                    })
            })
        })
}


fn normalize_changeset_payload_text(payload_text: &str) -> Result<String> {
    let mut text = payload_text.trim().to_string();

    if text.starts_with("```") {
        let mut lines = text.lines();
        let _ = lines.next();
        text = lines.collect::<Vec<_>>().join("\n");
        if let Some(idx) = text.rfind("```") {
            text.truncate(idx);
        }
        text = text.trim().to_string();
    }

    if text.is_empty() {
        bail!("changeset payload was empty");
    }

    let json_slice = extract_json_object_slice(&text)
        .context("no JSON object found in changeset payload")?;

    let payload: ChangeSetPayload = serde_json::from_str(json_slice)
        .context("failed to parse changeset payload JSON")?;

    if payload.version != 1 {
        bail!("unsupported changeset version {} (expected 1)", payload.version);
    }

    let normalized = serde_json::to_string_pretty(&payload)
        .context("failed to normalize changeset payload")?;

    Ok(normalized)
}

fn apply_operation(repo: &Path, op: &Operation) -> Result<EditSequenceReport> {
    match op {
        Operation::Write { path, contents } => {
            let full = repo.join(path);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(&full, contents)?;
            Ok(EditSequenceReport {
                lines: vec!["  - PASS write[1] write".to_string()],
                successful_actions: 1,
                failed: Vec::new(),
            })
        }
        Operation::Delete { path } => {
            let full = repo.join(path);
            if full.exists() {
                fs::remove_file(&full).or_else(|_| fs::remove_dir_all(&full))?;
            }
            Ok(EditSequenceReport {
                lines: vec!["  - PASS delete[1] delete".to_string()],
                successful_actions: 1,
                failed: Vec::new(),
            })
        }
        Operation::Move { from, to } => {
            let src = repo.join(from);
            let dst = repo.join(to);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::rename(&src, &dst)?;
            Ok(EditSequenceReport {
                lines: vec!["  - PASS move[1] move".to_string()],
                successful_actions: 1,
                failed: Vec::new(),
            })
        }
        Operation::Edit { path, changes } => apply_edit_sequence(repo, path, changes),
    }
}

fn apply_edit_change(input: &str, change: &EditAction) -> Result<String> {
    if change.match_spec.match_type != "literal" {
        bail!("unsupported match.type {}", change.match_spec.match_type);
    }

    let needle = if change.match_spec.mode == "normalized_newlines" {
        change.match_spec.text.replace("\r\n", "\n")
    } else {
        change.match_spec.text.clone()
    };

    let haystack = if change.match_spec.mode == "normalized_newlines" {
        input.replace("\r\n", "\n")
    } else {
        input.to_string()
    };

    let mut matches = Vec::new();
    let mut start = 0usize;
    while let Some(idx) = haystack[start..].find(&needle) {
        let abs = start + idx;
        matches.push(abs);
        start = abs + needle.len();
    }

    match change.match_spec.must_match.as_str() {
        "exactly_one" if matches.len() != 1 => {
            bail!("Expected exactly one match, found {}", matches.len());
        }
        "at_least_one" if matches.is_empty() => {
            bail!("Expected at least one match, found none");
        }
        "exactly_one" | "at_least_one" => {}
        other => bail!("Unsupported must_match '{}'", other),
    }

    let occurrence = change.match_spec.occurrence.max(1);
    let target = matches
        .get(occurrence.saturating_sub(1))
        .copied()
        .context("Requested occurrence not found")?;
    let end = target + needle.len();

    match change.action.as_str() {
        "replace_block" => {
            let replacement = change.replacement.clone().ok_or_else(|| anyhow!("replacement is required"))?;
            Ok(format!("{}{}{}", &haystack[..target], replacement, &haystack[end..]))
        }
        "insert_before" => {
            let text = change.text.clone().ok_or_else(|| anyhow!("text is required"))?;
            Ok(format!("{}{}{}", &haystack[..target], text, &haystack[target..]))
        }
        "insert_after" => {
            let text = change.text.clone().ok_or_else(|| anyhow!("text is required"))?;
            Ok(format!("{}{}{}", &haystack[..end], text, &haystack[end..]))
        }
        "delete_block" => Ok(format!("{}{}", &haystack[..target], &haystack[end..])),
        other => bail!("unsupported edit action {}", other),
    }
}

fn operation_primary_path(op: &Operation) -> Option<String> {
    match op {
        Operation::Write { path, .. } => Some(path.clone()),
        Operation::Delete { path } => Some(path.clone()),
        Operation::Move { to, .. } => Some(to.clone()),
        Operation::Edit { path, .. } => Some(path.clone()),
    }
}

fn describe_edit_change(index: usize, change: &EditAction) -> String {
    format!(
        "edit[{}] {} (occurrence={}, must_match={}, mode={})",
        index,
        change.action,
        change.match_spec.occurrence.max(1),
        change.match_spec.must_match,
        change.match_spec.mode
    )
}

fn apply_edit_sequence(repo: &Path, path: &str, changes: &[EditAction]) -> Result<EditSequenceReport> {
    let full = repo.join(path);
    let mut report = EditSequenceReport::default();

    let mut text = fs::read_to_string(&full)
        .with_context(|| format!("Failed to read {path} for edit"))?;

    for (idx, change) in changes.iter().enumerate() {
        let descriptor = describe_edit_change(idx + 1, change);
        let pass_descriptor = descriptor.replacen("edit[", "PASS edit[", 1);

        match apply_edit_change(&text, change) {
            Ok(next_text) => {
                text = next_text;
                report.successful_actions += 1;
                report.lines.push(format!("  - {}", pass_descriptor));
            }
            Err(e) => {
                let err_text = format!("{e:#}");
                let fail_descriptor = descriptor.replacen("edit[", "FAIL edit[", 1);
                report.lines.push(format!("  - {}", fail_descriptor));
                report.lines.push(format!("      {}", err_text));
                report.failed.push(EditActionFailure {
                    index: idx + 1,
                    action: change.action.clone(),
                    error: err_text.clone(),
                });
            }
        }
    }

    if report.successful_actions > 0 {
        fs::write(&full, text.as_bytes())
            .with_context(|| format!("Failed to write edited file {path}"))?;
    }

    Ok(report)
}

fn format_apply_summary(
    successful_operations: usize,
    total_operations: usize,
    successful_actions: usize,
    total_actions: usize,
) -> String {
    format!(
        "Applied {}/{} operations successfully. Applied {}/{} actions successfully.",
        successful_operations,
        total_operations,
        successful_actions,
        total_actions
    )
}

fn operation_kind(op: &Operation) -> String {
    match op {
        Operation::Write { .. } => "write",
        Operation::Delete { .. } => "delete",
        Operation::Move { .. } => "move",
        Operation::Edit { .. } => "edit",
    }
    .to_string()
}

fn operation_label(op: &Operation) -> String {
    match op {
        Operation::Write { path, .. } => format!("write {}", path),
        Operation::Delete { path } => format!("delete {}", path),
        Operation::Move { from, to } => format!("move {} -> {}", from, to),
        Operation::Edit { path, .. } => format!("edit {}", path),
    }
}

fn operation_label_with_index(index: usize, op: &Operation) -> String {
    match op {
        Operation::Write { path, .. } => format!("[{}] write {}", index, path),
        Operation::Delete { path } => format!("[{}] delete {}", index, path),
        Operation::Move { from, to } => format!("[{}] move {} -> {}", index, from, to),
        Operation::Edit { path, .. } => format!("[{}] edit {}", index, path),
    }
}

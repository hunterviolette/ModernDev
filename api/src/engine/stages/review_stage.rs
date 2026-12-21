use anyhow::Result;
use serde_json::{json, Value};

use crate::{
    engine::capabilities::inference::stage_support::{
        build_inference_execution_plan,
        prepare_inference_stage_state_with_hooks,
        InferenceStageHooks,
        InferenceStageSettings,
    },
    models::{StageExecutionNode, StageExecutionNodeKind, WorkflowStepDefinition},
};

use super::{
    user_input_node,
    stage_utility,
    Stage,
    StageCapabilities,
    StagePlanContext,
    StagePrepareContext,
};

pub struct ReviewStage;

pub static STAGE: ReviewStage = ReviewStage;

inventory::submit! {
    super::StageRegistration::new(&STAGE)
}

impl Stage for ReviewStage {
    fn stage_type(&self) -> &'static str {
        "review"
    }

    fn descriptor(&self) -> crate::models::WorkflowStageDescriptor {
        crate::routes::review_descriptor()
    }

    fn capabilities(&self) -> StageCapabilities {
        StageCapabilities::new([
            "context_export",
            "inference",
            "repo_context",
            "review_validation",
        ])
    }

    fn prepare_state(
        &self,
        context: StagePrepareContext<'_>,
        local_state: Value,
    ) -> Result<Value> {
        prepare_review_state(
            context.repo_ref,
            context.global_state,
            context.step,
            local_state,
        )
    }

    fn build_execution_plan(
        &self,
        context: StagePlanContext<'_>,
    ) -> Result<Vec<StageExecutionNode>> {
        build_review_plan(
            context.repo_ref,
            context.global_state,
            context.step,
            context.local_state,
        )
    }
}

fn prepare_review_state(
    repo_ref: &str,
    global_state: &Value,
    step: &WorkflowStepDefinition,
    local_state: Value,
) -> Result<Value> {
    let seed_state = ensure_object(local_state);
    let should_run_ai_review = stage_utility::review_should_run_supervisor_feature_validation(
        global_state,
        step,
        &seed_state,
    );

    let required_instruction = should_run_ai_review
        .then(|| stage_utility::supervisor_review_prompt(global_state));

    let mut inference_global_state = global_state.clone();
    if should_run_ai_review {
        stage_utility::force_review_repo_context_for_inference(&mut inference_global_state, repo_ref);
    }

    let mut state = prepare_inference_stage_state_with_hooks(
        repo_ref,
        &inference_global_state,
        step,
        seed_state,
        InferenceStageSettings {
            include_changeset_schema: false,
        },
        InferenceStageHooks {
            required_instruction,
            ..Default::default()
        },
    )?;

    let require_manual_approval = step
        .execution_logic
        .get("require_manual_approval")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let existing_review = state.get("review").cloned().unwrap_or_else(|| json!({}));
    let approved = existing_review
        .get("approved")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let obj = state.as_object_mut().expect("stage state must be object");
    let review = obj.entry("review".to_string()).or_insert_with(|| {
        json!({
            "approved": false,
            "rejected": false,
            "notes": "",
            "source_control": {
                "selected_scope": "unstaged",
                "selected_path": null,
                "diff_style": "unified",
                "only_changes": true,
                "context_lines": 10,
                "whole_file": false
            }
        })
    });
    if !review.is_object() {
        *review = json!({});
    }
    if should_run_ai_review {
        review
            .as_object_mut()
            .expect("review must be object")
            .insert("ai_review_required".to_string(), Value::Bool(true));
    }

    let execution_logic = obj
        .entry("execution_logic".to_string())
        .or_insert_with(|| step.execution_logic.clone());
    if !execution_logic.is_object() {
        *execution_logic = json!({});
    }

    let require_checkpoint = require_manual_approval || should_run_ai_review;

    let exec_obj = execution_logic.as_object_mut().expect("execution_logic must be object");

    if !exec_obj.contains_key("on_success") {
        exec_obj.insert(
            "on_success".to_string(),
            json!({
                "status": if require_checkpoint { "success" } else if require_manual_approval && !approved { "paused" } else { "success" },
                "transition": if require_checkpoint { "move_next" } else if require_manual_approval && !approved { "stay" } else { "stop" },
                "message": if require_checkpoint && should_run_ai_review {
                    "AI review passed. Continue to the next stage or pause to realign."
                } else if require_checkpoint {
                    "Manual review required. Continue to the next stage or pause to realign."
                } else if require_manual_approval && !approved {
                    "Review passed and the workflow is waiting for human review."
                } else {
                    "Review stage completed successfully."
                }
            }),
        );
    }

    if !exec_obj.contains_key("on_error") {
        exec_obj.insert(
            "on_error".to_string(),
            json!({
                "status": "error",
                "transition": "stay",
                "message": "Supervisor review failed. The workflow is paused so the loop can be realigned.",
                "patch_from_capability": {
                    "capability": "review_validation",
                    "mode": "review_failure_to_code_prompt"
                }
            }),
        );
    }

    Ok(state)
}

fn build_review_plan(
    repo_ref: &str,
    global_state: &Value,
    step: &WorkflowStepDefinition,
    local_state: &Value,
) -> Result<Vec<StageExecutionNode>> {
    let ai_review = stage_utility::review_should_run_supervisor_feature_validation(
        global_state,
        step,
        local_state,
    );

    let mut plan = Vec::new();

    if ai_review {
        let mut inference_global_state = global_state.clone();
        stage_utility::force_review_repo_context_for_inference(&mut inference_global_state, repo_ref);

        plan = build_inference_execution_plan(
            repo_ref,
            &inference_global_state,
            step,
            local_state,
            InferenceStageSettings {
                include_changeset_schema: false,
            },
        )?;

        for node in plan.iter_mut() {
            if node.key == "context_export" {
                node.config = stage_utility::one_time_review_repo_context(repo_ref, global_state);
            }
        }

        let review_run_after = if plan
            .iter()
            .any(|node| node.key == "inference" && node.enabled)
        {
            vec!["inference".to_string()]
        } else {
            Vec::new()
        };

        plan.push(StageExecutionNode {
            kind: StageExecutionNodeKind::Capability,
            key: "review_validation".to_string(),
            enabled: true,
            config: json!({}),
            input_mapping: json!({}),
            output_mapping: json!({}),
            run_after: review_run_after,
            condition: Value::Null,
        });
    }

    plan.push(user_input_node(
        "Review is ready for human approval. Continue, select another stage, or pause.",
        if ai_review {
            vec!["review_validation".to_string()]
        } else {
            Vec::new()
        },
    ));

    Ok(plan)
}

pub fn build_review_failure_patch(capability_results: &[Value]) -> Value {
    let review_result = capability_results
        .iter()
        .find(|item| item.get("key").and_then(Value::as_str) == Some("review_validation"))
        .and_then(|item| item.get("result"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let summary = review_result
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("Review failed.");
    let reason = review_result
        .get("reason")
        .and_then(Value::as_str)
        .or_else(|| review_result.get("explanation").and_then(Value::as_str))
        .unwrap_or("");

    json!({
        "global_state": {
            "capabilities": {
                "inference": {
                    "prompt_fragment_enabled": {
                        "review_failure": true
                    },
                    "prompt_fragments": {
                        "review_failure": format!("### REVIEW FAILURE\n{}\n\n{}", summary, reason)
                    },
                    "review_failure_armed": true
                }
            }
        }
    })
}

fn ensure_object(value: Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(map),
        _ => json!({}),
    }
}

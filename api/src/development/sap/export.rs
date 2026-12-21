use std::{collections::BTreeSet, fs, path::{Component, Path, PathBuf}};
use anyhow::{anyhow, bail, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::development::{content_revision, DevelopmentProvider, delivery::{self, DeliveryTarget, ObjectChange, ResourceChange}, sap::{common::{persist_manifest, resolve_repo_path, split_multiline_items}, provider::{manifest_identity, SapAdtProvider}, sap_adt_manifest::SapAdtObjectManifest}};
use crate::engine::capabilities::registry::{CapabilityContext, CapabilityInvocationRequest, CapabilityResult};

#[derive(Debug, Deserialize)]
struct SapExportRequest {
    repo_ref: String,
    #[serde(default = "default_git_ref")]
    git_ref: String,
    #[serde(default)]
    manifest_paths_text: String,
    #[serde(default = "default_auto_activate")]
    auto_activate: bool,
    #[serde(default)]
    corr_nr: String,
    #[serde(default = "default_mode")]
    mode: String,
}

fn default_git_ref() -> String { "WORKTREE".into() }
fn default_auto_activate() -> bool { true }
fn default_mode() -> String { "export".into() }

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_owned()
}

fn workspace_file(repo: &Path, relative: &str) -> Result<PathBuf> {
    let relative = Path::new(relative);
    if relative.components().any(|component| !matches!(component, Component::Normal(_))) {
        bail!("Invalid development workspace path");
    }
    let root = repo.canonicalize()?;
    let mut path = root.clone();
    for component in relative.components() {
        path.push(component.as_os_str());
        if fs::symlink_metadata(&path)?.file_type().is_symlink() {
            bail!("Development workspace symlinks are not supported");
        }
    }
    let path = path.canonicalize()?;
    if !path.starts_with(&root) || !path.is_file() {
        bail!("Development file is outside the workspace");
    }
    Ok(path)
}

fn collect_manifests(repo: &Path) -> Result<Vec<String>> {
    let root = repo.join("sap_adt");
    if !root.exists() {
        return Ok(Vec::new());
    }
    if fs::symlink_metadata(&root)?.file_type().is_symlink() {
        bail!("Invalid SAP workspace directory");
    }
    let mut pending = vec![root];
    let mut manifests = BTreeSet::new();
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() && entry.file_name() == "manifest.adt.json" {
                manifests.insert(normalize_path(&entry.path().strip_prefix(repo)?.to_string_lossy()));
            }
        }
    }
    Ok(manifests.into_iter().collect())
}

fn load_manifest(repo: &Path, relative: &str) -> Result<SapAdtObjectManifest> {
    let manifest: SapAdtObjectManifest = serde_json::from_slice(&fs::read(workspace_file(repo, relative)?)?)?;
    if manifest.schema_version != 2 {
        bail!("Manifest {} requires explicit migration to schema version 2 before delivery", relative);
    }
    let mut keys = BTreeSet::new();
    let mut paths = BTreeSet::new();
    for resource in &manifest.resources {
        if resource.id.is_empty() || !keys.insert(resource.id.as_str()) || resource.path.is_empty() || Path::new(&resource.path).components().count() != 1 || !paths.insert(resource.path.to_ascii_lowercase()) {
            bail!("Invalid normalized resource identity in {}", relative);
        }
    }
    Ok(manifest)
}

fn resource_path(manifest: &str, resource: &str) -> String {
    normalize_path(&Path::new(manifest).parent().unwrap_or_else(|| Path::new("")).join(resource).to_string_lossy())
}

fn collect_resource_changes(repo: &Path, manifest_path: &str, manifest: &SapAdtObjectManifest) -> Result<Vec<(String, ResourceChange)>> {
    let mut resources = Vec::new();
    for resource in manifest.resources.iter().filter(|resource| resource.editable) {
        let relative = resource_path(manifest_path, &resource.path);
        let source = fs::read_to_string(workspace_file(repo, &relative)?)?;
        let active = manifest.baseline_sha256.get(&resource.id).ok_or_else(|| anyhow!("Missing baseline for {}", relative))?;
        let local = manifest.local_sha256.get(&resource.id).unwrap_or(active);
        let staged = manifest.staged_sha256.get(&resource.id).cloned();
        if content_revision(&source) == *local && staged.is_none() {
            continue;
        }
        resources.push((relative, ResourceChange {
            key: resource.id.clone(),
            source,
            expected_active: active.clone(),
            expected_inactive: staged,
        }));
    }
    Ok(resources)
}

pub fn scan_changes(repo: &Path, settings: &Value, system: &super::connections::SapSystem) -> Result<Value> {
    let repo = repo.canonicalize()?;
    let environment = system.environment();

    let mut manifests = Vec::new();
    for path in collect_manifests(&repo)? {
        let namespaced_system = super::common::manifest_system_id(&path);
        if namespaced_system.is_some_and(|id| id != system.id) { continue; }
        let manifest = load_manifest(&repo, &path)?;
        if namespaced_system.is_none() && manifest.source_environment.as_deref().is_some_and(|source| source != environment.as_str()) { continue; }
        let identity = manifest_identity(&manifest)?;

        let changes = collect_resource_changes(&repo, &path, &manifest)?;
        if changes.is_empty() {
            continue;
        }
        manifests.push(json!({
            "manifest_path": path,
            "object_name": identity.name,
            "object_type": identity.object_type,
            "package_name": identity.namespace,
            "candidate_count": changes.len(),
            "resource_paths": changes.into_iter().map(|(path, _)| path).collect::<Vec<_>>()
        }));
    }
    Ok(json!({"ok": true, "count": manifests.len(), "manifests": manifests}))
}

fn payload(ctx: &CapabilityContext<'_>, config: Value) -> Value {
    let mode = config.get("mode").and_then(Value::as_str).unwrap_or("export").to_owned();
    let config_key = if mode == "syntax" { "sap_syntax" } else { "sap_export" };
    let mut output = ctx.local_state.get("config").and_then(|value| value.get(config_key)).and_then(Value::as_object).cloned().unwrap_or_default();
    if !output.contains_key("connection") {
        if let Some(connection) = ctx.local_state.get("capabilities").and_then(|value| value.get("sap/export")).and_then(|value| value.get("connection")) {
            output.insert("connection".into(), connection.clone());
        }
    }
    if let Some(config) = config.as_object() {
        output.extend(config.clone());
    }
    let repo = ctx.local_state.get("resources").and_then(|value| value.get("repo"));
    output.entry("repo_ref").or_insert_with(|| repo.and_then(|value| value.get("repo_ref")).cloned().unwrap_or_else(|| json!(ctx.repo_ref)));
    output.entry("git_ref").or_insert_with(|| repo.and_then(|value| value.get("git_ref")).cloned().unwrap_or_else(|| json!("WORKTREE")));
    output.entry("mode").or_insert_with(|| json!(mode));
    Value::Object(output)
}

pub async fn execute(ctx: &CapabilityContext<'_>, settings: &Value, config: Value) -> Result<CapabilityResult> {
    ctx.ensure_active()?;
    let mut payload = payload(ctx, config);
    payload["repo_ref"] = json!(crate::development::hooks::workspace(ctx).to_string_lossy());
    payload["connection"] = json!(null);
    let settings = settings.clone();
    let run_id = ctx.run_id;
    let cancellation = ctx.cancellation.clone();
    let execution_context = crate::development::hooks::tool_context(ctx);
    let state = super::workflow::connect(&execution_context, &settings).await?;
    tokio::task::spawn_blocking(move || execute_delivery(payload, settings, run_id, cancellation, state)).await?
}

fn execute_delivery(payload: Value, settings: Value, run_id: uuid::Uuid, cancellation: tokio_util::sync::CancellationToken, mut state: super::state::SapAdtState) -> Result<CapabilityResult> {
    let request: SapExportRequest = serde_json::from_value(payload.clone())?;
    if request.git_ref != "WORKTREE" || !matches!(request.mode.as_str(), "syntax" | "export") {
        bail!("Invalid development delivery request");
    }
    let repo = resolve_repo_path(&request.repo_ref)?;
    let explicit = split_multiline_items(&request.manifest_paths_text);
    let explicit_selection = !explicit.is_empty();
    let system_id = settings.get("system_id").and_then(Value::as_str).ok_or_else(|| anyhow!("Select a target SAP system"))?;
    let system_id = uuid::Uuid::parse_str(system_id).map_err(|_| anyhow!("Invalid target SAP system"))?;

    let manifests = if !explicit_selection { collect_manifests(&repo)? } else { explicit.into_iter().map(|path| normalize_path(&path)).collect::<BTreeSet<_>>().into_iter().collect() };
    let mut provider = SapAdtProvider::new(&mut state);
    let environment = provider.environment();
    let mut changes = Vec::new();
    let mut selected = Vec::new();
    let mut changed_paths = BTreeSet::new();
    for path in manifests {
        if cancellation.is_cancelled() { bail!("SAP development operation cancelled"); }
        if !path.starts_with("sap_adt/") || !path.ends_with("/manifest.adt.json") {
            bail!("Invalid SAP manifest selection: {}", path);
        }
        let namespaced_system = super::common::manifest_system_id(&path);
        if namespaced_system.is_some_and(|id| id != system_id) {
            if explicit_selection { bail!("Selected SAP object belongs to a different system: {}", path); }
            continue;
        }
        let manifest = load_manifest(&repo, &path)?;
        if namespaced_system.is_none() && manifest.source_environment.as_deref().is_some_and(|source| source != environment.as_str()) {
            if explicit_selection { bail!("Selected SAP object belongs to a different environment: {}", path); }
            continue;
        }
        let identity = manifest_identity(&manifest)?;

        if !manifest.staged_sha256.is_empty() && manifest.staged_environment.as_deref() != Some(environment.as_str()) {
            bail!("Pending remote changes belong to a different development environment");
        }
        let resources = collect_resource_changes(&repo, &path, &manifest)?.into_iter().map(|(relative, resource)| {
            changed_paths.insert(relative);
            resource
        }).collect::<Vec<_>>();
        if resources.is_empty() {
            continue;
        }
        if manifest.source_environment.as_deref() != Some(environment.as_str()) {
            bail!("SAP object {} belongs to a different or unreconciled development environment. Acquire it through the context exporter before delivery.", path);
        }
        let object = provider.discover(&identity).with_context(|| format!("Failed to resolve current metadata for {}", identity.name))?;
        changes.push(ObjectChange { object, resources });
        selected.push((path, manifest));
    }
    if changes.is_empty() {
        return Ok(CapabilityResult { ok: true, capability: "sap/export".into(), payload: json!({"ok": true, "mode": request.mode, "summary": "No changed development resources require validation or delivery", "changed_paths": [], "objects": [], "no_changes": true}), follow_ups: CapabilityInvocationRequest::None });
    }
    let activate = request.mode == "export" && request.auto_activate;
    if cancellation.is_cancelled() { bail!("SAP development operation cancelled"); }
    let packages = changes.iter().map(|change| change.object.identity.namespace.clone()).collect::<Vec<_>>();
    let transport = provider.resolve_transport(&repo, run_id, &settings, Some(request.corr_nr.as_str()), &packages)?;
    let target = DeliveryTarget { reference: Some(transport.clone()), activate };
    let mut report = delivery::execute(&mut provider, &changes, &target)?;
    let mut objects = Vec::new();
    let mut manifest_paths = Vec::new();
    for (index, (path, mut manifest)) in selected.into_iter().enumerate() {
        let change = &changes[index];
        let outcome = &report.objects[index];
        let mut resource_results = Vec::new();
        let mut receipt_changed = false;
        for (resource_index, resource) in outcome.resources.iter().enumerate() {
            let proposed = &change.resources[resource_index];
            let descriptor = change.object.resource(&resource.key)?;
            let local = manifest.resources.iter().find(|candidate| candidate.id == resource.key).ok_or_else(|| anyhow!("Resource manifest entry disappeared"))?;
            if let Some(revision) = &resource.active_revision {
                manifest.baseline_sha256.insert(resource.key.clone(), revision.clone());
                manifest.local_sha256.insert(resource.key.clone(), content_revision(&proposed.source));
                manifest.staged_sha256.remove(&resource.key);
                receipt_changed = true;
            } else if let Some(revision) = &resource.staged_revision {
                manifest.staged_sha256.insert(resource.key.clone(), revision.clone());
                receipt_changed = true;
            }
            resource_results.push(json!({"resource_id": resource.key, "uri": descriptor.binding.uri, "path": resource_path(&path, &local.path), "content_type": descriptor.binding.content_type, "update": resource.update, "syntax": resource.syntax}));
        }
        if receipt_changed {
            manifest.staged_environment = if manifest.staged_sha256.is_empty() { None } else { Some(environment.clone()) };
            match workspace_file(&repo, &path).and_then(|file| persist_manifest(&file, &manifest)) {
                Ok(()) => {},
                Err(error) => report.execution_errors.push(format!("Remote operation completed but receipt persistence failed for {}: {}", path, error)),
            }
        }
        let syntax_ok = outcome.resources.iter().all(|resource| resource.update.ok && resource.syntax.ok);
        let activation = match &outcome.activation {
            Some(result) => {
                let mut value = serde_json::to_value(result)?;
                value["attempted"] = json!(true);
                value["uri"] = json!(change.object.binding.activation_uri);
                value
            }
            None => json!({"attempted": false, "ok": null, "problems": [], "uri": change.object.binding.activation_uri}),
        };
        let object_ok = syntax_ok && (!activate || outcome.activation.as_ref().is_some_and(|value| value.ok));
        manifest_paths.push(path.clone());
        objects.push(json!({
            "manifest_path": path,
            "object_name": change.object.identity.name,
            "object_type": change.object.identity.object_type,
            "package_name": change.object.identity.namespace,
            "changed_resource_count": outcome.resources.len(),
            "pushed_resource_count": outcome.resources.iter().filter(|resource| resource.update.ok).count(),
            "syntax_ok": syntax_ok,
            "syntax_problem_count": outcome.resources.iter().map(|resource| resource.syntax.problems.len() + resource.update.problems.len()).sum::<usize>(),
            "activation": activation,
            "ok": object_ok,
            "resources": resource_results
        }));
    }
    let ok = report.ok(activate);
    Ok(CapabilityResult { ok, capability: "sap/export".into(), payload: json!({"ok": ok, "mode": request.mode, "summary": if ok { format!("Processed {} development objects", objects.len()) } else { "Development delivery did not complete successfully".into() }, "changed_paths": changed_paths, "manifest_paths": manifest_paths, "objects": objects, "execution_errors": report.execution_errors, "cleanup_errors": report.cleanup_errors, "transport_request": transport}), follow_ups: CapabilityInvocationRequest::None })
}

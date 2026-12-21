use anyhow::{anyhow, bail, Result};
use async_trait::async_trait;
use axum::{extract::{Path, State}, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{app_state::AppState, engine::{load_run, capabilities::registry::{CapabilityContext, CapabilityInvocationRequest, CapabilityResult}}, models::RunStatus};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ToolCall {
    pub integration: String,
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Clone)]
pub struct ToolContext {
    pub app: AppState,
    pub principal: Option<String>,
    pub run_id: Uuid,
    pub workspace: PathBuf,
    pub cancellation: CancellationToken,
}

impl ToolContext {
    pub fn ensure_active(&self) -> Result<()> {
        if self.cancellation.is_cancelled() {
            bail!("Development integration operation cancelled");
        }
        Ok(())
    }
}

#[async_trait]
pub trait DevelopmentIntegration: Send + Sync {
    fn id(&self) -> &'static str;
    fn descriptor(&self) -> Value;
    fn tools(&self, config: &Value) -> Vec<Value>;
    fn context_enabled(&self, config: &Value) -> bool;
    fn validation_enabled(&self, config: &Value) -> bool;
    fn context_roots(&self, config: &Value) -> Vec<String>;
    fn capability_keys(&self) -> &'static [&'static str];
    async fn run_tool(&self, context: &ToolContext, config: &Value, tool: &str, arguments: Value) -> Result<Value>;
    async fn acquire_context(&self, _context: &ToolContext, _config: &Value, _selection: &Value) -> Result<Vec<String>> { Ok(Vec::new()) }
    async fn validate(&self, context: &CapabilityContext<'_>, config: &Value) -> Result<CapabilityResult>;
    async fn invoke(&self, context: &CapabilityContext<'_>, config: &Value, capability: &str, arguments: Value) -> Result<CapabilityResult>;
    fn router(&self) -> Router<AppState> { Router::new() }
}

pub struct IntegrationRegistration(pub &'static dyn DevelopmentIntegration);

inventory::collect!(IntegrationRegistration);

pub fn registered() -> Vec<&'static dyn DevelopmentIntegration> {
    let mut integrations = inventory::iter::<IntegrationRegistration>.into_iter().map(|registration| registration.0).collect::<Vec<_>>();
    integrations.sort_by_key(|integration| integration.id());
    integrations
}

fn integration(id: &str) -> Result<&'static dyn DevelopmentIntegration> {
    registered().into_iter().find(|integration| integration.id() == id).ok_or_else(|| anyhow!("Unknown development integration: {}", id))
}

pub fn settings<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    state.get("capabilities")?.get("integrations")?.get(id).filter(|config| config.get("enabled").and_then(Value::as_bool) == Some(true))
}

pub fn context_enabled(state: &Value) -> bool {
    registered().into_iter().any(|integration| settings(state, integration.id()).is_some_and(|config| integration.context_enabled(config)))
}

pub fn validation_enabled(state: &Value) -> bool {
    registered().into_iter().any(|integration| settings(state, integration.id()).is_some_and(|config| integration.validation_enabled(config)))
}

pub fn workspace(context: &CapabilityContext<'_>) -> PathBuf {
    PathBuf::from(context.local_state.pointer("/resources/repo/repo_ref").and_then(Value::as_str).filter(|value| !value.trim().is_empty()).unwrap_or(context.repo_ref))
}

pub fn tool_context(context: &CapabilityContext<'_>) -> ToolContext {
    ToolContext {
        app: context.state.clone(),
        principal: context.state.local_execution_principal.clone(),
        run_id: context.run_id,
        workspace: workspace(context),
        cancellation: context.cancellation.clone()
    }
}

pub fn automatic_tools(state: &Value) -> Vec<Value> {
    registered().into_iter().filter_map(|integration| {
        let config = settings(state, integration.id())?;
        if !integration.context_enabled(config) || config.pointer("/context/mode").and_then(Value::as_str) != Some("automatic") {
            return None;
        }
        Some(integration.tools(config).into_iter().map(|mut tool| {
            tool["integration"] = json!(integration.id());
            tool
        }).collect::<Vec<_>>())
    }).flatten().collect()
}

pub fn acquisition_iterations(state: &Value) -> usize {
    registered().into_iter().filter_map(|integration| settings(state, integration.id())).filter_map(|config| config.pointer("/context/max_iterations").and_then(Value::as_u64)).max().unwrap_or(8).clamp(1, 16) as usize
}

pub async fn execute_tool(state: &Value, context: ToolContext, call: ToolCall) -> Result<Value> {
    context.ensure_active()?;
    let integration = integration(&call.integration)?;
    let config = settings(state, integration.id()).ok_or_else(|| anyhow!("Development integration is not enabled"))?.clone();
    if !integration.context_enabled(&config) {
        bail!("Context acquisition is disabled for {}", integration.id());
    }
    if !integration.tools(&config).iter().any(|tool| tool.get("name").and_then(Value::as_str) == Some(call.tool.as_str())) {
        bail!("Tool is not registered for this integration: {}", call.tool);
    }
    integration.run_tool(&context, &config, &call.tool, call.arguments).await
}

pub fn managed_context_roots() -> Vec<String> {
    registered().into_iter().flat_map(|integration| integration.context_roots(&json!({}))).collect()
}

pub fn active_context_roots(state: &Value) -> Vec<String> {
    registered().into_iter().filter_map(|integration| {
        let config = settings(state, integration.id())?;
        integration.context_enabled(config).then(|| integration.context_roots(config))
    }).flatten().collect::<std::collections::BTreeSet<_>>().into_iter().collect()
}

pub async fn before_context_export(context: &CapabilityContext<'_>, prior: &[CapabilityResult], payload: &mut Value) -> Result<Value> {
    payload["acquired_context_directories"] = json!([]);
    payload["excluded_provider_roots"] = json!(active_context_roots(context.local_state));
    if !context_enabled(context.local_state) {
        return Ok(json!({"enabled": false}));
    }
    let tools = automatic_tools(context.local_state);
    let stage_selections = context.local_state.pointer("/capabilities/context_export/provider_selections").and_then(|value| value.get(&context.step.id));
    let tool_context = tool_context(context);
    let mut roots = std::collections::BTreeSet::new();
    let worktree = payload.get("git_ref").and_then(Value::as_str).unwrap_or("WORKTREE") == "WORKTREE";
    for integration in registered() {
        let Some(config) = settings(context.local_state, integration.id()) else { continue; };
        if !integration.context_enabled(config) { continue; }
        let selection = stage_selections.and_then(|value| value.get(integration.id())).cloned().unwrap_or(Value::Null);
        let has_selection = !selection.is_null() && !selection.get("uris").and_then(Value::as_array).is_some_and(Vec::is_empty);
        if !worktree && (has_selection || config.pointer("/context/mode").and_then(Value::as_str) == Some("automatic")) {
            bail!("Remote development context requires WORKTREE");
        }
        roots.extend(integration.acquire_context(&tool_context, config, &selection).await?);
    }
    let acquisition = if tools.is_empty() { json!({"status": "manual"}) } else { super::context_acquisition::execute(context, prior, tools).await? };
    if let Some(objects) = acquisition.get("imported_objects").and_then(Value::as_array) {
        roots.extend(objects.iter().filter_map(|object| object.get("manifest_dir").and_then(Value::as_str)).map(str::to_owned));
    }
    let reserved = active_context_roots(context.local_state);
    let roots = roots.into_iter().filter(|path| reserved.iter().any(|root| path.starts_with(&format!("{}/", root)))).collect::<Vec<_>>();
    payload["acquired_context_directories"] = json!(roots);
    Ok(json!({"enabled": true, "roots": roots, "acquisition": acquisition}))
}

pub async fn validate(context: &CapabilityContext<'_>) -> Vec<(String, CapabilityResult)> {
    let mut results = Vec::new();
    for integration in registered() {
        let Some(config) = settings(context.local_state, integration.id()) else { continue; };
        if !integration.validation_enabled(config) { continue; }
        let result = match context.ensure_active() {
            Ok(()) => integration.validate(context, config).await,
            Err(error) => Err(error),
        };
        results.push((integration.id().to_owned(), result.unwrap_or_else(|error| CapabilityResult { ok: false, capability: integration.id().to_owned(), payload: json!({"ok": false, "summary": error.to_string()}), follow_ups: CapabilityInvocationRequest::None })));
    }
    results
}

pub fn validation_errors(value: &Value) -> String {
    fn visit(value: &Value, output: &mut Vec<String>) {
        if output.len() >= 100 { return; }
        match value {
            Value::Object(fields) => {
                for (key, value) in fields {
                    if matches!(key.as_str(), "problems" | "execution_errors" | "cleanup_errors") {
                        if let Some(values) = value.as_array() {
                            for item in values.iter().filter_map(Value::as_str).take(100usize.saturating_sub(output.len())) {
                                if !output.iter().any(|existing| existing == item) { output.push(item.to_owned()); }
                            }
                        }
                    } else if !matches!(key.as_str(), "body" | "xml" | "diagnostics") {
                        visit(value, output);
                    }
                }
            }
            Value::Array(items) => { for item in items { visit(item, output); } }
            _ => {}
        }
    }
    let mut errors = Vec::new();
    visit(value, &mut errors);
    if errors.is_empty() {
        errors.push(value.get("summary").and_then(Value::as_str).unwrap_or("Development validation failed").to_owned());
    }
    errors.join("\n")
}

pub async fn invoke(context: &CapabilityContext<'_>, capability: &str, arguments: Value) -> Result<CapabilityResult> {
    context.ensure_active()?;
    let integration = registered().into_iter().find(|integration| integration.capability_keys().contains(&capability)).ok_or_else(|| anyhow!("Unknown capability '{}'", capability))?;
    let config = settings(context.local_state, integration.id()).ok_or_else(|| anyhow!("Enable the {} development integration for this workflow", integration.id()))?;
    integration.invoke(context, config, capability, arguments).await
}

pub(crate) fn global_state(run: &crate::models::WorkflowRun) -> Result<Value> {
    match run.context.pointer("/workflow_engine/global_state") {
        Some(value) => Ok(value.clone()),
        None => Ok(serde_json::to_value(&run.definition.globals)?),
    }
}

async fn list_integrations(State(state): State<AppState>, Path(run_id): Path<Uuid>) -> Result<Json<Value>, (axum::http::StatusCode, String)> {
    let run = load_run(&state, run_id).await.map_err(http_error)?;
    let global = global_state(&run).map_err(http_error)?;
    Ok(Json(json!({"integrations": registered().into_iter().map(|integration| {
        let mut descriptor = integration.descriptor();
        descriptor["id"] = json!(integration.id());
        descriptor["config"] = global.pointer("/capabilities/integrations").and_then(|value| value.get(integration.id())).cloned().unwrap_or_else(|| descriptor.get("default_config").cloned().unwrap_or_else(|| json!({})));
        descriptor["tools"] = settings(&global, integration.id()).map(|config| integration.tools(config)).unwrap_or_default().into();
        descriptor
    }).collect::<Vec<_>>()})))
}

#[derive(Deserialize)]
struct ManualToolRequest {
    tool: String,
    #[serde(default)]
    arguments: Value,
}

async fn manual_tool(State(state): State<AppState>, axum::Extension(auth): axum::Extension<crate::auth::RequestAuth>, Path((run_id, provider)): Path<(Uuid, String)>, Json(request): Json<ManualToolRequest>) -> Result<Json<Value>, (axum::http::StatusCode, String)> {
    let run = load_run(&state, run_id).await.map_err(http_error)?;
    if matches!(run.status, RunStatus::Running | RunStatus::Queued | RunStatus::Waiting) {
        return Err((axum::http::StatusCode::CONFLICT, "Pause the workflow before manually acquiring development context".into()));
    }
    let global = global_state(&run).map_err(http_error)?;
    let workspace = global.pointer("/resources/repo/repo_ref").and_then(Value::as_str).filter(|value| !value.trim().is_empty()).unwrap_or(&run.repo_ref);
    let context = ToolContext { app: state.clone(), principal: auth.principal(), run_id, workspace: PathBuf::from(workspace), cancellation: CancellationToken::new() };
    let result = execute_tool(&global, context, ToolCall { integration: provider, tool: request.tool, arguments: request.arguments }).await.map_err(http_error)?;
    Ok(Json(result))
}

fn http_error(error: impl std::fmt::Display) -> (axum::http::StatusCode, String) {
    (axum::http::StatusCode::BAD_REQUEST, error.to_string())
}

pub fn router() -> Router<AppState> {
    let router = Router::new().route("/api/workflow-runs/:run_id/integrations", get(list_integrations)).route("/api/workflow-runs/:run_id/integrations/:provider/tools", post(manual_tool));
    registered().into_iter().fold(router, |router, integration| router.merge(integration.router()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_integrations_do_not_reserve_filesystem_context() {
        let state = json!({"capabilities": {"integrations": {"sap": {"enabled": false}}}});
        assert!(active_context_roots(&state).is_empty());
    }

    #[test]
    fn enabled_sap_reserves_only_its_context_root() {
        let state = json!({"capabilities": {"integrations": {"sap": {"enabled": true, "context": {"mode": "manual"}}}}});
        assert_eq!(active_context_roots(&state), vec!["sap_adt".to_owned()]);
    }

    #[test]
    fn integration_is_disabled_without_explicit_enablement() {
        assert!(settings(&json!({"capabilities": {"integrations": {"test": {}}}}), "test").is_none());
        assert!(settings(&json!({"capabilities": {"integrations": {"test": {"enabled": true}}}}), "test").is_some());
    }

    #[test]
    fn ordinary_workflows_do_not_activate_development_integrations() {
        let states = [
            json!({}),
            json!({"capabilities": {}}),
            json!({"capabilities": {"integrations": {}}}),
            json!({"capabilities": {"integrations": {"sap": null}}}),
            json!({"capabilities": {"integrations": {"sap": {"validation": {"enabled": true}}}}}),
            json!({"capabilities": {"integrations": {"sap": {"enabled": false, "validation": {"enabled": true}, "context": {"mode": "automatic"}}}}}),
            json!({"capabilities": {"integrations": {"sap": {"enabled": "true"}}}}),
        ];
        for state in states {
            assert!(settings(&state, "sap").is_none());
            assert!(!validation_enabled(&state));
            assert!(!context_enabled(&state));
            assert!(automatic_tools(&state).is_empty());
            assert!(active_context_roots(&state).is_empty());
        }
    }

    #[test]
    fn sap_validation_requires_workflow_enablement() {
        let mut state = json!({"capabilities": {"integrations": {"sap": {"enabled": false, "validation": {"enabled": true}}}}});
        assert!(!validation_enabled(&state));
        state["capabilities"]["integrations"]["sap"]["enabled"] = json!(true);
        assert!(validation_enabled(&state));
        state["capabilities"]["integrations"]["sap"]["validation"]["enabled"] = json!(false);
        assert!(!validation_enabled(&state));
        assert!(context_enabled(&state));
    }

    #[test]
    fn disabling_sap_preserves_configuration_without_activating_hooks() {
        let mut state = json!({"capabilities": {"integrations": {"sap": {"enabled": true, "system_id": "development", "allowed_packages": ["ZSD"], "context": {"mode": "automatic"}, "validation": {"enabled": true}}}}});
        assert!(context_enabled(&state));
        assert!(validation_enabled(&state));
        assert!(!automatic_tools(&state).is_empty());
        state["capabilities"]["integrations"]["sap"]["enabled"] = json!(false);
        assert!(!context_enabled(&state));
        assert!(!validation_enabled(&state));
        assert!(automatic_tools(&state).is_empty());
        assert!(active_context_roots(&state).is_empty());
        assert_eq!(state.pointer("/capabilities/integrations/sap/system_id"), Some(&json!("development")));
        assert_eq!(state.pointer("/capabilities/integrations/sap/allowed_packages"), Some(&json!(["ZSD"])));
    }

    #[test]
    fn validation_errors_exclude_raw_response_bodies() {
        assert_eq!(validation_errors(&json!({"objects": [{"syntax": {"problems": ["Invalid statement"], "body": "raw XML"}}]})), "Invalid statement");
    }
}

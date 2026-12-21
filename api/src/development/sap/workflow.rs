use anyhow::{anyhow, bail, Result};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::BTreeSet;

use crate::{app_state::AppState, development::hooks::{DevelopmentIntegration, IntegrationRegistration, ToolContext}, engine::capabilities::registry::{CapabilityContext, CapabilityResult}};
use super::state::SapAdtState;

pub struct SapIntegration;

pub static INTEGRATION: SapIntegration = SapIntegration;

inventory::submit! { IntegrationRegistration(&INTEGRATION) }

pub fn default_config() -> Value {
    json!({
        "enabled": false,
        "system_id": "",

        "context": {"mode": "manual", "max_iterations": 8, "max_import_objects": 100, "allow_package_import": true},
        "validation": {"enabled": true},
        "transport": {"mode": "existing", "request": "", "description": "mdev development changes"}
    })
}

pub async fn connect(context: &ToolContext, config: &Value) -> Result<SapAdtState> {
    if config.get("enabled").and_then(Value::as_bool) != Some(true) {
        bail!("SAP development integration is disabled for this workflow");
    }
    context.ensure_active()?;
    let principal = context.principal.as_deref().ok_or_else(|| anyhow!("No authorized SAP execution identity is available"))?;
    let system = super::connections::workflow_system(&context.app, config).await?;
    let state = context.app.sap_connections.acquire(principal, &system).await?;
    context.ensure_active()?;
    Ok(state)
}

pub async fn execute_tool(context: &ToolContext, config: &Value, tool: &str, arguments: Value) -> Result<Value> {
    let state = connect(context, config).await?;
    let context = context.clone();
    let config = config.clone();
    let tool = tool.to_owned();
    tokio::task::spawn_blocking(move || super::context::execute(&context, &config, &tool, arguments, state)).await?
}



#[async_trait]
impl DevelopmentIntegration for SapIntegration {
    fn id(&self) -> &'static str { "sap" }

    fn descriptor(&self) -> Value {
        json!({"label": "SAP ADT", "description": "Remote ABAP development repository, context acquisition, syntax validation and transport delivery", "default_config": default_config()})
    }

    fn tools(&self, config: &Value) -> Vec<Value> { super::context::definitions(config) }

    fn context_enabled(&self, config: &Value) -> bool {
        config.get("enabled").and_then(Value::as_bool) == Some(true)
            && matches!(config.pointer("/context/mode").and_then(Value::as_str).unwrap_or("manual"), "manual" | "automatic")
    }

    fn validation_enabled(&self, config: &Value) -> bool {
        config.get("enabled").and_then(Value::as_bool) == Some(true)
            && config.pointer("/validation/enabled").and_then(Value::as_bool).unwrap_or(true)
    }

    fn context_roots(&self, _: &Value) -> Vec<String> { vec!["sap_adt".into()] }

    fn capability_keys(&self) -> &'static [&'static str] { &["sap/import", "sap/export"] }

    async fn run_tool(&self, context: &ToolContext, config: &Value, tool: &str, arguments: Value) -> Result<Value> {
        execute_tool(context, config, tool, arguments).await
    }

    async fn acquire_context(&self, context: &ToolContext, config: &Value, selection: &Value) -> Result<Vec<String>> {
        let automatic = config.pointer("/context/mode").and_then(Value::as_str) == Some("automatic");
        if selection.is_null() {
            if automatic { let _ = connect(context, config).await?; }
            return Ok(Vec::new());
        }
        let uris = selection.get("uris").and_then(Value::as_array).ok_or_else(|| anyhow!("Invalid SAP context selection"))?;
        if uris.is_empty() {
            if automatic { let _ = connect(context, config).await?; }
            return Ok(Vec::new());
        }
        if selection.get("system_id").and_then(Value::as_str) != config.get("system_id").and_then(Value::as_str) {
            bail!("SAP context selection belongs to a different target system. Update the stage context selection.");
        }
        let unique = uris.iter().map(|uri| uri.as_str().filter(|uri| !uri.trim().is_empty()).ok_or_else(|| anyhow!("Invalid selected SAP object URI"))).collect::<Result<BTreeSet<_>>>()?;
        let result = execute_tool(context, config, "import_objects", json!({"uris": unique})).await?;
        let imported = result.get("imported_objects").and_then(Value::as_array).ok_or_else(|| anyhow!("Selected SAP context could not be materialized"))?;
        let acquired = imported.iter().filter_map(|object| object.get("object_uri").and_then(Value::as_str)).collect::<BTreeSet<_>>();
        if result.get("ok").and_then(Value::as_bool) != Some(true) || acquired != unique {
            bail!("Not all selected SAP objects could be materialized. Review the stage context selection.");
        }
        let directories = imported.iter().map(|object| object.get("manifest_dir").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| anyhow!("Materialized SAP object has no workspace directory"))).collect::<Result<Vec<_>>>()?;
        Ok(directories)
    }

    async fn validate(&self, context: &CapabilityContext<'_>, config: &Value) -> Result<CapabilityResult> {
        super::export::execute(context, config, json!({"mode": "syntax", "auto_activate": false, "manifest_paths_text": ""})).await
    }

    async fn invoke(&self, context: &CapabilityContext<'_>, config: &Value, capability: &str, arguments: Value) -> Result<CapabilityResult> {
        match capability {
            "sap/import" => super::import::execute(context, config, arguments).await,
            "sap/export" => super::export::execute(context, config, arguments).await,
            _ => bail!("Unsupported SAP capability"),
        }
    }

    fn router(&self) -> axum::Router<AppState> { super::http::router() }
}

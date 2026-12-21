use anyhow::{bail, Result};
use serde_json::{json, Value};

use crate::{development::hooks, engine::capabilities::registry::{CapabilityContext, CapabilityInvocationRequest, CapabilityResult}};

pub async fn execute(context: &CapabilityContext<'_>, settings: &Value, arguments: Value) -> Result<CapabilityResult> {
    context.ensure_active()?;
    let mut config = context.local_state.pointer("/config/sap_import").and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(arguments) = arguments.as_object() { config.extend(arguments.clone()); }
    let config = Value::Object(config);
    let mut uris = config.get("selected_objects").and_then(Value::as_array).into_iter().flatten().filter_map(|object| object.get("object_uri").and_then(Value::as_str)).filter(|value| !value.trim().is_empty()).map(str::to_owned).collect::<Vec<_>>();
    uris.extend(super::common::split_multiline_items(config.get("object_uris_text").and_then(Value::as_str).unwrap_or_default()));
    uris.sort();
    uris.dedup();
    let (tool, arguments) = if !uris.is_empty() {
        ("import_objects", json!({"uris": uris}))
    } else {
        let package = config.get("package_name").and_then(Value::as_str).unwrap_or_default();
        if package.trim().is_empty() { bail!("Select an SAP package or repository objects to import"); }
        ("import_package", json!({"package": package, "recursive": config.get("include_subpackages").and_then(Value::as_bool).unwrap_or(false)}))
    };
    let execution_context = hooks::tool_context(context);
    let payload = super::workflow::execute_tool(&execution_context, settings, tool, arguments).await?;
    Ok(CapabilityResult { ok: payload.get("ok").and_then(Value::as_bool).unwrap_or(false), capability: "sap/import".into(), payload, follow_ups: CapabilityInvocationRequest::None })
}

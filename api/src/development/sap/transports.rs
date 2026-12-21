use anyhow::{anyhow, bail, Context, Result};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs::{self, OpenOptions}, io::Write, path::Path};
use uuid::Uuid;

use super::{client::{escape_xml, session}, common::safe_path, state::SapAdtState, discovery::normalize_package};

#[derive(Clone, Debug, Serialize, Deserialize)]
struct TransportReceipt {
    environment: String,
    status: String,
    request: Option<String>,
    package: Option<String>,
}

fn valid_request(value: &str) -> bool {
    value.len() == 10 && value.bytes().all(|value| value.is_ascii_alphanumeric())
}

fn parse_created_request(body: &str, location: Option<&str>) -> Result<String> {
    let mut candidates = std::collections::BTreeSet::new();
    if let Some(location) = location {
        let path = location.split('?').next().unwrap_or_default().trim_end_matches('/');
        if let Some(number) = path.rsplit('/').next().filter(|value| valid_request(value)) { candidates.insert(number.to_ascii_uppercase()); }
    }
    if valid_request(body.trim()) { candidates.insert(body.trim().to_ascii_uppercase()); }
    if let Ok(document) = roxmltree::Document::parse(body) {
        for node in document.descendants().filter(|node| node.is_element()) {
            if matches!(node.tag_name().name().to_ascii_uppercase().as_str(), "CORRNR" | "TRKORR" | "REQUEST_NUMBER") {
                if let Some(number) = node.text().map(str::trim).filter(|value| valid_request(value)) { candidates.insert(number.to_ascii_uppercase()); }
            }
        }
    }
    if candidates.len() != 1 { bail!("SAP transport creation returned no unambiguous request number; reconcile the request before retrying"); }
    candidates.into_iter().next().ok_or_else(|| anyhow!("Transport response contains no request"))
}

fn create(state: &mut SapAdtState, package: &str, description: &str) -> Result<String> {
    let description = description.trim();
    if description.is_empty() || description.chars().count() > 60 { bail!("Transport description must contain between 1 and 60 characters"); }
    let body = format!("<?xml version='1.0' encoding='UTF-8'?><asx:abap xmlns:asx='http://www.sap.com/abapxml' version='1.0'><asx:values><DATA><DEVCLASS>{}</DEVCLASS><REQUEST_TEXT>{}</REQUEST_TEXT></DATA></asx:values></asx:abap>", escape_xml(package), escape_xml(description));
    let response = session(state)?.request(Method::POST, "/sap/bc/adt/cts/transports", "application/xml, text/xml, application/vnd.sap.as+xml", Some("application/vnd.sap.as+xml; charset=UTF-8; dataname=com.sap.adt.CreateCorrectionRequest"), Some(&body), false)?.require_success("create transport request")?;
    parse_created_request(&response.body, response.header("location").as_deref())
}

pub fn resolve(state: &mut SapAdtState, workspace: &Path, run_id: Uuid, environment: &str, config: &Value, existing: Option<&str>, packages: &[String]) -> Result<String> {
    let relative = format!(".mdev/integrations/sap/{}/transport.json", run_id);
    let path = safe_path(workspace, &relative)?;
    let configured = config.pointer("/transport/request").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    let explicit = existing.map(str::trim).filter(|value| !value.is_empty());
    if let (Some(configured), Some(explicit)) = (configured, explicit) {
        if !configured.eq_ignore_ascii_case(explicit) { bail!("Stage transport differs from the workflow transport"); }
    }
    let requested = configured.or(explicit).map(str::to_ascii_uppercase);
    if let Some(request) = &requested {
        if !valid_request(request) { bail!("Invalid SAP transport request or task number"); }
    }
    if path.exists() {
        let receipt: TransportReceipt = serde_json::from_slice(&fs::read(&path)?).context("Transport receipt requires reconciliation")?;
        if receipt.environment != environment { bail!("Workflow transport belongs to another SAP environment"); }
        if receipt.status != "resolved" { bail!("A previous transport creation has an uncertain outcome; reconcile it before retrying"); }
        let request = receipt.request.ok_or_else(|| anyhow!("Transport receipt has no request number"))?;
        if requested.as_ref().is_some_and(|value| value != &request) { bail!("Workflow transport cannot be changed after assignment"); }
        return Ok(request);
    }
    let mode = config.pointer("/transport/mode").and_then(Value::as_str).unwrap_or("existing");
    if !matches!(mode, "existing" | "create" | "existing_or_create") { bail!("Invalid workflow transport policy"); }
    if mode == "create" && requested.is_some() { bail!("Create mode cannot specify an existing transport"); }
    if mode == "existing" && requested.is_none() { bail!("Select an existing transport request or task before SAP validation"); }
    let package = if requested.is_none() {
        let unique = packages.iter().collect::<std::collections::BTreeSet<_>>();
        if unique.len() != 1 { bail!("Automatic transport creation requires a single development package; select an existing transport for multi-package delivery"); }
        let package = (*unique.into_iter().next().unwrap()).clone();
        Some(normalize_package(&package)?)
    } else { None };
    let mut receipt = TransportReceipt { environment: environment.to_owned(), status: if requested.is_some() { "resolved".into() } else { "creating".into() }, request: requested, package };
    fs::create_dir_all(path.parent().ok_or_else(|| anyhow!("Invalid transport receipt directory"))?)?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(&path).context("Another transport operation already exists for this workflow")?;
    file.write_all(&serde_json::to_vec_pretty(&receipt)?)?;
    file.sync_all()?;
    drop(file);
    if receipt.status == "creating" {
        let request = create(state, receipt.package.as_deref().unwrap(), config.pointer("/transport/description").and_then(Value::as_str).unwrap_or("mdev development changes"))?;
        receipt.request = Some(request);
        receipt.status = "resolved".into();
        fs::write(&path, serde_json::to_vec_pretty(&receipt)?).context("SAP created a transport but the workflow receipt could not be persisted")?;
    }
    receipt.request.ok_or_else(|| anyhow!("Transport assignment is unavailable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_transport_creation_location() {
        assert_eq!(parse_created_request("", Some("/sap/bc/adt/cts/transports/DEVK900123")).unwrap(), "DEVK900123");
    }

    #[test]
    fn ambiguous_transport_response_is_rejected() {
        assert!(parse_created_request("<DATA><CORRNR>DEVK900123</CORRNR><TRKORR>DEVK900124</TRKORR></DATA>", None).is_err());
    }
}

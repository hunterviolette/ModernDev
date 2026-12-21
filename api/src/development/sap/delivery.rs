use anyhow::{anyhow, bail, Context, Result};
use reqwest::Method;
use roxmltree::Document;

use crate::development::{content_revision, ResourceContent, delivery::{DeliveryReport, DeliveryTarget, Diagnostic, ObjectChange, ObjectDelivery, OperationResult, ResourceDelivery}};
use super::{client::{escape_xml, session, with_query, Response}, metadata::{supported_media, AdtObjectBinding, AdtResourceBinding}, state::SapAdtState};

const XML: &str = "application/xml, text/xml, */*";
const LOCK_MEDIA: &str = "application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result2;q=0.9";

type Change = ObjectChange<AdtObjectBinding, AdtResourceBinding>;

struct Lock {
    uri: String,
    handle: String,
    transport: Option<String>,
}

fn text_value(xml: &str, name: &str) -> Option<String> {
    let document = Document::parse(xml).ok()?;
    document.descendants().find(|node| node.is_element() && node.tag_name().name().eq_ignore_ascii_case(name)).and_then(|node| node.text()).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned)
}

fn acquire(state: &mut SapAdtState, uri: &str) -> Result<Lock> {
    let endpoint = with_query(uri, &[("_action", "LOCK"), ("accessMode", "MODIFY")])?;
    let response = session(state)?.request(Method::POST, &endpoint, LOCK_MEDIA, None, None, true)?.require_success("lock object")?;
    let handle = text_value(&response.body, "LOCK_HANDLE").or_else(|| text_value(&response.body, "lockHandle")).or_else(|| response.header("x-lock-handle")).or_else(|| response.header("x-lockhandle")).ok_or_else(|| anyhow!("SAP returned no lock handle; lock state is uncertain"))?;
    let transport = text_value(&response.body, "CORRNR").or_else(|| text_value(&response.body, "corrNr"));
    Ok(Lock { uri: uri.to_owned(), handle, transport })
}

fn release(state: &mut SapAdtState, lock: &Lock) -> Result<()> {
    session(state)?.release_lock(&lock.uri, &lock.handle)
}

pub fn read_version(state: &mut SapAdtState, binding: &AdtResourceBinding, version: &str, stateful: bool) -> Result<Option<ResourceContent>> {
    let endpoint = with_query(&binding.uri, &[("version", version)])?;
    let response = session(state)?.request(Method::GET, &endpoint, &binding.content_type, None, None, stateful)?;
    if response.status == 404 && version == "inactive" {
        return Ok(None);
    }
    let response = response.require_success("read source version")?;
    if !response.header("content-type").as_deref().is_some_and(supported_media) {
        bail!("Unexpected media type for ADT source resource");
    }
    Ok(Some(ResourceContent::new(response.body)))
}

fn diagnostics(response: &Response, require_document: bool) -> Result<Vec<Diagnostic>> {
    if response.body.trim().is_empty() {
        if require_document {
            bail!("ADT returned no validation document");
        }
        return Ok(Vec::new());
    }
    let document = Document::parse(&response.body).context("ADT returned malformed diagnostic XML")?;
    let root = document.root_element().tag_name().name();
    if require_document && !matches!(root, "checkMessages" | "checkMessageList" | "checkRunReports" | "checkRunReport" | "checkRun" | "checkReport") {
        bail!("Unrecognized ADT validation document: {}", root);
    }
    let mut out = Vec::new();
    for node in document.descendants().filter(|node| node.is_element()) {
        if !matches!(node.tag_name().name(), "message" | "checkMessage" | "problem" | "exception" | "exceptionInfo" | "msg") {
            continue;
        }
        let attr = |name: &str| node.attributes().find(|attribute| attribute.name() == name).map(|attribute| attribute.value().to_owned());
        let resource = attr("uri").or_else(|| attr("objectUri"));
        let position = resource.as_deref().and_then(|uri| uri.split_once("#start=")).and_then(|(_, value)| value.split_once(','));
        let line = attr("line").and_then(|value| value.parse().ok()).or_else(|| position.and_then(|(line, _)| line.parse().ok()));
        let column = attr("column").and_then(|value| value.parse().ok()).or_else(|| position.and_then(|(_, column)| column.split(|character: char| !character.is_ascii_digit()).next()?.parse().ok()));
        let message = attr("shortText").or_else(|| attr("message")).unwrap_or_else(|| node.descendants().filter(|child| child.is_text()).filter_map(|child| child.text()).collect::<Vec<_>>().join(" ").trim().to_owned());
        out.push(Diagnostic { severity: attr("severity").or_else(|| attr("type")).unwrap_or_else(|| "error".into()), message, code: attr("code").or_else(|| attr("msgid")), resource, line, column });
    }
    Ok(out)
}

fn result(response: Response, require_document: bool) -> OperationResult {
    let parsed = diagnostics(&response, require_document);
    let success = response.success();
    let mut output = match parsed {
        Ok(diagnostics) => OperationResult { ok: success && !diagnostics.iter().any(Diagnostic::blocking), problems: diagnostics.iter().map(Diagnostic::display).collect(), diagnostics, ..Default::default() },
        Err(error) => OperationResult::failure(error.to_string()),
    };
    output.status = Some(response.status);
    output.body = response.body;
    if !success && output.problems.is_empty() {
        output.ok = false;
        output.problems.push(format!("ADT returned HTTP {}", response.status));
    }
    output
}

fn write_resource(state: &mut SapAdtState, binding: &AdtResourceBinding, lock: &Lock, transport: Option<&str>, source: &str) -> Result<OperationResult> {
    let mut pairs = vec![("lockHandle", lock.handle.as_str())];
    if let Some(transport) = transport {
        pairs.push(("corrNr", transport));
    }
    let endpoint = with_query(&binding.uri, &pairs)?;
    let response = session(state)?.request(Method::PUT, &endpoint, "text/plain, application/xml, text/xml, */*", Some(&binding.content_type), Some(source), true)?;
    Ok(result(response, false))
}

fn format_source(state: &mut SapAdtState, change: &Change, source: &str) -> Result<String> {
    if !change.object.identity.object_type.starts_with("DDLS/") {
        return Ok(source.to_owned());
    }
    let response = session(state)?.request(Method::POST, "/sap/bc/adt/ddic/ddl/formatter/identifiers", "text/plain", Some("text/plain"), Some(source), true)?.require_success("DDL identifier formatting")?;
    if !response.header("content-type").as_deref().is_some_and(supported_media) || (response.body.is_empty() && !source.is_empty()) {
        bail!("DDL formatter returned an unexpected representation");
    }
    Ok(response.body)
}

fn check_object(state: &mut SapAdtState, uri: &str) -> Result<OperationResult> {
    let body = format!("<chkrun:checkObjectList xmlns:chkrun='http://www.sap.com/adt/checkrun' xmlns:adtcore='http://www.sap.com/adt/core'><chkrun:checkObject adtcore:uri='{}' chkrun:version='inactive'/></chkrun:checkObjectList>", escape_xml(uri));
    let response = session(state)?.request(Method::POST, "/sap/bc/adt/checkruns?reporters=abapCheckRun", "application/vnd.sap.adt.checkmessages+xml", Some("application/vnd.sap.adt.checkobjects+xml"), Some(&body), true)?;
    Ok(result(response, true))
}

fn activate_objects(state: &mut SapAdtState, changes: &[Change]) -> Result<OperationResult> {
    let mut body = String::from("<adtcore:objectReferences xmlns:adtcore='http://www.sap.com/adt/core'>");
    for change in changes {
        body.push_str(&format!("<adtcore:objectReference adtcore:uri='{}'/>", escape_xml(&change.object.binding.activation_uri)));
    }
    body.push_str("</adtcore:objectReferences>");
    let response = session(state)?.request(Method::POST, "/sap/bc/adt/activation?method=activate&preauditRequested=true", XML, Some("application/xml; charset=utf-8"), Some(&body), true)?;
    Ok(result(response, false))
}

fn verify_locked(state: &mut SapAdtState, changes: &[Change]) -> Result<()> {
    for change in changes {
        for resolved in &change.object.resources {
            let key = &resolved.descriptor.identity.key;
            if change.resources.iter().any(|resource| &resource.key == key) {
                continue;
            }
            if !resolved.descriptor.capabilities.read {
                bail!("Cannot verify unchanged resource {}:{} before remote validation", change.object.identity.name, key);
            }
            let active = read_version(state, &resolved.binding, "active", true)?.ok_or_else(|| anyhow!("Active source is unavailable for {}:{}", change.object.identity.name, key))?;
            if let Some(inactive) = read_version(state, &resolved.binding, "inactive", true)? {
                if inactive.revision != active.revision {
                    bail!("Unrecognized inactive changes in unselected resource {}:{}", change.object.identity.name, key);
                }
            }
        }
        for resource in &change.resources {
            let binding = &change.object.resource(&resource.key)?.binding;
            let active = read_version(state, binding, "active", true)?.ok_or_else(|| anyhow!("Active source is unavailable"))?;
            if active.revision != resource.expected_active {
                bail!("Active source conflict in {}:{}", change.object.identity.name, resource.key);
            }
            if let Some(inactive) = read_version(state, binding, "inactive", true)? {
                let known = inactive.revision == active.revision || resource.expected_inactive.as_deref() == Some(inactive.revision.as_str());
                if !known {
                    bail!("Unrecognized inactive source in {}:{}", change.object.identity.name, resource.key);
                }
            }
        }
    }
    Ok(())
}

fn execute_locked(state: &mut SapAdtState, changes: &[Change], target: &DeliveryTarget, locks: &[(usize, Lock)], report: &mut DeliveryReport) -> Result<()> {
    verify_locked(state, changes)?;
    let mut transports = Vec::new();
    for (index, lock) in locks {
        let configured = target.reference.as_deref().filter(|value| !value.trim().is_empty());
        if let (Some(configured), Some(actual)) = (configured, lock.transport.as_deref()) {
            if !configured.eq_ignore_ascii_case(actual) {
                bail!("SAP assigned a different transport for {}", changes[*index].object.identity.name);
            }
        }
        transports.push((*index, configured.map(str::to_owned).or_else(|| lock.transport.clone())));
    }
    let mut formatted = Vec::new();
    for change in changes {
        let mut sources = Vec::new();
        for resource in &change.resources {
            sources.push(format_source(state, change, &resource.source)?);
        }
        formatted.push(sources);
    }
    for (index, lock) in locks {
        let change = &changes[*index];
        let transport = transports.iter().find(|(candidate, _)| candidate == index).and_then(|(_, value)| value.as_deref());
        for (resource_index, resource) in change.resources.iter().enumerate() {
            let binding = &change.object.resource(&resource.key)?.binding;
            let source = &formatted[*index][resource_index];
            let outcome = &mut report.objects[*index].resources[resource_index];
            outcome.update = write_resource(state, binding, lock, transport, source).unwrap_or_else(|error| OperationResult::failure(error.to_string()));
            if !outcome.update.ok {
                return Ok(());
            }
            let revision = content_revision(source);
            match read_version(state, binding, "inactive", true) {
                Ok(Some(inactive)) if inactive.revision == revision => outcome.staged_revision = Some(revision),
                Ok(_) => {
                    outcome.update = OperationResult::failure("Written inactive source could not be verified");
                    return Ok(());
                }
                Err(error) => {
                    outcome.update = OperationResult::failure(error.to_string());
                    return Ok(());
                }
            }
        }
    }
    for (index, change) in changes.iter().enumerate() {
        let check = check_object(state, &change.object.binding.metadata_uri).unwrap_or_else(|error| OperationResult::failure(error.to_string()));
        for resource in &mut report.objects[index].resources {
            resource.syntax = check.clone();
        }
    }
    if !target.activate || !report.ok(false) {
        return Ok(());
    }
    let activation = activate_objects(state, changes).unwrap_or_else(|error| OperationResult::failure(error.to_string()));
    for (index, change) in changes.iter().enumerate() {
        let mut object_activation = activation.clone();
        for (resource_index, resource) in change.resources.iter().enumerate() {
            let binding = &change.object.resource(&resource.key)?.binding;
            let outcome = &mut report.objects[index].resources[resource_index];
            match read_version(state, binding, "active", true) {
                Ok(Some(active)) if outcome.staged_revision.as_deref() == Some(active.revision.as_str()) => {
                    outcome.active_revision = Some(active.revision);
                    outcome.staged_revision = None;
                }
                Ok(_) => {
                    object_activation.ok = false;
                    object_activation.problems.push(format!("Activation was not verified for {}", resource.key));
                }
                Err(error) => {
                    object_activation.ok = false;
                    object_activation.problems.push(error.to_string());
                }
            }
        }
        report.objects[index].activation = Some(object_activation);
    }
    Ok(())
}

pub fn deliver(state: &mut SapAdtState, changes: &[Change], target: &DeliveryTarget) -> Result<DeliveryReport> {
    let mut report = DeliveryReport {
        objects: changes.iter().map(|change| ObjectDelivery { resources: change.resources.iter().map(|resource| ResourceDelivery { key: resource.key.clone(), update: OperationResult::failure("Update not attempted"), syntax: OperationResult::failure("Validation not attempted"), ..Default::default() }).collect(), activation: None }).collect(),
        ..Default::default()
    };
    let mut order = (0..changes.len()).collect::<Vec<_>>();
    order.sort_by(|left, right| changes[*left].object.identity.cmp(&changes[*right].object.identity));
    let mut locks = Vec::new();
    for index in order {
        match acquire(state, &changes[index].object.binding.lock_uri) {
            Ok(lock) => locks.push((index, lock)),
            Err(error) => {
                report.execution_errors.push(format!("Failed to lock {}: {}", changes[index].object.identity.name, error));
                break;
            }
        }
    }
    if locks.len() == changes.len() {
        if let Err(error) = execute_locked(state, changes, target, &locks, &mut report) {
            report.execution_errors.push(format!("{:#}", error));
        }
    }
    for (_, lock) in locks.iter().rev() {
        if let Err(error) = release(state, lock) {
            report.cleanup_errors.push(format!("Failed to release {}: {}", lock.uri, error));
        }
    }
    Ok(report)
}

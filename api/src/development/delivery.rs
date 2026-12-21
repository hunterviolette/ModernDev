use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use super::{DevelopmentProvider, ResolvedObject};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Diagnostic {
    pub severity: String,
    pub message: String,
    pub code: Option<String>,
    pub resource: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

impl Diagnostic {
    pub fn display(&self) -> String {
        let location = match (self.line, self.column) {
            (Some(line), Some(column)) => format!("line {}, column {}: ", line, column),
            (Some(line), None) => format!("line {}: ", line),
            _ => String::new(),
        };
        format!("{}: {}{}", self.severity, location, self.message)
    }

    pub fn blocking(&self) -> bool {
        !matches!(self.severity.to_ascii_lowercase().as_str(), "w" | "warning" | "i" | "info" | "information" | "s" | "success")
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct OperationResult {
    pub ok: bool,
    pub status: Option<u16>,
    pub body: String,
    pub diagnostics: Vec<Diagnostic>,
    pub problems: Vec<String>,
}

impl OperationResult {
    pub fn failure(message: impl Into<String>) -> Self {
        let diagnostic = Diagnostic { severity: "error".into(), message: message.into(), code: None, resource: None, line: None, column: None };
        Self { problems: vec![diagnostic.display()], diagnostics: vec![diagnostic], ..Self::default() }
    }
}

#[derive(Clone, Debug)]
pub struct ResourceChange {
    pub key: String,
    pub source: String,
    pub expected_active: String,
    pub expected_inactive: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ObjectChange<B, R> {
    pub object: ResolvedObject<B, R>,
    pub resources: Vec<ResourceChange>,
}

#[derive(Clone, Debug)]
pub struct DeliveryTarget {
    pub reference: Option<String>,
    pub activate: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ResourceDelivery {
    pub key: String,
    pub update: OperationResult,
    pub syntax: OperationResult,
    pub staged_revision: Option<String>,
    pub active_revision: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ObjectDelivery {
    pub resources: Vec<ResourceDelivery>,
    pub activation: Option<OperationResult>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct DeliveryReport {
    pub objects: Vec<ObjectDelivery>,
    pub cleanup_errors: Vec<String>,
    pub execution_errors: Vec<String>,
}

impl DeliveryReport {
    pub fn ok(&self, activate: bool) -> bool {
        self.cleanup_errors.is_empty() && self.execution_errors.is_empty() && !self.objects.is_empty() && self.objects.iter().all(|object| {
            !object.resources.is_empty() && object.resources.iter().all(|resource| resource.update.ok && resource.syntax.ok && (!activate || resource.active_revision.is_some())) && (!activate || object.activation.as_ref().is_some_and(|result| result.ok))
        })
    }
}

pub fn execute<P: DevelopmentProvider>(provider: &mut P, changes: &[ObjectChange<P::ObjectBinding, P::ResourceBinding>], target: &DeliveryTarget) -> Result<DeliveryReport> {
    if changes.is_empty() {
        bail!("Development changeset is empty");
    }
    let mut objects = BTreeSet::new();
    for change in changes {
        change.object.validate()?;
        if !objects.insert(change.object.identity.clone()) {
            bail!("Duplicate development object in changeset");
        }
        if change.resources.is_empty() || !change.object.capabilities.validate || (target.activate && !change.object.capabilities.activate) {
            bail!("Unsupported delivery operation for {}", change.object.identity.name);
        }
        let mut resources = BTreeSet::new();
        for resource in &change.resources {
            if !resources.insert(resource.key.as_str()) || resource.expected_active.is_empty() {
                bail!("Duplicate resource or missing baseline: {}", resource.key);
            }
            if !change.object.resource(&resource.key)?.descriptor.capabilities.write {
                bail!("Resource {} is not writable", resource.key);
            }
        }
    }
    provider.deliver(changes, target)
}

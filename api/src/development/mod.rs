pub mod sap;
pub mod delivery;
pub mod hooks;
pub mod context_acquisition;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub struct ObjectIdentity {
    pub provider: String,
    pub namespace: String,
    pub object_type: String,
    pub name: String,
}

impl ObjectIdentity {
    pub fn validate(&self) -> Result<()> {
        if [&self.provider, &self.namespace, &self.object_type, &self.name].iter().any(|value| value.trim().is_empty()) {
            bail!("Development object identity is incomplete");
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub struct ResourceIdentity {
    pub object: ObjectIdentity,
    pub key: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    Source,
    Definition,
    Implementation,
    Test,
    Include,
    Metadata,
    Documentation,
    Unknown,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct ResourceCapabilities {
    pub read: bool,
    pub write: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct ObjectCapabilities {
    pub validate: bool,
    pub activate: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct ResourceDescriptor {
    pub identity: ResourceIdentity,
    pub kind: ResourceKind,
    pub path: String,
    pub capabilities: ResourceCapabilities,
}

#[derive(Clone, Debug)]
pub struct ResolvedResource<B> {
    pub descriptor: ResourceDescriptor,
    pub binding: B,
}

#[derive(Clone, Debug)]
pub struct ResolvedObject<B, R> {
    pub identity: ObjectIdentity,
    pub capabilities: ObjectCapabilities,
    pub binding: B,
    pub resources: Vec<ResolvedResource<R>>,
}

impl<B, R> ResolvedObject<B, R> {
    pub fn validate(&self) -> Result<()> {
        self.identity.validate()?;
        let mut keys = BTreeSet::new();
        let mut paths = BTreeSet::new();
        for resource in &self.resources {
            let descriptor = &resource.descriptor;
            if descriptor.identity.object != self.identity {
                bail!("Resource belongs to a different development object");
            }
            if descriptor.identity.key.trim().is_empty() || !keys.insert(descriptor.identity.key.as_str()) {
                bail!("Duplicate or empty resource identity: {}", descriptor.identity.key);
            }
            if descriptor.path.is_empty() || descriptor.path.contains('/') || descriptor.path.contains('\\') || descriptor.path.contains(':') || descriptor.path == "." || descriptor.path == ".." {
                bail!("Invalid resource path: {}", descriptor.path);
            }
            if !paths.insert(descriptor.path.to_ascii_lowercase()) {
                bail!("Duplicate normalized resource path: {}", descriptor.path);
            }
        }
        Ok(())
    }

    pub fn resource(&self, key: &str) -> Result<&ResolvedResource<R>> {
        self.resources.iter().find(|resource| resource.descriptor.identity.key == key).ok_or_else(|| anyhow::anyhow!("Resource {} is not available on the target system", key))
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct ResourceContent {
    pub body: String,
    pub revision: String,
}

impl ResourceContent {
    pub fn new(body: String) -> Self {
        let revision = content_revision(&body);
        Self { body, revision }
    }
}

pub fn content_revision(body: &str) -> String {
    hex::encode(Sha256::digest(body.replace("\r\n", "\n").as_bytes()))
}

pub trait DevelopmentProvider {
    type ObjectBinding;
    type ResourceBinding;

    fn discover(&mut self, identity: &ObjectIdentity) -> Result<ResolvedObject<Self::ObjectBinding, Self::ResourceBinding>>;

    fn read(&mut self, resource: &ResolvedResource<Self::ResourceBinding>) -> Result<ResourceContent>;

    fn deliver(&mut self, changes: &[delivery::ObjectChange<Self::ObjectBinding, Self::ResourceBinding>], target: &delivery::DeliveryTarget) -> Result<delivery::DeliveryReport>;

}

pub fn verify_baseline(baseline: &str, remote: &ResourceContent, proposed: &str) -> Result<()> {
    if baseline.is_empty() {
        bail!("Development resource has no baseline revision");
    }
    if remote.revision != baseline && remote.revision != content_revision(proposed) {
        bail!("Remote development resource has changed since materialization");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn baseline_normalizes_line_endings() {
        assert_eq!(content_revision("a\r\nb"), content_revision("a\nb"));
    }

    #[test]
    fn baseline_detects_remote_conflicts() {
        let baseline = content_revision("original");
        assert!(verify_baseline(&baseline, &ResourceContent::new("original".into()), "modified").is_ok());
        assert!(verify_baseline(&baseline, &ResourceContent::new("modified".into()), "modified").is_ok());
        assert!(verify_baseline(&baseline, &ResourceContent::new("other".into()), "modified").is_err());
    }
}

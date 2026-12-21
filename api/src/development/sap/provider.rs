use anyhow::{anyhow, bail, Context, Result};
use std::collections::{BTreeMap, BTreeSet};

use crate::development::{DevelopmentProvider, ObjectIdentity, ResourceContent, delivery::{DeliveryReport, DeliveryTarget, ObjectChange}};
use super::{client, discovery, metadata::{parse_metadata, resolve_uri, AdtObject, AdtObjectBinding, AdtResource, AdtResourceBinding, SOURCE_RELATION}, sap_adt_manifest::{SapAdtManifestDocument, SapAdtManifestResource, SapAdtObjectManifest}, state::{SapAdtObjectSummary, SapAdtState}};

const METADATA_ACCEPT: &str = "application/xml, text/xml, application/vnd.sap.adt.basic.object.properties+xml, */*;q=0.1";

pub struct SapAdtProvider<'a> {
    state: &'a mut SapAdtState,
    packages: BTreeMap<String, Vec<SapAdtObjectSummary>>,
}

impl<'a> SapAdtProvider<'a> {
    pub fn new(state: &'a mut SapAdtState) -> Self {
        Self { state, packages: BTreeMap::new() }
    }

    pub fn environment(&self) -> String {
        format!("{}|{}", self.state.base_url.trim_end_matches('/').to_ascii_lowercase(), self.state.client)
    }

    pub fn resolve_transport(&mut self, workspace: &std::path::Path, run_id: uuid::Uuid, config: &serde_json::Value, existing: Option<&str>, packages: &[String]) -> Result<String> {
        let environment = self.environment();
        super::transports::resolve(self.state, workspace, run_id, &environment, config, existing, packages)
    }

    pub fn list_objects(&mut self, package: &str, recursive: bool) -> Result<Vec<SapAdtObjectSummary>> {
        discovery::list_objects(self.state, package, recursive)
    }

    pub fn search_objects(&mut self, query: &str) -> Result<Vec<SapAdtObjectSummary>> {
        discovery::search_objects(self.state, query)
    }

    pub fn discover_uri(&mut self, uri: &str) -> Result<AdtObject> {
        let uri = resolve_uri(&self.state.base_url, uri, uri)?;
        let response = client::read_object(self.state, &uri, Some(METADATA_ACCEPT))?;
        parse_metadata(&self.state.base_url, &uri, &response.body)
    }

    pub fn materialize(&mut self, object: &AdtObject) -> Result<SapAdtObjectManifest> {
        let mut manifest = SapAdtObjectManifest {
            schema_version: 2,
            source_environment: Some(self.environment()),
            metadata_uri: object.binding.metadata_uri.clone(),
            object_uri: object.resources.iter().find(|resource| resource.descriptor.identity.key == "main").map(|resource| resource.binding.uri.clone()),
            object_name: Some(object.identity.name.clone()),
            object_type: Some(object.identity.object_type.clone()),
            package_name: Some(object.identity.namespace.clone()),
            metadata_xml: object.binding.metadata_xml.clone(),
            relationships: object.binding.relationships.clone(),
            ..Default::default()
        };
        manifest.documents.push(SapAdtManifestDocument { id: "metadata".into(), uri: object.binding.metadata_uri.clone(), title: Some("metadata".into()), content_type: Some("application/xml".into()), path: "metadata.xml".into(), body: object.binding.metadata_xml.clone(), ..Default::default() });
        for resource in &object.resources {
            let content = self.read(resource)?;
            let descriptor = &resource.descriptor;
            let key = descriptor.identity.key.clone();
            manifest.baseline_sha256.insert(key.clone(), content.revision.clone());
            manifest.local_sha256.insert(key.clone(), content.revision);
            manifest.resources.push(SapAdtManifestResource {
                id: key.clone(), uri: resource.binding.uri.clone(), rel: SOURCE_RELATION.into(), title: Some(key), content_type: Some(resource.binding.content_type.clone()), path: descriptor.path.clone(), readable: descriptor.capabilities.read, editable: descriptor.capabilities.write, activatable: object.capabilities.activate, role: "source".into(), body: content.body, ..Default::default()
            });
        }
        Ok(manifest)
    }
}

impl DevelopmentProvider for SapAdtProvider<'_> {
    type ObjectBinding = AdtObjectBinding;
    type ResourceBinding = AdtResourceBinding;

    fn discover(&mut self, identity: &ObjectIdentity) -> Result<AdtObject> {
        identity.validate()?;
        if identity.provider != "sap_adt" {
            bail!("Invalid SAP development object identity");
        }
        if !self.packages.contains_key(&identity.namespace) {
            let objects = self.list_objects(&identity.namespace, false)?;
            self.packages.insert(identity.namespace.clone(), objects);
        }
        let candidates = self.packages.get(&identity.namespace).ok_or_else(|| anyhow!("Package discovery unavailable"))?;
        let mut uris = BTreeSet::new();
        for candidate in candidates {
            if candidate.name.eq_ignore_ascii_case(&identity.name) && candidate.object_type.eq_ignore_ascii_case(&identity.object_type) {
                uris.insert(candidate.uri.clone());
            }
        }
        if uris.len() != 1 {
            bail!("Expected one object matching {}/{}/{}, found {}", identity.namespace, identity.object_type, identity.name, uris.len());
        }
        let object = self.discover_uri(&uris.into_iter().next().unwrap())?;
        if &object.identity != identity {
            bail!("Current ADT metadata does not match the requested object identity");
        }
        Ok(object)
    }

    fn read(&mut self, resource: &AdtResource) -> Result<ResourceContent> {
        super::delivery::read_version(self.state, &resource.binding, "active", false)?.ok_or_else(|| anyhow!("Active source is missing for {}", resource.descriptor.identity.key))
    }

    fn deliver(&mut self, changes: &[ObjectChange<AdtObjectBinding, AdtResourceBinding>], target: &DeliveryTarget) -> Result<DeliveryReport> {
        super::delivery::deliver(self.state, changes, target)
    }
}

pub fn manifest_identity(manifest: &SapAdtObjectManifest) -> Result<ObjectIdentity> {
    let identity = ObjectIdentity { provider: "sap_adt".into(), namespace: manifest.package_name.as_deref().unwrap_or_default().trim().to_ascii_uppercase(), object_type: manifest.object_type.as_deref().unwrap_or_default().trim().to_ascii_uppercase(), name: manifest.object_name.as_deref().unwrap_or_default().trim().to_ascii_uppercase() };
    identity.validate()?;
    Ok(identity)
}

pub fn crawl_object_manifest(state: &mut SapAdtState, uri: &str, name: Option<&str>, object_type: Option<&str>, package: Option<&str>) -> Result<SapAdtObjectManifest> {
    let mut provider = SapAdtProvider::new(state);
    let object = provider.discover_uri(uri)?;
    for (expected, actual) in [(name, object.identity.name.as_str()), (object_type, object.identity.object_type.as_str()), (package, object.identity.namespace.as_str())] {
        if expected.filter(|value| !value.trim().is_empty()).is_some_and(|value| !value.eq_ignore_ascii_case(actual)) {
            bail!("Selected object identity does not match ADT metadata");
        }
    }
    provider.materialize(&object).with_context(|| format!("Failed to materialize {}", object.identity.name))
}

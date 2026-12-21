use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::development::sap::{common, provider::{crawl_object_manifest, SapAdtProvider}, sap_adt_manifest::SapAdtObjectManifest, state::{SapAdtObjectSummary, SapAdtState}};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SearchRequest {
    pub package_name: String,
    #[serde(default)]
    pub include_subpackages: bool,
    #[serde(default)]
    pub query: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SearchResponse {
    pub ok: bool,
    pub package_name: String,
    pub objects: Vec<SapAdtObjectSummary>,
    pub count: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ObjectRequest {
    pub object_uri: String,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub object_type: Option<String>,
    #[serde(default)]
    pub package_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ObjectResponse {
    pub ok: bool,
    pub manifest: SapAdtObjectManifest,
    pub selected_resource_id: Option<String>,
    pub suggested_directory: String,
}

fn build_state() -> Result<SapAdtState> {
    bail!("Use the authenticated workflow SAP repository browser")
}

pub fn search_package_objects(request: SearchRequest) -> Result<SearchResponse> {
    let mut state = build_state()?;
    let mut provider = SapAdtProvider::new(&mut state);
    let objects = if let Some(query) = request.query.as_deref().filter(|query| !query.trim().is_empty()) {
        provider.search_objects(query)?
    } else {
        provider.list_objects(&request.package_name, request.include_subpackages)?
    };
    let count = objects.len();
    Ok(SearchResponse { ok: true, package_name: request.package_name, objects, count })
}

pub fn fetch_object_manifest(request: ObjectRequest) -> Result<ObjectResponse> {
    if request.object_uri.trim().is_empty() {
        bail!("Development object URI is required");
    }
    let mut state = build_state()?;
    let manifest = crawl_object_manifest(&mut state, &request.object_uri, request.object_name.as_deref(), request.object_type.as_deref(), request.package_name.as_deref())?;
    let selected_resource_id = manifest.primary_resource_id();
    let suggested_directory = common::manifest_directory_name(manifest.object_name.as_deref(), manifest.object_type.as_deref(), manifest.package_name.as_deref());
    Ok(ObjectResponse { ok: true, manifest, selected_resource_id, suggested_directory })
}

use anyhow::{anyhow, bail, Context, Result};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::{Component, Path, PathBuf}, time::{Duration, Instant}};

use crate::development::content_revision;
use crate::engine::capabilities::inference::BrowserConfig;
use crate::browser_runtime as browser;
use super::{sap_adt_manifest::{SapAdtManifestResource, SapAdtObjectManifest}, state::SapAdtState};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct SapConnectionConfig {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub client: Option<String>,
    #[serde(default)]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub authorization: Option<String>,
    #[serde(default)]
    pub cookie_header: Option<String>,
    #[serde(default)]
    pub cdp_url: Option<String>,
    #[serde(default)]
    pub edge_executable: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SapImportObjectResult {
    pub object_uri: String,
    pub object_name: String,
    pub object_type: String,
    pub package_name: Option<String>,
    pub manifest_path: String,
    pub manifest_dir: String,
    pub resource_count: usize,
    pub document_count: usize,
}

pub fn parse_connection(payload: &Value) -> Result<SapConnectionConfig> {
    let mut config: SapConnectionConfig = match payload.get("connection") {
        None | Some(Value::Null) => Default::default(),
        Some(value) => serde_json::from_value(value.clone()).context("Invalid development connection configuration")?,
    };
    if config.base_url.trim().is_empty() {
        config.base_url = std::env::var("ADT_HOST_URL").unwrap_or_default();
    }
    let base = Url::parse(config.base_url.trim()).context("SAP development system URL is required")?;
    config.base_url = base.join("/")?.to_string().trim_end_matches('/').to_owned();
    config.client = config.client.take().map(|value| value.trim().to_owned()).filter(|value| !value.is_empty());
    Ok(config)
}

fn browser_cookie(config: &SapConnectionConfig, browser_settings: &Value) -> Result<String> {
    let base = Url::parse(&config.base_url)?;
    let mut discovery = base.join("/sap/bc/adt/discovery")?;
    let mut launchpad = base.join("/sap/bc/ui5_ui5/ui2/ushell/shells/abap/FioriLaunchpad.html")?;
    launchpad.set_fragment(Some("Shell-home"));
    if let Some(client) = &config.client {
        discovery.query_pairs_mut().append_pair("sap-client", client);
        launchpad.query_pairs_mut().append_pair("sap-client", client);
    }

    let mut browser_config = BrowserConfig {
        profile: "auto".into(),
        cdp_url: match &config.cdp_url { Some(value) => value.clone(), None => crate::environment_file::default_browser_cdp_url()? },
        edge_executable: config.edge_executable.clone().unwrap_or_default(),
        page_url_contains: base.origin().ascii_serialization(),
        target_url: launchpad.to_string(),
        session_id: config.session_id.clone(),
        response_timeout_ms: 5000,
        ..Default::default()
    };

    crate::browser_registry::apply_app_browser_defaults(&mut browser_config, browser_settings);
    super::authentication::validate_browser_services(&browser_config.cdp_url)?;

    tracing::info!(system = %base.origin().ascii_serialization(), client = %config.client.as_deref().unwrap_or(""), cdp_url = %browser_config.cdp_url, "SAP browser authentication started");

    let session_id = browser::launch_and_attach(&mut browser_config)?;
    browser::open_url(&mut browser_config, launchpad.as_str())?;

    tracing::info!(session_id = %session_id, "SAP launchpad opened; waiting for authentication");

    let lookup = vec![discovery.to_string()];
    let started = Instant::now();
    let mut attempt = 0u32;
    let mut last_status = "waiting_for_cookies";

    while started.elapsed() < Duration::from_secs(60) {
        browser::ensure_browser_runtime_active()?;
        attempt += 1;

        let status = match browser::get_session_cookies(&mut browser_config, &lookup) {
            Ok(cookies) if !cookies.trim().is_empty() => {
                let mut candidate = SapAdtState {
                    base_url: config.base_url.clone(),
                    client: config.client.clone().unwrap_or_default(),
                    cookie_header: Some(cookies.clone()),
                    ..Default::default()
                };

                tracing::debug!(session_id = %session_id, attempt, "verifying SAP ADT authentication");

                match super::client::session(&mut candidate)?.verify_authenticated() {
                    Ok(()) => {
                        browser::ensure_browser_runtime_active()?;
                        tracing::info!(session_id = %session_id, attempt, elapsed_ms = started.elapsed().as_millis() as u64, "SAP ADT authentication verified");
                        return Ok(cookies);
                    }
                    Err(error) if error.is::<super::client::AuthenticationPending>() => {
                        "waiting_for_sap_authentication"
                    }
                    Err(error) => {
                        tracing::warn!(session_id = %session_id, attempt, "SAP ADT verification failed; terminating authentication attempt");
                        return Err(error.context("SAP ADT discovery verification failed"));
                    }
                }
            }
            Ok(_) => "waiting_for_cookies",
            Err(error) => {
                tracing::warn!(session_id = %session_id, attempt, "SAP browser session unavailable; terminating authentication attempt");
                return Err(error.context("SAP browser session unavailable"));
            }
        };

        if attempt == 1 || status != last_status {
            tracing::info!(session_id = %session_id, attempt, status, "SAP authentication state changed");
        } else {
            tracing::debug!(session_id = %session_id, attempt, status, "SAP authentication state checked");
        }

        last_status = status;
        std::thread::sleep(Duration::from_secs(1));
    }

    tracing::warn!(session_id = %session_id, attempt, status = last_status, "SAP browser authentication timed out");
    bail!("SAP browser authentication did not establish a verified ADT session ({})", last_status)
}

pub fn build_sap_state(config: &SapConnectionConfig, browser_settings: &Value) -> Result<SapAdtState> {
    let mut state = SapAdtState { base_url: config.base_url.clone(), client: config.client.clone().unwrap_or_default(), ..Default::default() };
    if let Some(cookie) = config.cookie_header.as_ref().filter(|value| !value.trim().is_empty()) {
        state.cookie_header = Some(cookie.clone());
    } else if let Some(authorization) = config.authorization.as_ref().filter(|value| !value.trim().is_empty()) {
        state.authorization = Some(authorization.clone());
    } else if let Some(username) = config.username.as_ref().filter(|value| !value.trim().is_empty()) {
        state.username = Some(username.clone());
        state.password = config.password.clone();
    } else {
        state.cookie_header = Some(browser_cookie(config, browser_settings)?);
    }
    Ok(state)
}

pub fn resolve_repo_path(repo_ref: &str) -> Result<PathBuf> {
    let repo = PathBuf::from(repo_ref).canonicalize()?;
    if !repo.is_dir() {
        bail!("Invalid development workspace");
    }
    Ok(repo)
}

pub fn split_multiline_items(input: &str) -> Vec<String> {
    input.lines().flat_map(|line| line.split(',')).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned).collect()
}

pub fn manifest_directory_name(object_name: Option<&str>, object_type: Option<&str>, package_name: Option<&str>) -> String {
    fn slug(value: &str) -> String {
        let mut output = String::new();
        let mut separator = false;
        for character in value.trim().chars() {
            if character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '.') {
                output.push(character);
                separator = false;
            } else if !separator {
                output.push('_');
                separator = true;
            }
        }
        output.trim_matches('_').to_owned()
    }
    format!("sap_adt/{}/{}/{}", slug(package_name.unwrap_or("package")), slug(object_type.unwrap_or("object")), slug(object_name.unwrap_or("unnamed")))
}

pub fn system_manifest_directory(system_id: uuid::Uuid, object_name: Option<&str>, object_type: Option<&str>, package_name: Option<&str>) -> String {
    let legacy = manifest_directory_name(object_name, object_type, package_name);
    format!("sap_adt/{}/{}", system_id, legacy.strip_prefix("sap_adt/").unwrap_or(&legacy))
}

pub fn manifest_system_id(path: &str) -> Option<uuid::Uuid> {
    let mut parts = path.split('/');
    if parts.next()? != "sap_adt" { return None; }
    uuid::Uuid::parse_str(parts.next()?).ok()
}

pub fn should_persist_sap_adt_resource(resource: &SapAdtManifestResource, _: bool) -> bool {
    resource.readable && !resource.path.is_empty()
}

pub(super) fn safe_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let relative = Path::new(relative);
    if relative.as_os_str().is_empty() || relative.components().any(|component| !matches!(component, Component::Normal(_))) {
        bail!("Invalid normalized workspace path");
    }
    let root = root.canonicalize()?;
    let mut current = root.clone();
    for component in relative.components() {
        current.push(component.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => bail!("Workspace symlinks are not supported"),
            Ok(_) => {
                if !current.canonicalize()?.starts_with(&root) {
                    bail!("Workspace path escapes its root");
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
        }
    }
    Ok(current)
}

pub fn persistent_manifest(manifest: &SapAdtObjectManifest) -> SapAdtObjectManifest {
    let mut persisted = manifest.clone();
    persisted.metadata_uri.clear();
    persisted.object_uri = None;
    persisted.metadata_xml.clear();
    persisted.documents.clear();
    persisted.relationships.clear();
    for resource in &mut persisted.resources {
        resource.uri.clear();
        resource.body.clear();
        resource.headers.clear();
        resource.etag = None;
        resource.lock_handle = None;
    }
    persisted
}

pub fn persist_manifest(path: &Path, manifest: &SapAdtObjectManifest) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(&persistent_manifest(manifest))?;
    fs::write(path, bytes).with_context(|| format!("Failed to persist {}", path.display()))
}

pub fn write_manifest_tree(repo: &Path, directory: &str, manifest: &SapAdtObjectManifest) -> Result<()> {
    let root = safe_path(repo, directory)?;
    let existing_path = root.join("manifest.adt.json");
    if existing_path.exists() {
        let existing: SapAdtObjectManifest = serde_json::from_slice(&fs::read(safe_path(&root, "manifest.adt.json")?)?)?;
        if super::provider::manifest_identity(&existing)? != super::provider::manifest_identity(manifest)? {
            bail!("Normalized object directory contains a different development object");
        }
        if existing.source_environment.is_some() && existing.source_environment != manifest.source_environment {
            bail!("Cannot overwrite a materialized SAP object from a different development environment");
        }
        if !existing.staged_sha256.is_empty() {
            bail!("Cannot reimport an object with pending remote changes");
        }
        for resource in &existing.resources {
            if !manifest.resources.iter().any(|candidate| candidate.id == resource.id && candidate.path == resource.path) {
                bail!("Resource layout changed; explicit workspace reconciliation is required");
            }
            let path = safe_path(&root, &resource.path)?;
            let body = fs::read_to_string(&path)?;
            let baseline = existing.local_sha256.get(&resource.id).or_else(|| existing.baseline_sha256.get(&resource.id)).ok_or_else(|| anyhow!("Existing resource has no baseline; migrate it explicitly"))?;
            if content_revision(&body) != *baseline {
                bail!("Reimport would overwrite local changes in {}", resource.path);
            }
        }
    } else if root.exists() && fs::read_dir(&root)?.next().is_some() {
        bail!("Normalized object directory contains unmanaged files");
    }
    fs::create_dir_all(&root)?;
    for resource in &manifest.resources {
        let path = safe_path(&root, &resource.path)?;
        if path.exists() && !existing_path.exists() {
            bail!("Import would overwrite an unmanaged resource");
        }
    }
    for resource in &manifest.resources {
        fs::write(safe_path(&root, &resource.path)?, &resource.body)?;
    }
    for document in &manifest.documents {
        fs::write(safe_path(&root, &document.path)?, &document.body)?;
    }
    persist_manifest(&safe_path(&root, "manifest.adt.json")?, manifest)
}

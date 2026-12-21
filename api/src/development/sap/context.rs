use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs};

use crate::development::hooks::ToolContext;
use super::{common::{manifest_directory_name, resolve_repo_path, safe_path, write_manifest_tree}, provider::{manifest_identity, SapAdtProvider}, sap_adt_manifest::SapAdtObjectManifest, state::SapAdtObjectSummary, discovery::is_package};

pub fn definitions(config: &Value) -> Vec<Value> {
    let selection = json!({"result_key": "objects", "id_key": "uri", "label_key": "name", "detail_key": "object_type", "tool": "import_objects", "argument": "uris"});
    let mut definitions = vec![

        json!({"name": "list_objects", "description": "List objects in a SAP package and optionally all discovered subpackages", "parameters": {"type": "object", "properties": {"package": {"type": "string"}, "recursive": {"type": "boolean"}}, "required": ["package"], "additionalProperties": false}, "example": {"package": "ZPACKAGE", "recursive": false}, "selection": selection}),
        json!({"name": "search_objects", "description": "Search objects in the connected SAP development repository", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"], "additionalProperties": false}, "example": {"query": "ZCL_"}, "selection": selection}),
        json!({"name": "inspect_object", "description": "Inspect object metadata and source resources without modifying the workspace", "parameters": {"type": "object", "properties": {"uri": {"type": "string"}}, "required": ["uri"], "additionalProperties": false}, "example": {"uri": ""}}),
        json!({"name": "import_objects", "description": "Materialize selected repository objects into the current workflow worktree", "parameters": {"type": "object", "properties": {"uris": {"type": "array", "items": {"type": "string"}, "minItems": 1}}, "required": ["uris"], "additionalProperties": false}, "example": {"uris": []}})
    ];
    if config.pointer("/context/allow_package_import").and_then(Value::as_bool).unwrap_or(true) {
        definitions.push(json!({"name": "import_package", "description": "Materialize supported objects in the selected package and optionally its subpackages", "parameters": {"type": "object", "properties": {"package": {"type": "string"}, "recursive": {"type": "boolean"}}, "required": ["package"], "additionalProperties": false}, "example": {"package": "ZPACKAGE", "recursive": false}}));
    }
    definitions
}

fn required<'a>(arguments: &'a Value, key: &str) -> Result<&'a str> {
    arguments.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).ok_or_else(|| anyhow!("Missing tool argument {}", key))
}

fn validate_arguments(arguments: &Value, allowed: &[&str]) -> Result<()> {
    let fields = arguments.as_object().ok_or_else(|| anyhow!("Tool arguments must be an object"))?;
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) { bail!("Unexpected tool argument"); }
    Ok(())
}

fn package_objects(context: &ToolContext, provider: &mut SapAdtProvider<'_>, _config: &Value, package: &str, recursive: bool) -> Result<Vec<SapAdtObjectSummary>> {
    context.ensure_active()?;
    let objects = provider.list_objects(package, recursive)?;
    context.ensure_active()?;
    Ok(objects.into_iter().filter(|object| !is_package(&object.object_type)).collect())
}

fn import_objects(context: &ToolContext, provider: &mut SapAdtProvider<'_>, config: &Value, objects: Vec<(String, Option<SapAdtObjectSummary>)>) -> Result<Value> {
    let max = config.pointer("/context/max_import_objects").and_then(Value::as_u64).unwrap_or(100).clamp(1, 500) as usize;
    if objects.is_empty() || objects.len() > max { bail!("Import selection must contain between 1 and {} objects", max); }
    let repo = resolve_repo_path(&context.workspace.to_string_lossy())?;
    let system_id = config.get("system_id").and_then(Value::as_str).ok_or_else(|| anyhow!("Select a target SAP system"))?;
    let system_id = uuid::Uuid::parse_str(system_id).map_err(|_| anyhow!("Invalid SAP target system"))?;
    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    let mut manifests = Vec::new();
    for (uri, candidate) in objects {
        context.ensure_active()?;
        let object = provider.discover_uri(&uri)?;
        if let Some(candidate) = candidate {
            if !candidate.name.eq_ignore_ascii_case(&object.identity.name) || !candidate.object_type.eq_ignore_ascii_case(&object.identity.object_type) || candidate.package_name.as_deref().is_some_and(|package| !package.eq_ignore_ascii_case(&object.identity.namespace)) { bail!("Discovered SAP identity does not match the selected catalog entry"); }
        }
        if object.resources.is_empty() {
            skipped.push(json!({"uri": uri, "reason": "No supported source resources"}));
            continue;
        }
        let environment = provider.environment();
        let legacy = manifest_directory_name(Some(&object.identity.name), Some(&object.identity.object_type), Some(&object.identity.namespace));
        let namespaced = super::common::system_manifest_directory(system_id, Some(&object.identity.name), Some(&object.identity.object_type), Some(&object.identity.namespace));
        let namespaced_manifest = safe_path(&repo, &format!("{}/manifest.adt.json", namespaced))?;
        let legacy_manifest = safe_path(&repo, &format!("{}/manifest.adt.json", legacy))?;
        let directory = if namespaced_manifest.is_file() {
            namespaced
        } else if legacy_manifest.is_file() {
            let existing: SapAdtObjectManifest = serde_json::from_slice(&fs::read(&legacy_manifest)?)?;
            if existing.source_environment.as_deref().is_none_or(|source| source == environment.as_str()) {
                legacy
            } else {
                namespaced
            }
        } else {
            namespaced
        };
        let path = format!("{}/manifest.adt.json", directory);
        let existing = safe_path(&repo, &path)?;
        let already_materialized = existing.is_file();
        let resource_count = if already_materialized {
            let mut manifest: SapAdtObjectManifest = serde_json::from_slice(&fs::read(&existing)?)?;
            if manifest.schema_version != 2 || manifest_identity(&manifest)? != object.identity { bail!("Existing workspace object requires explicit reconciliation: {}", directory); }
            if manifest.source_environment.as_deref().is_some_and(|source| source != environment.as_str()) {
                bail!("SAP object belongs to a different development system: {}", directory);
            }
            for resource in &manifest.resources {
                if !safe_path(&repo, &format!("{}/{}", directory, resource.path))?.is_file() {
                    bail!("Existing normalized resource is missing: {}", resource.path);
                }
            }
            let mut remote = provider.materialize(&object)?;
            let same_layout = manifest.resources.len() == remote.resources.len() && manifest.resources.iter().all(|resource| remote.resources.iter().any(|candidate| candidate.id == resource.id && candidate.path == resource.path));
            let same_baseline = manifest.baseline_sha256 == remote.baseline_sha256 && !manifest.baseline_sha256.is_empty();
            if manifest.source_environment.is_none() {
                if !manifest.staged_sha256.is_empty() || !same_layout || !same_baseline {
                    bail!("Legacy SAP object requires explicit reconciliation against the selected system: {}", directory);
                }
                manifest.source_environment = Some(environment.clone());
                super::common::persist_manifest(&existing, &manifest)?;
            }
            if !same_layout {
                bail!("Remote SAP resource layout changed. Reconcile {} before acquiring context.", directory);
            }
            if !same_baseline {
                if !manifest.staged_sha256.is_empty() {
                    bail!("Remote SAP baseline changed while inactive changes are pending: {}", directory);
                }
                for resource in &manifest.resources {
                    let path = safe_path(&repo, &format!("{}/{}", directory, resource.path))?;
                    let local = fs::read_to_string(path)?;
                    let baseline = manifest.baseline_sha256.get(&resource.id).ok_or_else(|| anyhow!("Missing SAP resource baseline"))?;
                    if manifest.local_sha256.get(&resource.id).is_some_and(|revision| revision != baseline) || crate::development::content_revision(&local) != *baseline {
                        bail!("Remote SAP source changed and local modifications must be reconciled: {}", directory);
                    }
                }
                remote.documents.clear();
                remote.metadata_xml.clear();
                write_manifest_tree(&repo, &directory, &remote)?;
                remote.resources.len()
            } else {
                manifest.resources.len()
            }
        } else {
            let mut manifest = provider.materialize(&object)?;
            manifest.documents.clear();
            manifest.metadata_xml.clear();
            write_manifest_tree(&repo, &directory, &manifest)?;
            manifest.resources.len()
        };
        manifests.push(path.clone());
        imported.push(json!({"object_uri": uri, "object_name": object.identity.name, "object_type": object.identity.object_type, "package_name": object.identity.namespace, "manifest_path": path, "manifest_dir": directory, "resource_count": resource_count, "already_materialized": already_materialized}));
    }
    Ok(json!({"ok": !imported.is_empty(), "summary": format!("{} development objects available in the workspace", imported.len()), "count": imported.len(), "imported_objects": imported, "manifest_paths": manifests, "skipped_objects": skipped}))
}

pub fn execute(context: &ToolContext, config: &Value, tool: &str, arguments: Value, mut state: super::state::SapAdtState) -> Result<Value> {
    context.ensure_active()?;

    let mut provider = SapAdtProvider::new(&mut state);
    match tool {
        "list_objects" => {
            validate_arguments(&arguments, &["package", "recursive"])?;
            let package = required(&arguments, "package")?;
            let recursive = arguments.get("recursive").and_then(Value::as_bool).unwrap_or(false);
            let objects = package_objects(context, &mut provider, config, package, recursive)?;
            Ok(json!({"ok": true, "package": package, "package_name": package, "count": objects.len(), "objects": objects}))
        }
        "search_objects" => {
            validate_arguments(&arguments, &["query"])?;
            let query = required(&arguments, "query")?.to_ascii_uppercase();
            let objects = provider.search_objects(&query)?.into_iter().filter(|object| !is_package(&object.object_type)).collect::<Vec<_>>();
            Ok(json!({"ok": true, "count": objects.len(), "objects": objects}))
        }
        "inspect_object" => {
            validate_arguments(&arguments, &["uri"])?;
            let uri = required(&arguments, "uri")?;
            let object = provider.discover_uri(uri)?;
            let manifest = provider.materialize(&object)?;
            let mut remaining = 64000usize;
            let resources = manifest.resources.iter().map(|resource| {
                let source = resource.body.chars().take(remaining).collect::<String>();
                remaining = remaining.saturating_sub(source.chars().count());
                json!({"id": resource.id, "path": resource.path, "editable": resource.editable, "source": source, "truncated": source.len() < resource.body.len()})
            }).collect::<Vec<_>>();
            Ok(json!({"ok": true, "identity": object.identity, "relationships": object.binding.relationships, "resources": resources}))
        }
        "import_objects" => {
            validate_arguments(&arguments, &["uris"])?;
            let uris = arguments.get("uris").and_then(Value::as_array).ok_or_else(|| anyhow!("Object URI selection is required"))?;
            let mut selected = BTreeSet::new();
            for uri in uris {
                let uri = uri.as_str().map(str::trim).filter(|uri| !uri.is_empty()).ok_or_else(|| anyhow!("Invalid object URI"))?;
                selected.insert(uri.to_owned());
            }
            import_objects(context, &mut provider, config, selected.into_iter().map(|uri| (uri, None)).collect())
        }
        "import_package" => {
            validate_arguments(&arguments, &["package", "recursive"])?;
            if !config.pointer("/context/allow_package_import").and_then(Value::as_bool).unwrap_or(true) { bail!("Package import is disabled"); }
            let package = required(&arguments, "package")?;
            let recursive = arguments.get("recursive").and_then(Value::as_bool).unwrap_or(false);
            let objects = package_objects(context, &mut provider, config, package, recursive)?;
            import_objects(context, &mut provider, config, objects.into_iter().map(|object| (object.uri.clone(), Some(object))).collect())
        }
        _ => bail!("Unknown SAP context tool"),
    }
}

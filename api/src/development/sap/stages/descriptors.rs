use serde_json::json;
use crate::{models::{AutomationMode, WorkflowStageDescriptor, WorkflowStageField, WorkflowStageFieldGroup}, routes::workflow_builder::{base_stage_template, bool_field, capability_node_with_config, default_routes, text_field}};

fn descriptor(stage_type: &str, label: &str, description: &str, capability: &str, mode: &str, fields: Vec<WorkflowStageField>, next: &str) -> WorkflowStageDescriptor {
    let mut template = base_stage_template(stage_type, label, AutomationMode::Automatic);
    template.execution_logic = json!({"kind": format!("{}_stage_policy", stage_type)});
    template.execution_plan = vec![capability_node_with_config(capability, json!({"mode": mode}))];
    WorkflowStageDescriptor {
        step_type: stage_type.into(),
        label: label.into(),
        category: "sap".into(),
        description: description.into(),
        definition_template: template,
        editable_fields: vec![WorkflowStageFieldGroup { key: stage_type.into(), label: label.into(), fields }],
        available_governance_policies: vec![],
        routes: default_routes(next, stage_type, stage_type),
    }
}

pub fn import_descriptor() -> WorkflowStageDescriptor {
    descriptor("sap_import", "SAP Import", "Compatibility stage for explicit SAP context acquisition. Connection and scope are configured on the workflow integration.", "sap/import", "import", vec![
        text_field("package_name", "Package", "config.sap_import.package_name", ""),
        bool_field("include_subpackages", "Include permitted subpackages", "config.sap_import.include_subpackages", false),
        text_field("object_uris_text", "Object URIs", "config.sap_import.object_uris_text", ""),
    ], "code")
}

pub fn syntax_descriptor() -> WorkflowStageDescriptor {
    descriptor("sap_syntax", "SAP Syntax", "Compatibility stage for explicit SAP validation. Standard Compile stages automatically invoke the same integration.", "sap/export", "syntax", vec![
        text_field("manifest_paths_text", "Manifest paths", "config.sap_syntax.manifest_paths_text", ""),
        text_field("corr_nr", "Transport override", "config.sap_syntax.corr_nr", ""),
    ], "review")
}

pub fn export_descriptor() -> WorkflowStageDescriptor {
    descriptor("sap_export", "SAP Export", "Deliver changed SAP objects using the workflow transport assignment and current ADT metadata.", "sap/export", "export", vec![
        text_field("manifest_paths_text", "Manifest paths", "config.sap_export.manifest_paths_text", ""),
        bool_field("auto_activate", "Activate objects", "config.sap_export.auto_activate", true),
        text_field("corr_nr", "Transport override", "config.sap_export.corr_nr", ""),
    ], "")
}

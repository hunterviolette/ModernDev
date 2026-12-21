use anyhow::{anyhow, Result};
use serde_json::{json, Value};

use super::prompting::{resolve_default_user_input, ExecutionLogicPromptConfig};

use crate::{
    engine::{
        capabilities::{capability_enabled, changeset::schema as changeset_schema, context_export, planner},
        prompt_inputs::{PromptBlock, PromptBlockRole},
        stages::{compose_prompt_from_state, stage_supports_capability},
    },
    models::{StageExecutionNode, StageExecutionNodeKind, WorkflowStepDefinition},
};

pub const DEFAULT_INFERENCE_TIMEOUT_SECONDS: u64 = 600;
pub const MAX_INFERENCE_TIMEOUT_SECONDS: u64 = 86_400;
pub const DEFAULT_PROMPT_PATH: &str = "execution_logic.automation.empty_user_input_default";
pub const INFERENCE_TIMEOUT_PATH: &str = "execution_logic.automation.inference_timeout_seconds";
pub const INFERENCE_SETTING_KEYS: [&str; 2] = ["empty_user_input_default", "inference_timeout_seconds"];

pub(crate) fn register_stage_fields(
    descriptor: &mut crate::models::WorkflowStageDescriptor,
    inherited_default: Option<&str>,
) {
    use crate::models::{WorkflowStageField, WorkflowStageFieldGroup, WorkflowStageFieldUi};

    for group in &mut descriptor.editable_fields {
        group.fields.retain(|field| {
            field.bind_to != DEFAULT_PROMPT_PATH && field.bind_to != INFERENCE_TIMEOUT_PATH
        });
    }
    descriptor.editable_fields.retain(|group| !group.fields.is_empty());

    let inherited = inherited_default.unwrap_or_default();
    if let Some(config) = descriptor.definition_template.config.as_object_mut() {
        config.insert("inference_default_user_input".to_string(), json!(inherited));
    }

    descriptor.editable_fields.push(WorkflowStageFieldGroup {
        key: "inference_settings".to_string(),
        label: "Inference settings".to_string(),
        fields: vec![
            WorkflowStageField {
                key: "automation.empty_user_input_default".to_string(),
                label: "Default prompt".to_string(),
                field_type: "multiline_text".to_string(),
                bind_to: DEFAULT_PROMPT_PATH.to_string(),
                default: json!(""),
                description: "Used when no explicit user input is provided. Leave blank to inherit the stage default.".to_string(),
                required: false,
                options: vec![],
                visible_when: vec![],
                ui: WorkflowStageFieldUi {
                    control: "textarea".to_string(),
                    placeholder: inherited.to_string(),
                    min_rows: 3,
                    ..Default::default()
                },
            },
            WorkflowStageField {
                key: "automation.inference_timeout_seconds".to_string(),
                label: "Inference timeout (seconds)".to_string(),
                field_type: "integer".to_string(),
                bind_to: INFERENCE_TIMEOUT_PATH.to_string(),
                default: json!(DEFAULT_INFERENCE_TIMEOUT_SECONDS),
                description: "Maximum inference response wait per attempt, between 1 and 86400 seconds.".to_string(),
                required: true,
                options: vec![],
                visible_when: vec![],
                ui: WorkflowStageFieldUi {
                    control: "number".to_string(),
                    ..Default::default()
                },
            },
        ],
    });
}

pub fn validate_inference_settings(settings: &Value) -> Result<()> {
    if let Some(prompt) = settings.get("empty_user_input_default") {
        if !prompt.is_string() {
            return Err(anyhow!("Default prompt must be a string"));
        }
    }

    if let Some(timeout) = settings.get("inference_timeout_seconds") {
        if !timeout.as_u64().is_some_and(|value| {
            (1..=MAX_INFERENCE_TIMEOUT_SECONDS).contains(&value)
        }) {
            return Err(anyhow!(
                "Inference timeout must be a whole number between 1 and {} seconds",
                MAX_INFERENCE_TIMEOUT_SECONDS
            ));
        }
    }

    Ok(())
}

pub fn inference_timeout_seconds(
    step: &WorkflowStepDefinition,
    local_state: &Value,
) -> Result<u64> {
    let configured = local_state
        .pointer("/execution_logic/automation/inference_timeout_seconds")
        .or_else(|| step.execution_logic.pointer("/automation/inference_timeout_seconds"));

    match configured {
        None => Ok(DEFAULT_INFERENCE_TIMEOUT_SECONDS),
        Some(value) => {
            validate_inference_settings(&json!({"inference_timeout_seconds": value}))?;
            Ok(value.as_u64().expect("validated inference timeout"))
        }
    }
}

pub(crate) fn persist_stage_settings(
    step: &WorkflowStepDefinition,
    engine_root: &mut serde_json::Map<String, Value>,
    stage_payload: &mut serde_json::Map<String, Value>,
) -> Result<()> {
    let Some(automation) = stage_payload
        .get_mut("execution_logic")
        .and_then(|logic| logic.get_mut("automation"))
        .and_then(Value::as_object_mut)
    else {
        return Ok(());
    };

    let mut settings = serde_json::Map::new();
    for key in INFERENCE_SETTING_KEYS {
        if let Some(value) = automation.remove(key) {
            settings.insert(key.to_string(), value);
        }
    }

    if settings.is_empty() {
        return Ok(());
    }

    if !stage_supports_capability(step, "inference") {
        return Err(anyhow!("Stage '{}' does not support inference", step.id));
    }

    let settings = Value::Object(settings);
    validate_inference_settings(&settings)?;

    let all_settings = engine_root
        .entry("stage_inference_settings".to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| anyhow!("stage_inference_settings must be an object"))?;
    let stage_settings = all_settings
        .entry(step.id.clone())
        .or_insert_with(|| json!({}));

    crate::engine::merge_json_values(stage_settings, &settings);
    Ok(())
}

pub(crate) fn apply_run_inference_settings(
    step: &WorkflowStepDefinition,
    local_state: &mut Value,
    engine_root: &Value,
) {
    if !stage_supports_capability(step, "inference") {
        return;
    }

    let mut execution_logic = ensure_object(step.execution_logic.clone());
    if let Some(local_logic) = local_state.get("execution_logic").filter(|value| value.is_object()) {
        crate::engine::merge_json_values(&mut execution_logic, local_logic);
    }

    if let Some(settings) = engine_root
        .get("stage_inference_settings")
        .and_then(|settings| settings.get(step.id.as_str()))
        .filter(|value| value.is_object())
    {
        crate::engine::merge_json_values(&mut execution_logic, &json!({"automation": settings}));
    }

    if !local_state.is_object() {
        *local_state = json!({});
    }
    local_state["execution_logic"] = execution_logic;
}

#[derive(Clone, Debug, Default)]
pub struct InferenceStageHooks {
    pub empty_user_input_default: Option<String>,
    pub required_instruction: Option<String>,
}

pub struct InferenceStageSettings {
    pub include_changeset_schema: bool,
}

pub fn prepare_inference_stage_state(
    repo_ref: &str,
    global_state: &Value,
    step: &WorkflowStepDefinition,
    local_state: Value,
    settings: InferenceStageSettings,
) -> Result<Value> {
    prepare_inference_stage_state_with_hooks(
        repo_ref,
        global_state,
        step,
        local_state,
        settings,
        InferenceStageHooks::default(),
    )
}

pub fn prepare_inference_stage_state_with_hooks(
    repo_ref: &str,
    global_state: &Value,
    step: &WorkflowStepDefinition,
    local_state: Value,
    settings: InferenceStageSettings,
    hooks: InferenceStageHooks,
) -> Result<Value> {
    let mut state = ensure_object(local_state);

    let inference_state = global_state
        .get("capabilities")
        .and_then(|v| v.get("inference"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let mut fragments = ensure_object(
        inference_state
            .get("prompt_fragments")
            .cloned()
            .unwrap_or_else(|| json!({})),
    );
    let review_failure_fragment = fragments
        .get("review_failure")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned);
    if let Some(fragment) = review_failure_fragment.as_deref() {
        if let Some(obj) = fragments.as_object_mut() {
            obj.insert("review_failure".to_string(), Value::String(fragment.to_string()));
        }
    }

    let include_repo_context = inference_input_enabled(
        global_state,
        step,
        "repo_context",
        step.prompt.include_repo_context,
    );

    let include_changeset_schema = inference_input_enabled(
        global_state,
        step,
        "changeset_schema",
        settings.include_changeset_schema,
    );

    let include_planning_fragment = inference_input_enabled(
        global_state,
        step,
        "planner_fragment",
        false,
    ) && planner::planner_fragment_enabled(global_state, step);

    let explicit_user_input = state
        .get("prompt")
        .and_then(|v| v.get("user_input"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned);

    let execution_logic = state
        .get("execution_logic")
        .cloned()
        .unwrap_or_else(|| step.execution_logic.clone());
    let configuration = serde_json::from_value::<ExecutionLogicPromptConfig>(execution_logic)?;
    let resolved_default = resolve_default_user_input(
        &configuration,
        hooks.empty_user_input_default.as_deref(),
    );

    let user_input = explicit_user_input.or_else(|| resolved_default.value.clone());
    let user_input = match (hooks.required_instruction, user_input) {
        (Some(required), Some(input)) if !required.trim().is_empty() => {
            Some(format!("{}\n\nAdditional instruction:\n{}", required.trim(), input))
        }
        (Some(required), None) if !required.trim().is_empty() => Some(required),
        (_, input) => input,
    };

    if let Some(user_input_fragment) = user_input.clone() {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .insert("user_input".to_string(), Value::String(user_input_fragment));
    } else {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .remove("user_input");
    }

    let planning_fragment = if include_planning_fragment {
        planner::build_planning_fragment(global_state)
    } else {
        String::new()
    };

    if include_planning_fragment && !planning_fragment.trim().is_empty() {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .insert("planning_fragment".to_string(), Value::String(planning_fragment));
    } else {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .remove("planning_fragment");
    }

    let repo_context = if include_repo_context {
        let repo_context = context_export::normalize_context_export_payload(
            resolve_context_export_state(global_state),
            global_state.get("resources").and_then(|v| v.get("repo")).cloned(),
            repo_ref,
        );
        let repo_context_fragment = build_repo_context_prompt_fragment(&repo_context);

        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .insert("repo_context".to_string(), Value::String(repo_context_fragment));

        Some(repo_context)
    } else {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .remove("repo_context");
        None
    };

    let changeset_schema_fragment = if include_changeset_schema {
        global_state
            .get("capabilities")
            .and_then(|v| v.get("changeset_schema"))
            .and_then(|v| v.get("schema"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| changeset_schema::CHANGESET_SCHEMA_EXAMPLE.to_string())
    } else {
        String::new()
    };

    if include_changeset_schema {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .insert(
                "changeset_schema".to_string(),
                Value::String(changeset_schema_fragment),
            );
    } else {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .remove("changeset_schema");
    }

    let include_planner_schema = inference_input_enabled(
        global_state,
        step,
        "planner_schema",
        false,
    ) && planner::planner_schema_enabled(global_state, step);

    let planner_schema_fragment = if include_planner_schema {
        planner::schema::PLANNER_SCHEMA_PROMPT_FRAGMENT.to_string()
    } else {
        String::new()
    };

    if include_planner_schema {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .insert(
                "planner_schema".to_string(),
                Value::String(planner_schema_fragment),
            );
    } else {
        fragments
            .as_object_mut()
            .expect("prompt fragments must be object")
            .remove("planner_schema");
    }

    let mut effective_enabled = json!({});
    let enabled_obj = effective_enabled
        .as_object_mut()
        .expect("prompt fragment enabled must be object");
    enabled_obj.insert("repo_context".to_string(), Value::Bool(include_repo_context));
    enabled_obj.insert(
        "user_input".to_string(),
        Value::Bool(user_input.is_some()),
    );
    enabled_obj.insert("planning_fragment".to_string(), Value::Bool(include_planning_fragment && fragments.get("planning_fragment").and_then(Value::as_str).map(|value| !value.trim().is_empty()).unwrap_or(false)));
    enabled_obj.insert("changeset_schema".to_string(), Value::Bool(include_changeset_schema));
    enabled_obj.insert("review_failure".to_string(), Value::Bool(review_failure_fragment.is_some()));
    enabled_obj.insert("planner_schema".to_string(), Value::Bool(include_planner_schema));

    let prompt = compose_prompt_from_state(&effective_enabled, &fragments);
    let model_input_blocks = build_model_input_blocks(&effective_enabled, &fragments);
    let model_input_blocks_value = serde_json::to_value(&model_input_blocks)?;

    let obj = state.as_object_mut().expect("stage state must be object");
    obj.insert("composed_prompt".to_string(), Value::String(prompt));
    obj.insert(
        "inference_prompting".to_string(),
        serde_json::to_value(&resolved_default)?,
    );
    obj.insert("prompt_fragment_enabled".to_string(), effective_enabled);
    obj.insert("model_input_blocks".to_string(), model_input_blocks_value.clone());
    obj.insert("prompt_blocks".to_string(), model_input_blocks_value);
    if let Some(repo_context) = repo_context {
        obj.insert("repo_context".to_string(), repo_context);
    } else {
        obj.remove("repo_context");
    }

    Ok(state)
}

pub fn auto_apply_enabled(step: &WorkflowStepDefinition, state: &Value) -> bool {
    state
        .get("execution_logic")
        .and_then(|v| v.get("automation"))
        .and_then(|v| v.get("auto_apply_changeset"))
        .and_then(Value::as_bool)
        .or_else(|| {
            state
                .get("execution")
                .and_then(|v| v.get("changeset_apply"))
                .and_then(|v| v.get("auto_apply"))
                .and_then(Value::as_bool)
        })
        .or_else(|| {
            step.execution_logic
                .get("automation")
                .and_then(|v| v.get("auto_apply_changeset"))
                .and_then(Value::as_bool)
        })
        .or_else(|| {
            step.execution
                .changeset_apply
                .get("auto_apply")
                .and_then(Value::as_bool)
        })
        .unwrap_or(false)
}



fn build_model_input_blocks(enabled: &Value, fragments: &Value) -> Vec<PromptBlock> {
    let enabled_obj = enabled.as_object().cloned().unwrap_or_default();
    let fragments_obj = fragments.as_object().cloned().unwrap_or_default();
    let order = ["user_input", "review_failure", "planning_fragment", "repo_context", "changeset_schema", "planner_schema"];

    let mut blocks = Vec::new();
    for key in order {
        let is_enabled = enabled_obj.get(key).and_then(Value::as_bool).unwrap_or(false);
        if !is_enabled {
            continue;
        }
        let content = fragments_obj.get(key).and_then(Value::as_str).unwrap_or("").trim();
        if content.is_empty() {
            continue;
        }
        blocks.push(prompt_block(
            blocks.len(),
            key,
            prompt_fragment_label(key),
            prompt_fragment_role(key),
            prompt_fragment_source(key),
            content,
        ));
    }

    blocks
}

fn prompt_block(
    index: usize,
    key: &str,
    label: String,
    role: PromptBlockRole,
    source: &str,
    content: &str,
) -> PromptBlock {
    PromptBlock {
        index,
        id: key.to_string(),
        key: key.to_string(),
        capability_key: key.to_string(),
        title: label.clone(),
        label,
        default_collapsed: role != PromptBlockRole::User,
        role,
        source: source.to_string(),
        enabled: true,
        content_format: "markdown".to_string(),
        char_count: content.chars().count(),
        content: content.to_string(),
    }
}

fn prompt_fragment_role(key: &str) -> PromptBlockRole {
    if key == "user_input" {
        PromptBlockRole::User
    } else {
        PromptBlockRole::Capability
    }
}

fn prompt_fragment_source(key: &str) -> &'static str {
    match key.split('_').next().unwrap_or("") {
        "user" => "workflow_step",
        "planning" | "planner" => "planner",
        "repo" => "repo_context",
        "changeset" => "changeset_schema",
        "review" => "review_validation",
        _ => "inference",
    }
}

fn prompt_fragment_label(key: &str) -> String {
    key.split('_')
        .filter(|part| !part.trim().is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn resolve_context_export_state(global_state: &Value) -> Value {
    let baseline = global_state
        .get("capabilities")
        .and_then(|v| v.get("context_export"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    baseline
        .get("single_use_override")
        .cloned()
        .filter(Value::is_object)
        .unwrap_or(baseline)
}

pub fn build_repo_context_prompt_fragment(repo_context: &Value) -> String {
    let inline = repo_context
        .get("inline_repo_context_in_prompt")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    if inline {
        "Repo context is included inline under ### REPO CONTEXT in this prompt. Use it as repository context.".to_string()
    } else {
        "Repo context is attached as a file generated by the backend context export. Use the uploaded attachment as repository context.".to_string()
    }
}

fn inference_input_enabled(
    global_state: &Value,
    step: &WorkflowStepDefinition,
    key: &str,
    _default_enabled: bool,
) -> bool {
    stage_supports_capability(step, key)
        && (capability_enabled(global_state, key, false)
            || (key == "repo_context" && crate::development::hooks::context_enabled(global_state)))
}

pub fn build_inference_execution_plan(
    repo_ref: &str,
    global_state: &Value,
    step: &WorkflowStepDefinition,
    local_state: &Value,
    settings: InferenceStageSettings,
) -> Result<Vec<StageExecutionNode>> {
    let include_repo_context = inference_input_enabled(
        global_state,
        step,
        "repo_context",
        step.prompt.include_repo_context,
    );

    let include_changeset_schema = inference_input_enabled(
        global_state,
        step,
        "changeset_schema",
        settings.include_changeset_schema,
    );

    let auto_apply_changeset = auto_apply_enabled(step, local_state);

    let repo_context = if include_repo_context {
        Some(context_export::normalize_context_export_payload(
            resolve_context_export_state(global_state),
            global_state.get("resources").and_then(|v| v.get("repo")).cloned(),
            repo_ref,
        ))
    } else {
        None
    };

    build_execution_plan(
        include_repo_context,
        include_changeset_schema,
        auto_apply_changeset,
        repo_context,
    )
}

fn build_execution_plan(
    include_repo_context: bool,
    include_changeset_schema: bool,
    auto_apply_changeset: bool,
    repo_context: Option<Value>,
) -> Result<Vec<StageExecutionNode>> {
    let mut nodes = Vec::new();

    if include_repo_context {
        nodes.push(StageExecutionNode {
            kind: StageExecutionNodeKind::Capability,
            key: "context_export".to_string(),
            enabled: true,
            config: repo_context.unwrap_or_else(|| json!({})),
            input_mapping: json!({}),
            output_mapping: json!({}),
            run_after: vec![],
            condition: Value::Null,
        });
    }

    let mut inference_after = Vec::new();
    if include_repo_context {
        inference_after.push("context_export".to_string());
    }

    nodes.push(StageExecutionNode {
        kind: StageExecutionNodeKind::Capability,
        key: "inference".to_string(),
        enabled: true,
        config: json!({}),
        input_mapping: json!({}),
        output_mapping: json!({}),
        run_after: inference_after,
        condition: Value::Null,
    });

    if auto_apply_changeset {
        nodes.push(StageExecutionNode {
            kind: StageExecutionNodeKind::Capability,
            key: "changeset".to_string(),
            enabled: true,
            config: json!({}),
            input_mapping: json!({
                "changeset": {
                    "from": "inference.payload"
                }
            }),
            output_mapping: json!({}),
            run_after: vec!["inference".to_string()],
            condition: Value::Null,
        });
    }

    Ok(nodes)
}

fn ensure_object(value: Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(map),
        _ => json!({}),
    }
}

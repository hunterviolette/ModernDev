use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};

use super::{data_url, encode_attachment, model_input_text, ApiProviderAdapter, ApiProviderExecution};
use super::super::{accounting::ReportedUsage, prompting::{ModelAttachmentKind, ModelInput}, ApiConfig};

pub struct TrueFoundryProvider;

pub static TRUEFOUNDRY_PROVIDER: TrueFoundryProvider = TrueFoundryProvider;

struct TrueFoundryClient {
    http: Client,
    base_url: String,
    api_key: String,
}

impl TrueFoundryClient {
    fn new(config: &ApiConfig) -> Result<Self> {
        let base_url = if !config.endpoint.trim().is_empty() {
            config.endpoint.trim().to_string()
        } else {
            std::env::var("TRUEFOUNDRY_BASE_URL")
                .ok().filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "https://gateway.truefoundry.ai".to_string())
        };
        let api_key = std::env::var("TRUEFOUNDRY_API_KEY")
            .ok().filter(|value| !value.trim().is_empty())
            .ok_or_else(|| anyhow!("TRUEFOUNDRY_API_KEY is not set"))?;
        Ok(Self {
            http: Client::new(),
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key,
        })
    }

    async fn get_models(&self) -> Result<Vec<String>> {
        let response = self.http.get(format!("{}/models", self.base_url))
            .bearer_auth(&self.api_key).send().await
            .context("TrueFoundry model discovery request failed")?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            bail!("TrueFoundry model discovery returned {}: {}", status, body);
        }
        let value: Value = response.json().await.context("invalid TrueFoundry models response")?;
        Ok(value.get("data").and_then(Value::as_array).into_iter().flatten()
            .filter_map(|model| model.get("id").and_then(Value::as_str))
            .map(str::to_string).collect())
    }

    async fn complete(&self, config: &ApiConfig, messages: &[Value]) -> Result<Value> {
        let mut payload = json!({
            "model": config.model,
            "messages": messages,
            "stream": false
        });
        if let (Some(options), Some(object)) = (config.provider_options.as_object(), payload.as_object_mut()) {
            for (key, value) in options {
                if !matches!(key.as_str(), "api" | "model" | "messages" | "stream" | "store" | "previous_response_id" | "input") {
                    object.insert(key.clone(), value.clone());
                }
            }
        }
        let response = self.http.post(format!("{}/chat/completions", self.base_url))
            .bearer_auth(&self.api_key).json(&payload).send().await
            .context("TrueFoundry chat completion request failed")?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            bail!("TrueFoundry chat completion returned {}: {}", status, body);
        }
        response.json().await.context("invalid TrueFoundry chat completion response")
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TrueFoundryApi {
    ChatCompletions,
    Responses,
}

impl TrueFoundryApi {
    fn as_str(self) -> &'static str {
        match self {
            Self::ChatCompletions => "chat_completions",
            Self::Responses => "responses",
        }
    }
}

fn selected_api(config: &ApiConfig) -> Result<TrueFoundryApi> {
    match config.provider_options.get("api").and_then(Value::as_str).unwrap_or("chat_completions") {
        "chat_completions" => Ok(TrueFoundryApi::ChatCompletions),
        "responses" => Ok(TrueFoundryApi::Responses),
        other => bail!("unsupported TrueFoundry API '{}'", other),
    }
}

fn validate_session_api(state: &Value, api: TrueFoundryApi) -> Result<()> {
    let previous = state.get("api").and_then(Value::as_str)
        .unwrap_or("chat_completions");
    if previous != api.as_str() {
        bail!("TrueFoundry session uses '{}' but configuration selects '{}'", previous, api.as_str());
    }
    Ok(())
}

fn response_input(input: &ModelInput) -> Result<Value> {
    let mut content = Vec::new();
    let text = model_input_text(input);
    if !text.trim().is_empty() {
        content.push(json!({ "type": "input_text", "text": text }));
    }
    for attachment in &input.attachments {
        let encoded = encode_attachment(attachment)?;
        match encoded.kind {
            ModelAttachmentKind::Image => content.push(json!({
                "type": "input_image",
                "image_url": data_url(&encoded)
            })),
            ModelAttachmentKind::Text => {
                let text = String::from_utf8(encoded.bytes)
                    .with_context(|| format!("text attachment '{}' is not UTF-8", encoded.filename))?;
                content.push(json!({
                    "type": "input_text",
                    "text": format!("<attachment filename=\"{}\">\n{}\n</attachment>", encoded.filename, text)
                }));
            }
            ModelAttachmentKind::Document | ModelAttachmentKind::Binary => {
                bail!("TrueFoundry Responses does not support attachment '{}' of this type", encoded.filename);
            }
        }
    }
    if content.is_empty() {
        content.push(json!({ "type": "input_text", "text": "" }));
    }
    Ok(json!([{ "role": "user", "content": content }]))
}

async fn execute_response_turn(
    config: &ApiConfig,
    previous_response_id: Option<&str>,
    input: &ModelInput,
) -> Result<ApiProviderExecution> {
    let client = TrueFoundryClient::new(config)?;
    let mut payload = json!({
        "model": config.model,
        "input": response_input(input)?,
        "store": true,
        "stream": false
    });
    if let Some(previous_response_id) = previous_response_id {
        payload["previous_response_id"] = json!(previous_response_id);
    }
    if let (Some(options), Some(object)) = (config.provider_options.as_object(), payload.as_object_mut()) {
        for (key, value) in options {
            if !matches!(key.as_str(), "api" | "model" | "input" | "previous_response_id" | "store" | "stream" | "conversation" | "messages") {
                object.insert(key.clone(), value.clone());
            }
        }
    }
    let response = client.http
        .post(format!("{}/responses", client.base_url))
        .bearer_auth(&client.api_key)
        .json(&payload)
        .send()
        .await
        .context("TrueFoundry Responses request failed")?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        bail!("TrueFoundry Responses returned {}: {}", status, body);
    }
    let response: Value = response.json().await.context("invalid TrueFoundry Responses payload")?;
    let response_id = response.get("id").and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| anyhow!("TrueFoundry Responses returned no response ID"))?;
    let status = response.get("status").and_then(Value::as_str).unwrap_or("completed");
    if status != "completed" {
        bail!("TrueFoundry Responses returned status '{}': {}", status, response);
    }
    if response.get("store").and_then(Value::as_bool) == Some(false) {
        bail!("TrueFoundry Responses returned a non-stored response that cannot be chained");
    }
    let text = response.get("output").and_then(Value::as_array)
        .into_iter().flatten()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("message"))
        .filter_map(|item| item.get("content").and_then(Value::as_array))
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("output_text"))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>().join("\n");
    let usage = response.get("usage").cloned().unwrap_or(Value::Null);
    let reported_usage = usage.get("input_tokens").and_then(Value::as_u64)
        .zip(usage.get("output_tokens").and_then(Value::as_u64))
        .map(|(input_tokens, output_tokens)| ReportedUsage {
            input_tokens,
            output_tokens,
            cached_input_tokens: usage.pointer("/input_tokens_details/cached_tokens").and_then(Value::as_u64),
            reasoning_output_tokens: usage.pointer("/output_tokens_details/reasoning_tokens").and_then(Value::as_u64),
        });
    Ok(ApiProviderExecution {
        text,
        state: json!({
            "api": "responses",
            "previous_response_id": response_id
        }),
        metadata: json!({
            "api": "responses",
            "response_id": response_id,
            "model": response.get("model").cloned().unwrap_or(Value::Null),
            "status": status,
            "usage": usage,
            "attachment_count": input.attachments.len()
        }),
        reported_usage,
    })
}

#[async_trait]
impl ApiProviderAdapter for TrueFoundryProvider {
    fn name(&self) -> &'static str {
        "truefoundry"
    }

    async fn list_models(&self, config: &ApiConfig) -> Result<Vec<String>> {
        TrueFoundryClient::new(config)?.get_models().await
    }

    async fn create_session(&self, config: &ApiConfig, input: &ModelInput) -> Result<ApiProviderExecution> {
        match selected_api(config)? {
            TrueFoundryApi::ChatCompletions => execute_turn(config, Vec::new(), input).await,
            TrueFoundryApi::Responses => execute_response_turn(config, None, input).await,
        }
    }

    async fn continue_session(&self, config: &ApiConfig, state: &Value, input: &ModelInput) -> Result<ApiProviderExecution> {
        let api = selected_api(config)?;
        validate_session_api(state, api)?;
        match api {
            TrueFoundryApi::ChatCompletions => {
                let history = state.get("messages").and_then(Value::as_array)
                    .ok_or_else(|| anyhow!("TrueFoundry Chat Completions session has no message history"))?
                    .clone();
                execute_turn(config, history, input).await
            }
            TrueFoundryApi::Responses => {
                let previous_response_id = state.get("previous_response_id").and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| anyhow!("TrueFoundry Responses session has no previous response ID"))?;
                execute_response_turn(config, Some(previous_response_id), input).await
            }
        }
    }
}

async fn execute_turn(config: &ApiConfig, mut history: Vec<Value>, input: &ModelInput) -> Result<ApiProviderExecution> {
    let mut content = Vec::new();
    let text = model_input_text(input);
    if !text.trim().is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    for attachment in &input.attachments {
        let encoded = encode_attachment(attachment)?;
        match encoded.kind {
            ModelAttachmentKind::Image => content.push(json!({
                "type": "image_url", "image_url": { "url": data_url(&encoded) }
            })),
            ModelAttachmentKind::Text => {
                let text = String::from_utf8(encoded.bytes)
                    .with_context(|| format!("text attachment '{}' is not UTF-8", encoded.filename))?;
                content.push(json!({
                    "type": "text", "text": format!("<attachment filename=\"{}\">\n{}\n</attachment>", encoded.filename, text)
                }));
            }
            ModelAttachmentKind::Document | ModelAttachmentKind::Binary => {
                bail!("TrueFoundry chat completions do not support attachment '{}' of this type", encoded.filename);
            }
        }
    }
    if content.is_empty() {
        content.push(json!({ "type": "text", "text": "" }));
    }
    history.push(json!({ "role": "user", "content": content }));
    let response = TrueFoundryClient::new(config)?.complete(config, &history).await?;
    let choice = response.get("choices").and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .ok_or_else(|| anyhow!("TrueFoundry response has no choices"))?;
    let message = choice.get("message").filter(|message| message.is_object())
        .ok_or_else(|| anyhow!("TrueFoundry response missing assistant message"))?;
    let text = match message.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts.iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    };
    history.push(message.clone());
    let usage = response.get("usage").cloned().unwrap_or(Value::Null);
    let reported_usage = usage.get("prompt_tokens").and_then(Value::as_u64)
        .zip(usage.get("completion_tokens").and_then(Value::as_u64))
        .map(|(input_tokens, output_tokens)| ReportedUsage {
            input_tokens,
            output_tokens,
            cached_input_tokens: usage.pointer("/prompt_tokens_details/cached_tokens").and_then(Value::as_u64),
            reasoning_output_tokens: usage.pointer("/completion_tokens_details/reasoning_tokens").and_then(Value::as_u64),
        });
    Ok(ApiProviderExecution {
        text,
        state: json!({ "api": "chat_completions", "messages": history }),
        metadata: json!({
            "response_id": response.get("id").cloned().unwrap_or(Value::Null),
            "model": response.get("model").cloned().unwrap_or(Value::Null),
            "finish_reason": choice.get("finish_reason").cloned().unwrap_or(Value::Null),
            "usage": usage,
            "attachment_count": input.attachments.len()
        }),
        reported_usage,
    })
}

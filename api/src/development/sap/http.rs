use axum::{extract::{Path, State}, routing::{get, post}, Extension, Json, Router};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    app_state::AppState,
    development::sap::runtime::{
        fetch_object_manifest,
        search_package_objects,
        ObjectRequest,
        ObjectResponse,
        SearchRequest,
        SearchResponse,
    },
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/sap/systems", get(list_systems))
        .route("/api/sap/systems/:system_id/connect", post(connect_system))
        .route("/api/sap/systems/:system_id/disconnect", post(disconnect_system))
        .route("/api/sap/search", post(search))
        .route("/api/sap/object", post(object))
        .route("/api/workflow-runs/:run_id/sap/export-scan", post(export_scan))
}

type HttpError = (axum::http::StatusCode, String);

fn principal(auth: &crate::auth::RequestAuth) -> Result<String, HttpError> {
    auth.principal().ok_or_else(|| (axum::http::StatusCode::UNAUTHORIZED, "Application authentication required".into()))
}

fn connection_error(error: impl std::fmt::Display) -> HttpError {
    (axum::http::StatusCode::CONFLICT, error.to_string())
}

async fn list_systems(State(state): State<AppState>, Extension(auth): Extension<crate::auth::RequestAuth>) -> Result<Json<Value>, HttpError> {
    let principal = principal(&auth)?;
    let systems = super::connections::systems(&state).await.map_err(connection_error)?;
    let available = state.sap_connections.authentication_available(&principal);
    let systems = systems.into_iter().map(|system| {
        state.sap_connections.schedule_verification(&principal, &system);
        let status = state.sap_connections.status(&principal, &system);
        serde_json::json!({"id": system.id, "name": system.name, "base_url": system.base_url, "client": system.client, "status": status})
    }).collect::<Vec<_>>();
    let configuration_available = state.local_execution_principal.as_deref() == Some(principal.as_str());
    Ok(Json(serde_json::json!({"systems": systems, "authentication_available": available, "configuration_available": configuration_available})))
}

async fn connect_system(State(state): State<AppState>, Extension(auth): Extension<crate::auth::RequestAuth>, Path(system_id): Path<Uuid>) -> Result<Json<Value>, HttpError> {
    let principal = principal(&auth)?;
    let system = super::connections::system(&state, system_id).await.map_err(connection_error)?;
    let app_settings = crate::routes::settings::load_app_settings(&state).await?;
    state.sap_connections.connect(principal.clone(), system.clone(), app_settings.browser).await.map_err(connection_error)?;
    if super::connections::system(&state, system_id).await.ok().as_ref() != Some(&system) {
        let _ = state.sap_connections.disconnect(&principal, &system);
        return Err(connection_error("SAP configuration changed during authentication"));
    }
    Ok(Json(serde_json::json!({"ok": true, "status": "connected"})))
}

async fn disconnect_system(State(state): State<AppState>, Extension(auth): Extension<crate::auth::RequestAuth>, Path(system_id): Path<Uuid>) -> Result<Json<Value>, HttpError> {
    let principal = principal(&auth)?;
    let system = super::connections::system(&state, system_id).await.map_err(connection_error)?;
    state.sap_connections.disconnect(&principal, &system).map_err(connection_error)?;
    Ok(Json(serde_json::json!({"ok": true, "status": "disconnected"})))
}

async fn export_scan(
    State(state): State<AppState>,
    Path(run_id): Path<Uuid>,
) -> Result<Json<Value>, (axum::http::StatusCode, String)> {
    let run = crate::engine::load_run(&state, run_id).await.map_err(internal)?;
    let global = crate::development::hooks::global_state(&run).map_err(internal)?;
    let settings = crate::development::hooks::settings(&global, "sap").ok_or_else(|| (axum::http::StatusCode::BAD_REQUEST, "SAP integration is not enabled for this workflow".to_owned()))?.clone();
    let repo_ref = global.pointer("/resources/repo/repo_ref").and_then(Value::as_str).filter(|value| !value.trim().is_empty()).unwrap_or(&run.repo_ref).to_owned();
    let system = super::connections::workflow_system(&state, &settings).await.map_err(connection_error)?;
    tokio::task::spawn_blocking(move || {
        let repo = super::common::resolve_repo_path(&repo_ref)?;
        super::export::scan_changes(&repo, &settings, &system)
    }).await.map_err(internal)?.map(Json).map_err(internal)
}

async fn search(
    Json(req): Json<SearchRequest>,
) -> Result<Json<SearchResponse>, (axum::http::StatusCode, String)> {
    tokio::task::spawn_blocking(move || search_package_objects(req)).await.map_err(internal)?.map(Json).map_err(internal)
}

async fn object(
    Json(req): Json<ObjectRequest>,
) -> Result<Json<ObjectResponse>, (axum::http::StatusCode, String)> {
    tokio::task::spawn_blocking(move || fetch_object_manifest(req)).await.map_err(internal)?.map(Json).map_err(internal)
}

fn internal<E: std::fmt::Display>(err: E) -> (axum::http::StatusCode, String) {
    (axum::http::StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
}

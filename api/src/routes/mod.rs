mod capabilities;
mod changesets;
mod event_chains;
mod impact;
mod supervisor_impact;
pub(crate) mod supervisor_projection;
mod filesystem;
mod health;
mod inference_sessions;
mod repo_tree;
mod repo_sync;
mod runs;
mod review;
pub(crate) mod settings;
mod planner;
mod processes;
mod supervisor;
mod templates;
pub(crate) mod workflow_builder;
pub(crate) use workflow_builder::{
    code_descriptor,
    compile_descriptor,
    design_descriptor,
    merge_patches_descriptor,
    normalize_shared_dependencies,
    normalize_qa_environment,
    qa_descriptor,
    review_descriptor,
};
mod workflow_scope;

use axum::Router;

pub fn router() -> Router<crate::app_state::AppState> {
    Router::new()
        .merge(health::router())
        .merge(settings::router())
        .merge(inference_sessions::router())
        .merge(planner::router())
        .merge(processes::router())
        .merge(supervisor::router())
        .merge(repo_tree::router())
        .merge(repo_sync::router())
        .merge(templates::router())
        .merge(review::router())
        .merge(workflow_builder::router())
        .merge(runs::router())
        .merge(crate::development::hooks::router())
        .merge(filesystem::router())
        .merge(event_chains::router())
        .merge(supervisor_projection::router())
        .merge(capabilities::router())
        .merge(changesets::router())
        .merge(impact::router())
}

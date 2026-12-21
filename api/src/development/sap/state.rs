use serde::{Deserialize, Serialize};

use super::client::NativeSession;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SapAdtObjectSummary {
    pub uri: String,
    pub source_uri: Option<String>,
    pub name: String,
    pub object_type: String,
    pub package_name: Option<String>,
    pub description: Option<String>,
}

#[derive(Default)]
pub struct SapAdtState {
    pub base_url: String,
    pub client: String,
    pub cookie_header: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub authorization: Option<String>,
    pub native_session: Option<NativeSession>,
    pub authentication_invalidated: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
}

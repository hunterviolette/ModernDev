use anyhow::{anyhow, bail, Result};

use crate::auth::LOCAL_PRINCIPAL;
use super::{common::{build_sap_state, SapConnectionConfig}, connections::SapSystem};

#[derive(Clone)]
pub enum SapAuthentication {
    BrowserSession(String),
    DelegatedAuthorization(String),
}

pub trait SapAuthenticationProvider: Send + Sync {
    fn supports(&self, principal: &str) -> bool;
    fn authenticate(&self, principal: &str, system: &SapSystem, browser_settings: &serde_json::Value) -> Result<SapAuthentication>;
}

pub struct LocalBrowserSso;

pub(super) fn validate_browser_services(cdp_url: &str) -> Result<()> {
    for endpoint in [cdp_url.to_owned(), crate::environment_file::default_browser_bridge_url()?] {
        let url = reqwest::Url::parse(&endpoint)?;
        let local = url.host_str().map(|host| host.trim_matches(|character| character == '[' || character == ']')).is_some_and(|host| host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|address| address.is_loopback()));
        if !local || !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
            bail!("Local SAP authentication requires local browser services");
        }
    }
    Ok(())
}

impl SapAuthenticationProvider for LocalBrowserSso {
    fn supports(&self, principal: &str) -> bool {
        principal == LOCAL_PRINCIPAL
    }

    fn authenticate(&self, principal: &str, system: &SapSystem, browser_settings: &serde_json::Value) -> Result<SapAuthentication> {
        if !self.supports(principal) {
            bail!("Local browser authentication cannot authenticate another application user");
        }
        let config = SapConnectionConfig {
            base_url: system.base_url.clone(),
            client: Some(system.client.clone()),
            auth_type: Some("browser_sso".into()),
            ..Default::default()
        };
        let mut state = build_sap_state(&config, browser_settings)?;
        let cookies = state.cookie_header.take().filter(|value| !value.trim().is_empty()).ok_or_else(|| anyhow!("SAP browser authentication did not establish a session"))?;
        Ok(SapAuthentication::BrowserSession(cookies))
    }
}

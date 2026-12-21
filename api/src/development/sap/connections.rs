use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::{collections::{HashMap, HashSet}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use uuid::Uuid;

use crate::app_state::AppState;
use super::{authentication::{LocalBrowserSso, SapAuthentication, SapAuthenticationProvider}, state::SapAdtState};

const VERIFICATION_INTERVAL: Duration = Duration::from_secs(60);
const VERIFICATION_RETRY_INTERVAL: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SapSystem {
    pub id: Uuid,
    pub name: String,
    pub base_url: String,
    pub client: String,
}

impl SapSystem {
    pub fn environment(&self) -> String {
        format!("{}|{}", self.base_url.trim_end_matches('/').to_ascii_lowercase(), self.client)
    }

    fn same_endpoint(&self, other: &Self) -> bool {
        self.id == other.id && self.environment() == other.environment()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ConnectionKey {
    principal: String,
    system_id: Uuid,
}

#[derive(Clone)]
struct AuthenticatedSession {
    generation: Uuid,
    system: SapSystem,
    authentication: SapAuthentication,
    verified_at: Instant,
    retry_after: Option<Instant>,
    invalidated: Arc<AtomicBool>,
    verification_gate: Arc<tokio::sync::Mutex<()>>,
}

impl AuthenticatedSession {
    fn state(&self) -> SapAdtState {
        let mut state = SapAdtState {
            base_url: self.system.base_url.clone(),
            client: self.system.client.clone(),
            authentication_invalidated: Some(self.invalidated.clone()),
            ..Default::default()
        };
        match &self.authentication {
            SapAuthentication::BrowserSession(cookies) => state.cookie_header = Some(cookies.clone()),
            SapAuthentication::DelegatedAuthorization(value) => state.authorization = Some(value.clone()),
        }
        state
    }

    fn is_invalidated(&self) -> bool {
        self.invalidated.load(Ordering::Acquire)
    }

    fn invalidate(&self) {
        self.invalidated.store(true, Ordering::Release);
    }

    fn verification_due(&self) -> bool {
        match self.retry_after {
            Some(retry_after) => Instant::now() >= retry_after,
            None => self.verified_at.elapsed() >= VERIFICATION_INTERVAL,
        }
    }

    fn verification_pending_retry(&self) -> bool {
        self.retry_after.is_some_and(|retry_after| Instant::now() < retry_after)
    }
}

enum ConnectionEntry {
    Connecting { generation: Uuid, system: SapSystem },
    Connected(AuthenticatedSession),
    Failed,
    Expired,
}

#[derive(Clone, Default)]
pub struct SapConnectionManager {
    provider: Option<Arc<dyn SapAuthenticationProvider>>,
    sessions: Arc<Mutex<HashMap<ConnectionKey, ConnectionEntry>>>,
    authentication_gate: Arc<tokio::sync::Mutex<()>>,
}

pub fn normalize_systems(mut systems: Vec<SapSystem>) -> Result<Vec<SapSystem>> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    let mut endpoints = HashSet::new();
    for system in &mut systems {
        system.name = system.name.trim().to_owned();
        system.client = system.client.trim().to_owned();
        if system.name.is_empty() || system.name.len() > 80 || !ids.insert(system.id) || !names.insert(system.name.to_ascii_uppercase()) {
            bail!("SAP system names and identifiers must be unique and nonempty");
        }
        if system.client.len() != 3 || !system.client.bytes().all(|value| value.is_ascii_digit()) {
            bail!("SAP client must contain exactly three digits");
        }
        let url = reqwest::Url::parse(system.base_url.trim())?;
        if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
            bail!("SAP system URL must be an HTTPS origin without credentials or a path");
        }
        system.base_url = url.origin().ascii_serialization();
        if !endpoints.insert((system.base_url.clone(), system.client.clone())) {
            bail!("SAP endpoint and client are already configured");
        }
    }
    Ok(systems)
}

pub async fn systems(state: &AppState) -> Result<Vec<SapSystem>> {
    let settings = crate::routes::settings::load_app_settings(state).await.map_err(|(_, error)| anyhow!(error))?;
    normalize_systems(settings.sap_systems)
}

pub async fn system(state: &AppState, id: Uuid) -> Result<SapSystem> {
    systems(state).await?.into_iter().find(|system| system.id == id).ok_or_else(|| anyhow!("SAP system is no longer configured"))
}

pub async fn workflow_system(state: &AppState, config: &serde_json::Value) -> Result<SapSystem> {
    let id = config.get("system_id").and_then(serde_json::Value::as_str).ok_or_else(|| anyhow!("Select a target SAP system"))?;
    let id = Uuid::parse_str(id).map_err(|_| anyhow!("Select a valid target SAP system"))?;
    system(state, id).await
}

pub fn verify(state: &mut SapAdtState) -> Result<()> {
    super::client::session(state)?.verify_authenticated().map_err(|_| anyhow!("SAP ADT authentication could not be verified"))
}

impl SapConnectionManager {
    pub fn new(local_browser_enabled: bool) -> Self {
        if local_browser_enabled {
            Self::with_provider(Arc::new(LocalBrowserSso))
        } else {
            Self::default()
        }
    }

    pub fn with_provider(provider: Arc<dyn SapAuthenticationProvider>) -> Self {
        Self { provider: Some(provider), ..Default::default() }
    }

    pub fn authentication_available(&self, principal: &str) -> bool {
        self.provider.as_ref().is_some_and(|provider| provider.supports(principal))
    }

    fn key(&self, principal: &str, system: &SapSystem) -> Result<ConnectionKey> {
        if !self.authentication_available(principal) {
            bail!("User-delegated SAP authentication is not configured for this deployment");
        }
        Ok(ConnectionKey { principal: principal.to_owned(), system_id: system.id })
    }

    pub fn status(&self, principal: &str, system: &SapSystem) -> &'static str {
        let Ok(key) = self.key(principal, system) else { return "unavailable"; };
        let Ok(entries) = self.sessions.lock() else { return "failed"; };
        match entries.get(&key) {
            Some(ConnectionEntry::Connecting { system: current, .. }) if current.same_endpoint(system) => "connecting",
            Some(ConnectionEntry::Connected(session)) if session.system.same_endpoint(system) && !session.is_invalidated() => {
                if session.retry_after.is_some() { "temporarily_unavailable" } else { "connected" }
            }
            Some(ConnectionEntry::Connected(_)) | Some(ConnectionEntry::Expired) => "expired",
            Some(ConnectionEntry::Failed) => "failed",
            _ => "disconnected",
        }
    }

    fn connected_session(&self, key: &ConnectionKey, system: &SapSystem) -> Result<AuthenticatedSession> {
        let entries = self.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
        match entries.get(key) {
            Some(ConnectionEntry::Connected(session)) if session.system.same_endpoint(system) && !session.is_invalidated() => Ok(session.clone()),
            _ => bail!("Connect to the workflow's target SAP system before continuing"),
        }
    }

    pub async fn connect(&self, principal: String, system: SapSystem, browser_settings: serde_json::Value) -> Result<()> {
        let key = self.key(&principal, &system)?;
        let provider = self.provider.clone().ok_or_else(|| anyhow!("SAP authentication provider unavailable"))?;
        let generation = Uuid::new_v4();
        {
            let mut entries = self.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
            if matches!(entries.get(&key), Some(ConnectionEntry::Connecting { .. })) {
                bail!("SAP authentication is already in progress");
            }
            if let Some(ConnectionEntry::Connected(previous)) = entries.get(&key) {
                previous.invalidate();
            }
            entries.insert(key.clone(), ConnectionEntry::Connecting { generation, system: system.clone() });
        }
        let manager = self.clone();
        tokio::spawn(async move {
            let _guard = manager.authentication_gate.lock().await;
            {
                let entries = manager.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
                if !matches!(entries.get(&key), Some(ConnectionEntry::Connecting { generation: current, .. }) if *current == generation) {
                    bail!("SAP authentication was cancelled");
                }
            }
            let result = tokio::task::spawn_blocking(move || -> Result<AuthenticatedSession> {
                let authentication = provider.authenticate(&principal, &system, &browser_settings)?;
                let session = AuthenticatedSession {
                    generation,
                    system,
                    authentication,
                    verified_at: Instant::now(),
                    retry_after: None,
                    invalidated: Arc::new(AtomicBool::new(false)),
                    verification_gate: Arc::new(tokio::sync::Mutex::new(())),
                };
                let mut state = session.state();
                verify(&mut state)?;
                Ok(session)
            }).await;
            let mut entries = manager.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
            if !matches!(entries.get(&key), Some(ConnectionEntry::Connecting { generation: current, .. }) if *current == generation) {
                bail!("SAP authentication was cancelled");
            }
            match result {
                Ok(Ok(session)) => {
                    entries.insert(key, ConnectionEntry::Connected(session));
                    Ok(())
                }
                _ => {
                    entries.insert(key, ConnectionEntry::Failed);
                    bail!("SAP authentication failed. Complete SAP sign-in and reconnect.")
                }
            }
        }).await?
    }

    pub fn disconnect(&self, principal: &str, system: &SapSystem) -> Result<()> {
        let key = self.key(principal, system)?;
        let mut entries = self.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
        if let Some(ConnectionEntry::Connected(session)) = entries.get(&key) {
            session.invalidate();
        }
        entries.remove(&key);
        Ok(())
    }

    pub fn retain_systems(&self, systems: &[SapSystem]) {
        if let Ok(mut entries) = self.sessions.lock() {
            entries.retain(|key, entry| match entry {
                ConnectionEntry::Connected(session) => {
                    let retain = systems.iter().any(|system| system.same_endpoint(&session.system));
                    if !retain {
                        session.invalidate();
                    }
                    retain
                }
                ConnectionEntry::Connecting { system: current, .. } => systems.iter().any(|system| system.same_endpoint(current)),
                _ => systems.iter().any(|system| system.id == key.system_id),
            });
        }
    }

    async fn verify_if_due(&self, key: &ConnectionKey, system: &SapSystem) -> Result<AuthenticatedSession> {
        let initial = self.connected_session(key, system)?;
        if initial.verification_pending_retry() {
            bail!("SAP is temporarily unavailable. Connection verification will retry automatically.");
        }
        if !initial.verification_due() {
            return Ok(initial);
        }
        let _guard = initial.verification_gate.lock().await;
        let session = self.connected_session(key, system)?;
        if session.generation != initial.generation {
            bail!("SAP connection changed during verification");
        }
        if session.verification_pending_retry() {
            bail!("SAP is temporarily unavailable. Connection verification will retry automatically.");
        }
        if !session.verification_due() {
            return Ok(session);
        }
        let candidate = session.clone();
        let valid = tokio::task::spawn_blocking(move || {
            let mut state = candidate.state();
            verify(&mut state).is_ok()
        }).await.unwrap_or(false);
        let mut entries = self.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
        if !matches!(entries.get(key), Some(ConnectionEntry::Connected(current)) if current.generation == session.generation) {
            bail!("SAP connection changed during verification");
        }
        if session.is_invalidated() {
            entries.insert(key.clone(), ConnectionEntry::Expired);
            bail!("SAP authentication expired or was rejected. Reconnect before continuing.");
        }
        if let Some(ConnectionEntry::Connected(current)) = entries.get_mut(key) {
            if !valid {
                current.retry_after = Some(Instant::now() + VERIFICATION_RETRY_INTERVAL);
                bail!("SAP connection verification failed temporarily. The existing authentication session has been retained.");
            }
            current.verified_at = Instant::now();
            current.retry_after = None;
            return Ok(current.clone());
        }
        bail!("SAP connection is no longer available")
    }

    pub fn schedule_verification(&self, principal: &str, system: &SapSystem) {
        let Ok(key) = self.key(principal, system) else { return; };
        let Ok(session) = self.connected_session(&key, system) else { return; };
        if !session.verification_due() || session.verification_gate.try_lock().is_err() {
            return;
        }
        let manager = self.clone();
        let system = system.clone();
        tokio::spawn(async move {
            let _ = manager.verify_if_due(&key, &system).await;
        });
    }

    pub async fn acquire(&self, principal: &str, system: &SapSystem) -> Result<SapAdtState> {
        let key = self.key(principal, system)?;
        let session = self.verify_if_due(&key, system).await?;
        let entries = self.sessions.lock().map_err(|_| anyhow!("SAP connection manager unavailable"))?;
        if !matches!(entries.get(&key), Some(ConnectionEntry::Connected(current)) if current.generation == session.generation && !current.is_invalidated()) {
            bail!("SAP connection is no longer available");
        }
        Ok(session.state())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::LOCAL_PRINCIPAL;

    fn example_system() -> SapSystem {
        SapSystem { id: Uuid::new_v4(), name: "DEV".into(), base_url: "https://sap.example.com/".into(), client: "100".into() }
    }

    #[test]
    fn normalizes_system_origin() {
        assert_eq!(normalize_systems(vec![example_system()]).unwrap()[0].base_url, "https://sap.example.com");
    }

    #[test]
    fn rejects_duplicate_systems() {
        let system = example_system();
        assert!(normalize_systems(vec![system.clone(), system]).is_err());
    }

    #[test]
    fn local_provider_cannot_authenticate_another_user() {
        let manager = SapConnectionManager::new(true);
        assert!(!manager.authentication_available("another-user"));
        assert!(manager.authentication_available(LOCAL_PRINCIPAL));
        assert_eq!(manager.status("another-user", &example_system()), "unavailable");
    }

    #[test]
    fn centralized_deployment_does_not_fall_back_to_local_authentication() {
        let manager = SapConnectionManager::default();
        assert!(!manager.authentication_available(LOCAL_PRINCIPAL));
    }

    #[test]
    fn session_status_is_not_an_arbitrary_idle_expiration() {
        let manager = SapConnectionManager::new(true);
        let system = example_system();
        let key = manager.key(LOCAL_PRINCIPAL, &system).unwrap();
        let invalidated = Arc::new(AtomicBool::new(false));
        let session = AuthenticatedSession {
            generation: Uuid::new_v4(),
            system: system.clone(),
            authentication: SapAuthentication::BrowserSession(String::new()),
            verified_at: Instant::now() - Duration::from_secs(3600),
            retry_after: None,
            invalidated: invalidated.clone(),
            verification_gate: Arc::new(tokio::sync::Mutex::new(())),
        };
        manager.sessions.lock().unwrap().insert(key, ConnectionEntry::Connected(session));
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &system), "connected");
        invalidated.store(true, Ordering::Release);
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &system), "expired");
    }

    fn install_test_session(manager: &SapConnectionManager, system: &SapSystem, retry_after: Option<Instant>) -> Arc<AtomicBool> {
        let key = manager.key(LOCAL_PRINCIPAL, system).unwrap();
        let invalidated = Arc::new(AtomicBool::new(false));
        let session = AuthenticatedSession {
            generation: Uuid::new_v4(),
            system: system.clone(),
            authentication: SapAuthentication::BrowserSession(String::new()),
            verified_at: Instant::now(),
            retry_after,
            invalidated: invalidated.clone(),
            verification_gate: Arc::new(tokio::sync::Mutex::new(())),
        };
        manager.sessions.lock().unwrap().insert(key, ConnectionEntry::Connected(session));
        invalidated
    }

    #[test]
    fn disconnect_invalidates_previously_acquired_sessions() {
        let manager = SapConnectionManager::new(true);
        let system = example_system();
        let invalidated = install_test_session(&manager, &system, None);
        manager.disconnect(LOCAL_PRINCIPAL, &system).unwrap();
        assert!(invalidated.load(Ordering::Acquire));
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &system), "disconnected");
    }

    #[test]
    fn removing_system_invalidates_only_its_sessions() {
        let manager = SapConnectionManager::new(true);
        let first = example_system();
        let mut second = example_system();
        second.client = "200".into();
        let first_invalidated = install_test_session(&manager, &first, None);
        let second_invalidated = install_test_session(&manager, &second, None);
        manager.retain_systems(&[second.clone()]);
        assert!(first_invalidated.load(Ordering::Acquire));
        assert!(!second_invalidated.load(Ordering::Acquire));
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &first), "disconnected");
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &second), "connected");
    }

    #[test]
    fn temporarily_unavailable_session_retains_authentication() {
        let manager = SapConnectionManager::new(true);
        let system = example_system();
        let invalidated = install_test_session(&manager, &system, Some(Instant::now() + VERIFICATION_RETRY_INTERVAL));
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &system), "temporarily_unavailable");
        let key = manager.key(LOCAL_PRINCIPAL, &system).unwrap();
        let session = manager.connected_session(&key, &system).unwrap();
        assert!(session.verification_pending_retry());
        assert!(!session.verification_due());
        assert!(!invalidated.load(Ordering::Acquire));
        invalidated.store(true, Ordering::Release);
        assert_eq!(manager.status(LOCAL_PRINCIPAL, &system), "expired");
    }

    #[test]
    fn temporarily_unavailable_session_becomes_eligible_for_retry() {
        let manager = SapConnectionManager::new(true);
        let system = example_system();
        install_test_session(&manager, &system, Some(Instant::now() - Duration::from_secs(1)));
        let key = manager.key(LOCAL_PRINCIPAL, &system).unwrap();
        let session = manager.connected_session(&key, &system).unwrap();
        assert!(!session.verification_pending_retry());
        assert!(session.verification_due());
    }

    #[test]
    fn changing_display_name_does_not_change_system_identity() {
        let system = example_system();
        let mut renamed = system.clone();
        renamed.name = "Development".into();
        assert!(system.same_endpoint(&renamed));
        renamed.client = "200".into();
        assert!(!system.same_endpoint(&renamed));
    }
}

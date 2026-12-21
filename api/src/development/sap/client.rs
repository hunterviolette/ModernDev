use anyhow::{anyhow, bail, Context, Result};
use reqwest::{blocking::Client, cookie::Jar, header::{HeaderMap, ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT}, Method, Url};
use std::{sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};

use super::state::SapAdtState;

#[derive(Debug)]
pub(super) struct AuthenticationPending;

impl std::fmt::Display for AuthenticationPending {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SAP authentication expired or was rejected. Reconnect to the target system.")
    }
}

impl std::error::Error for AuthenticationPending {}

pub struct NativeSession {
    client: Client,
    origin: Url,
    sap_client: String,
    csrf: Option<String>,
    authentication_invalidated: Option<Arc<AtomicBool>>,
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: String,
}

impl Response {
    pub fn success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn require_success(self, operation: &str) -> Result<Self> {
        if !self.success() {
            bail!("ADT {} failed with HTTP {}: {}", operation, self.status, self.body.chars().take(600).collect::<String>());
        }
        Ok(self)
    }

    pub fn header(&self, name: &str) -> Option<String> {
        self.headers.get(name).and_then(|value| value.to_str().ok()).map(str::to_owned)
    }
}

#[derive(Clone, Debug)]
pub struct AdtReadObjectResult {
    pub object_uri: String,
    pub content_type: Option<String>,
    pub body: String,
}

impl NativeSession {
    pub fn new(state: &SapAdtState) -> Result<Self> {
        let base = Url::parse(&state.base_url).context("Invalid SAP base URL")?;
        if !matches!(base.scheme(), "http" | "https") || !base.username().is_empty() || base.password().is_some() {
            bail!("Invalid SAP connection origin");
        }
        let origin = base.join("/")?;
        let jar = Arc::new(Jar::default());
        if let Some(cookies) = &state.cookie_header {
            for cookie in cookies.split(';').map(str::trim).filter(|value| value.contains('=')) {
                jar.add_cookie_str(&format!("{}; Path=/", cookie), &origin);
            }
        }
        let mut headers = HeaderMap::new();
        if let Some(authorization) = &state.authorization {
            let mut value = reqwest::header::HeaderValue::from_str(authorization)?;
            value.set_sensitive(true);
            headers.insert(AUTHORIZATION, value);
        } else if let Some(username) = &state.username {
            use base64::Engine;
            let encoded = base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", username, state.password.as_deref().unwrap_or_default()));
            let mut value = reqwest::header::HeaderValue::from_str(&format!("Basic {}", encoded))?;
            value.set_sensitive(true);
            headers.insert(AUTHORIZATION, value);
        }
        let client = Client::builder().default_headers(headers).cookie_provider(jar).redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(60)).build()?;
        Ok(Self { client, origin, sap_client: state.client.clone(), csrf: None, authentication_invalidated: state.authentication_invalidated.clone() })
    }

    fn url(&self, uri: &str) -> Result<Url> {
        let mut url = self.origin.join(uri)?;
        if url.origin() != self.origin.origin() || !url.path().starts_with("/sap/bc/adt/") || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
            bail!("ADT endpoint is outside the configured service");
        }
        if !self.sap_client.is_empty() {
            let existing = url.query_pairs().filter(|(key, _)| key.eq_ignore_ascii_case("sap-client")).map(|(_, value)| value.into_owned()).collect::<Vec<_>>();
            if existing.iter().any(|value| value != &self.sap_client) {
                bail!("ADT endpoint specifies a different SAP client");
            }
            if existing.is_empty() {
                url.query_pairs_mut().append_pair("sap-client", &self.sap_client);
            }
        }
        Ok(url)
    }

    fn ensure_authenticated(&self) -> Result<()> {
        if self.authentication_invalidated.as_ref().is_some_and(|value| value.load(Ordering::Acquire)) {
            bail!("SAP connection has been invalidated. Reconnect before continuing.");
        }
        Ok(())
    }

    fn send(&self, method: Method, uri: &str, accept: &str, content_type: Option<&str>, body: Option<&str>, csrf: Option<&str>, stateful: bool, cleanup: bool) -> Result<Response> {
        if !cleanup {
            self.ensure_authenticated()?;
        }
        let url = self.url(uri)?;
        let discovery = url.path() == "/sap/bc/adt/discovery";
        let mut request = self.client.request(method, url).header(ACCEPT, accept).header(USER_AGENT, "mdev-development/1.0");
        if !self.sap_client.is_empty() {
            request = request.header("sap-client", self.sap_client.as_str());
        }
        if let Some(value) = content_type {
            request = request.header(CONTENT_TYPE, value);
        }
        if let Some(value) = body {
            request = request.body(value.to_owned());
        }
        if let Some(token) = csrf {
            request = request.header("X-CSRF-Token", token);
        }
        if stateful {
            request = request.header("X-sap-adt-sessiontype", "stateful");
        }
        if !cleanup {
            self.ensure_authenticated()?;
        }
        if discovery {
            request = request.timeout(Duration::from_secs(10));
        }
        let response = request.send().map_err(|error| {
            let reason = if error.is_timeout() {
                "http_timeout"
            } else if error.is_connect() {
                "http_connection_failed"
            } else if error.is_builder() {
                "http_request_build_failed"
            } else if error.is_request() {
                "http_request_failed"
            } else {
                "unknown_http_transport_error"
            };
            if discovery {
                tracing::warn!(reason, "SAP ADT discovery transport failed");
            }
            anyhow!("ADT HTTP request failed ({})", reason)
        })?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        if matches!(status, 406 | 415) {
            tracing::warn!(status, accept, content_type = content_type.unwrap_or(""), endpoint = response.url().path(), "SAP ADT media negotiation failed");
        }
        if discovery {
            let content_type = headers.get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("").to_ascii_lowercase();
            let response_type = if content_type.contains("xml") {
                "xml"
            } else if content_type.contains("html") {
                "html"
            } else if content_type.contains("json") {
                "json"
            } else {
                "other"
            };
            let has_csrf = headers.get("x-csrf-token").and_then(|value| value.to_str().ok()).is_some_and(|value| !value.trim().is_empty() && !value.eq_ignore_ascii_case("required"));
            let has_redirect = headers.contains_key("location");
            let has_authentication_challenge = headers.contains_key("www-authenticate");
            tracing::info!(status, response_type, has_csrf, has_redirect, has_authentication_challenge, "SAP ADT discovery HTTP response received");
        }
        let authentication_failed = status == 401
            || (status == 403 && headers.contains_key("www-authenticate"))
            || (discovery && matches!(status, 301 | 302 | 303 | 307 | 308));
        if authentication_failed {
            if discovery {
                tracing::warn!(status, "SAP ADT discovery authentication rejected");
            }
            if let Some(invalidated) = &self.authentication_invalidated {
                invalidated.store(true, Ordering::Release);
            }
            if discovery {
                return Err(anyhow::Error::new(AuthenticationPending));
            }
            bail!("SAP authentication expired or was rejected. Reconnect to the target system.");
        }
        let body = response.text().context("Failed to read ADT response")?;
        Ok(Response { status, headers, body })
    }

    pub fn verify_authenticated(&mut self) -> Result<()> {
        self.refresh_csrf(false, false)
    }

    fn refresh_csrf(&mut self, stateful: bool, cleanup: bool) -> Result<()> {
        let response = self.send(Method::GET, "/sap/bc/adt/discovery", "application/atomsvc+xml", None, None, Some("Fetch"), stateful, cleanup)?;
        if !response.success() {
            tracing::warn!(status = response.status, "SAP ADT discovery rejected");
            bail!("ADT discovery failed with HTTP {}", response.status);
        }

        let document = roxmltree::Document::parse(&response.body).map_err(|_| {
            tracing::warn!("SAP ADT discovery returned an invalid XML document");
            anyhow!("ADT discovery returned an unexpected document")
        })?;

        if document.root_element().tag_name().name() != "service" {
            tracing::warn!("SAP ADT discovery returned an unexpected document type");
            bail!("ADT discovery did not return a service document");
        }

        let csrf = response.header("x-csrf-token").filter(|token| !token.trim().is_empty() && !token.eq_ignore_ascii_case("required")).ok_or_else(|| {
            tracing::warn!("SAP ADT discovery did not issue a CSRF token");
            anyhow!("ADT discovery did not return a CSRF token")
        })?;

        self.csrf = Some(csrf);
        tracing::debug!("SAP ADT discovery and CSRF verification completed");
        Ok(())
    }

    pub fn request(&mut self, method: Method, uri: &str, accept: &str, content_type: Option<&str>, body: Option<&str>, stateful: bool) -> Result<Response> {
        self.ensure_authenticated()?;
        self.request_inner(method, uri, accept, content_type, body, stateful, false)
    }

    pub(crate) fn release_lock(&mut self, uri: &str, handle: &str) -> Result<()> {
        if handle.trim().is_empty() {
            bail!("Cannot release a SAP lock without its lock handle");
        }
        let url = self.url(uri)?;
        let endpoint = with_query(url.as_str(), &[("_action", "UNLOCK"), ("lockHandle", handle)])?;
        self.request_inner(Method::POST, &endpoint, "application/xml, text/xml, */*", None, Some(""), true, true)?.require_success("unlock object")?;
        Ok(())
    }

    fn request_inner(&mut self, method: Method, uri: &str, accept: &str, content_type: Option<&str>, body: Option<&str>, stateful: bool, cleanup: bool) -> Result<Response> {
        let mutating = !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
        if mutating && self.csrf.is_none() {
            self.refresh_csrf(stateful, cleanup)?;
        }
        let response = self.send(method.clone(), uri, accept, content_type, body, if mutating { self.csrf.as_deref() } else { None }, stateful, cleanup)?;
        if mutating && response.status == 403 && response.header("x-csrf-token").is_some_and(|value| value.eq_ignore_ascii_case("required")) {
            self.refresh_csrf(stateful, cleanup)?;
            return self.send(method, uri, accept, content_type, body, self.csrf.as_deref(), stateful, cleanup);
        }
        Ok(response)
    }
}

pub fn session(state: &mut SapAdtState) -> Result<&mut NativeSession> {
    if state.native_session.is_none() {
        state.native_session = Some(NativeSession::new(state)?);
    }
    state.native_session.as_mut().ok_or_else(|| anyhow!("ADT session is unavailable"))
}

pub fn read_object(state: &mut SapAdtState, uri: &str, accept: Option<&str>) -> Result<AdtReadObjectResult> {
    let response = session(state)?.request(Method::GET, uri, accept.unwrap_or("text/plain, application/xml, */*"), None, None, false)?.require_success("read object")?;
    Ok(AdtReadObjectResult { object_uri: uri.to_owned(), content_type: response.header("content-type"), body: response.body })
}

pub fn with_query(uri: &str, pairs: &[(&str, &str)]) -> Result<String> {
    let mut url = Url::parse("https://adt.invalid/")?.join(uri)?;
    let existing = url.query_pairs().filter(|(key, _)| !pairs.iter().any(|(name, _)| key.as_ref() == *name)).map(|(key, value)| (key.into_owned(), value.into_owned())).collect::<Vec<_>>();
    url.set_query(None);
    if !existing.is_empty() || !pairs.is_empty() {
        let mut query = url.query_pairs_mut();
        query.extend_pairs(existing);
        query.extend_pairs(pairs.iter().copied());
    }
    Ok(match url.query() { Some(query) => format!("{}?{}", url.path(), query), None => url.path().to_owned() })
}

pub fn escape_xml(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}



#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalidated_session_rejects_reads_and_mutations_before_network_access() {
        let invalidated = Arc::new(AtomicBool::new(true));
        let state = SapAdtState {
            base_url: "https://sap.example.com".into(),
            client: "100".into(),
            authentication_invalidated: Some(invalidated),
            ..Default::default()
        };
        let mut session = NativeSession::new(&state).unwrap();
        let read = session.request(Method::GET, "/sap/bc/adt/discovery", "application/xml", None, None, false).unwrap_err();
        assert!(read.to_string().contains("invalidated"));
        let write = session.request(Method::PUT, "/sap/bc/adt/oo/classes/zcl_test/source/main", "text/plain", Some("text/plain"), Some("source"), true).unwrap_err();
        assert!(write.to_string().contains("invalidated"));
    }

    #[test]
    fn previously_created_client_observes_session_revocation() {
        let invalidated = Arc::new(AtomicBool::new(false));
        let state = SapAdtState {
            base_url: "https://sap.example.com".into(),
            client: "100".into(),
            authentication_invalidated: Some(invalidated.clone()),
            ..Default::default()
        };
        let mut session = NativeSession::new(&state).unwrap();
        assert!(session.ensure_authenticated().is_ok());
        invalidated.store(true, Ordering::Release);
        assert!(session.ensure_authenticated().is_err());
        assert!(session.verify_authenticated().unwrap_err().to_string().contains("invalidated"));
    }

    #[test]
    fn lock_cleanup_rejects_invalid_handles_and_foreign_origins() {
        let state = SapAdtState {
            base_url: "https://sap.example.com".into(),
            client: "100".into(),
            ..Default::default()
        };
        let mut session = NativeSession::new(&state).unwrap();
        assert!(session.release_lock("/sap/bc/adt/oo/classes/zcl_test", "").is_err());
        assert!(session.release_lock("https://other.example.com/sap/bc/adt/oo/classes/zcl_test", "handle").is_err());
    }
}


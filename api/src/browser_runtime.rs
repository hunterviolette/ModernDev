use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use uuid::Uuid;

use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use tracing::{debug, error, info, warn};
use tokio_util::sync::CancellationToken;

use crate::engine::capabilities::inference::{BrowserConfig, BrowserProbeResult, InferenceResult, InferenceTransport};

fn resolve_bridge_dir(_raw: &str) -> PathBuf {
    let candidate = PathBuf::from("bridge");

    if let Ok(cwd) = std::env::current_dir() {
        let joined = cwd.join(&candidate);
        if joined.exists() {
            return joined;
        }

        for dir in cwd.ancestors() {
            let ancestor_joined = dir.join(&candidate);
            if ancestor_joined.exists() {
                return ancestor_joined;
            }
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        for dir in exe.ancestors() {
            let ancestor_joined = dir.join(&candidate);
            if ancestor_joined.exists() {
                return ancestor_joined;
            }
        }
    }

    candidate
}

fn resolve_user_data_dir(raw: &str) -> PathBuf {
    let candidate = if !raw.trim().is_empty() {
        PathBuf::from(raw.trim())
    } else if let Some(configured) = std::env::var("MDEV_BROWSER_USER_DATA_DIR")
        .ok()
        .filter(|value| !value.trim().is_empty())
    {
        PathBuf::from(configured)
    } else {
        mdev_data_dir().join("browser-profile")
    };

    let _ = std::fs::create_dir_all(&candidate);
    candidate
}

fn app_root() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|parent| parent.to_path_buf()))
}

fn mdev_data_dir() -> PathBuf {
    if let Ok(value) = std::env::var("MDEV_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(value) = std::env::var("LOCALAPPDATA") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("mdev");
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(value) = std::env::var("HOME") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("Library").join("Application Support").join("mdev");
            }
        }
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        if let Ok(value) = std::env::var("XDG_DATA_HOME") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("mdev");
            }
        }
        if let Ok(value) = std::env::var("HOME") {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join(".local").join("share").join("mdev");
            }
        }
    }

    std::env::temp_dir().join("mdev")
}

fn bundled_node() -> String {
    if let Ok(value) = std::env::var("MDEV_NODE_EXECUTABLE") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    if let Some(root) = app_root() {
        let candidate = if cfg!(target_os = "windows") {
            root.join("runtime").join("node.exe")
        } else {
            root.join("runtime").join("node")
        };
        if candidate.exists() {
            return candidate.to_string_lossy().into_owned();
        }
    }

    "node".to_string()
}



fn bridge_entrypoint(bridge_root: &std::path::Path) -> Result<(String, Vec<String>)> {
    let dist_entry = bridge_root.join("dist").join("index.js");
    if dist_entry.exists() {
        return Ok((
            bundled_node(),
            vec![dist_entry.to_string_lossy().to_string()],
        ));
    }

    let package_json = bridge_root.join("package.json");
    if package_json.exists() {
        #[cfg(target_os = "windows")]
        {
            return Ok((
                "npm.cmd".to_string(),
                vec!["run".to_string(), "start".to_string()],
            ));
        }

        #[cfg(not(target_os = "windows"))]
        {
            return Ok((
                "npm".to_string(),
                vec!["run".to_string(), "start".to_string()],
            ));
        }
    }

    Err(anyhow!("bridge entrypoint not found under {}", bridge_root.display()))
}

fn ensure_bridge_built(bridge_root: &std::path::Path) -> Result<()> {
    let dist_entry = bridge_root.join("dist").join("index.js");
    let src_dir = bridge_root.join("src");

    let dist_modified = std::fs::metadata(&dist_entry)
        .and_then(|metadata| metadata.modified())
        .ok();

    let source_is_newer = if let Some(dist_modified) = dist_modified {
        std::fs::read_dir(&src_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.path().extension().and_then(|value| value.to_str()) == Some("ts"))
            .filter_map(|entry| entry.metadata().ok())
            .filter_map(|metadata| metadata.modified().ok())
            .any(|modified| modified > dist_modified)
    } else {
        true
    };

    if dist_entry.exists() && !source_is_newer {
        return Ok(());
    }

    let package_json = bridge_root.join("package.json");
    if !package_json.exists() {
        return Err(anyhow!("bridge/package.json not found under {}", bridge_root.display()));
    }

    #[cfg(target_os = "windows")]
    let npm = "npm.cmd";
    #[cfg(not(target_os = "windows"))]
    let npm = "npm";

    let node_modules = bridge_root.join("node_modules");
    if !node_modules.exists() {
        return Err(anyhow!(
            "browser bridge dependencies are missing under {}; install them manually before starting the browser bridge",
            bridge_root.display()
        ));
    }

    let build = Command::new(npm)
        .args(["run", "build"])
        .current_dir(bridge_root)
        .output()
        .with_context(|| format!("failed to run npm run build in {}", bridge_root.display()))?;

    if !build.status.success() {
        return Err(anyhow!(
            "npm run build failed: {}",
            String::from_utf8_lossy(&build.stderr)
        ));
    }

    if !dist_entry.exists() {
        return Err(anyhow!("bridge build completed but dist/index.js was not created"));
    }

    Ok(())
}

fn bridge_cmd(cmd: &str) -> Value {
    json!({
        "id": Uuid::new_v4().to_string(),
        "cmd": cmd,
    })
}

fn timeout_ms(cfg: &BrowserConfig) -> u64 {
    cfg.response_timeout_ms.max(1_000)
}

static BROWSER_RUNTIME_SHUTTING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn begin_browser_runtime_shutdown() {
    BROWSER_RUNTIME_SHUTTING_DOWN.store(true, std::sync::atomic::Ordering::Release);
}

pub fn ensure_browser_runtime_active() -> Result<()> {
    if BROWSER_RUNTIME_SHUTTING_DOWN.load(std::sync::atomic::Ordering::Acquire) {
        return Err(anyhow!("Browser runtime is shutting down"));
    }
    Ok(())
}

struct BridgeProcessState {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    generation: u64,
}

type PendingResponse = std::sync::mpsc::Sender<std::result::Result<Value, String>>;

struct BridgeClient {
    state: std::sync::Arc<Mutex<BridgeProcessState>>,
    pending: std::sync::Arc<Mutex<std::collections::HashMap<String, PendingResponse>>>,
    session_locks: Mutex<std::collections::HashMap<String, std::sync::Arc<Mutex<()>>>>,
    launched_browsers: Mutex<Vec<Child>>,
}

impl BridgeClient {
    fn new() -> Self {
        Self {
            state: std::sync::Arc::new(Mutex::new(BridgeProcessState {
                child: None,
                stdin: None,
                generation: 0,
            })),
            pending: std::sync::Arc::new(Mutex::new(std::collections::HashMap::new())),
            session_locks: Mutex::new(std::collections::HashMap::new()),
            launched_browsers: Mutex::new(Vec::new()),
        }
    }

    fn session_lock(&self, session_id: &str) -> Result<std::sync::Arc<Mutex<()>>> {
        let mut locks = self.session_locks.lock().map_err(|_| anyhow!("Browser session lock registry poisoned"))?;
        Ok(locks
            .entry(session_id.to_string())
            .or_insert_with(|| std::sync::Arc::new(Mutex::new(())))
            .clone())
    }

    fn ensure_started(&self) -> Result<()> {
        ensure_browser_runtime_active()?;
        let mut state = self.state.lock().map_err(|_| anyhow!("Browser bridge state mutex poisoned"))?;
        ensure_browser_runtime_active()?;
        if state.child.is_some() {
            debug!("browser bridge already running");
            return Ok(());
        }

        let bridge_root = resolve_bridge_dir("");
        ensure_bridge_built(&bridge_root)?;
        ensure_browser_runtime_active()?;
        let (program, args) = bridge_entrypoint(&bridge_root)?;
        info!(bridge_root = %bridge_root.display(), program = %program, args = ?args, "starting browser bridge process");

        let mut child = Command::new(&program)
            .args(&args)
            .current_dir(&bridge_root)
            .env("MDEV_BROWSER_USER_DATA_DIR", resolve_user_data_dir("").to_string_lossy().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .with_context(|| format!("failed to start bridge with {} {:?}", program, args))?;

        let stdin = child.stdin.take().ok_or_else(|| anyhow!("bridge stdin unavailable"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("bridge stdout unavailable"))?;
        state.generation = state.generation.wrapping_add(1);
        let generation = state.generation;
        state.stdin = Some(stdin);
        state.child = Some(child);

        let shared_state = self.state.clone();
        let pending = self.pending.clone();
        std::thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            loop {
                let mut line = String::new();
                match stdout.read_line(&mut line) {
                    Ok(0) => {
                        BridgeClient::fail_pending(&pending, "browser bridge terminated: stdout closed");
                        if let Ok(mut state) = shared_state.lock() {
                            if state.generation == generation {
                                state.stdin.take();
                                state.child.take();
                            }
                        }
                        break;
                    }
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let response = match serde_json::from_str::<Value>(trimmed) {
                            Ok(response) => response,
                            Err(err) => {
                                error!(error = %err, "browser bridge returned malformed response");
                                continue;
                            }
                        };
                        let Some(request_id) = response.get("id").and_then(Value::as_str).map(str::to_string) else {
                            error!("browser bridge response missing request id");
                            continue;
                        };
                        let waiter = pending.lock().ok().and_then(|mut pending| pending.remove(&request_id));
                        if let Some(waiter) = waiter {
                            let _ = waiter.send(Ok(response));
                        } else {
                            warn!(request_id = %request_id, "browser bridge returned response without a pending caller");
                        }
                    }
                    Err(err) => {
                        BridgeClient::fail_pending(&pending, &format!("browser bridge terminated: stdout read failed: {}", err));
                        if let Ok(mut state) = shared_state.lock() {
                            if state.generation == generation {
                                state.stdin.take();
                                state.child.take();
                            }
                        }
                        break;
                    }
                }
            }
        });

        info!("browser bridge process started");
        Ok(())
    }

    fn fail_pending(
        pending: &std::sync::Arc<Mutex<std::collections::HashMap<String, PendingResponse>>>,
        message: &str,
    ) {
        let waiters = pending
            .lock()
            .map(|mut pending| pending.drain().map(|(_, waiter)| waiter).collect::<Vec<_>>())
            .unwrap_or_default();
        for waiter in waiters {
            let _ = waiter.send(Err(message.to_string()));
        }
    }

    fn send_json(&self, value: Value) -> Result<Value> {
        self.send_json_cancelable(value, None)
    }

    fn send_json_cancelable(&self, value: Value, cancellation: Option<&CancellationToken>) -> Result<Value> {
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(anyhow!("workflow execution was cancelled"));
        }
        self.ensure_started()?;
        let request_id = value
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| anyhow!("bridge command missing request id"))?
            .to_string();
        let cmd = value.get("cmd").and_then(Value::as_str).unwrap_or("unknown").to_string();
        let session_id = value.get("session_id").and_then(Value::as_str).unwrap_or("").to_string();
        let timeout = Duration::from_millis(
            value
                .get("timeout_ms")
                .and_then(Value::as_u64)
                .unwrap_or(30_000)
                .saturating_add(5_000),
        );
        let payload = serde_json::to_string(&value)?;
        let (sender, receiver) = std::sync::mpsc::channel();

        self.pending
            .lock()
            .map_err(|_| anyhow!("Browser bridge pending registry poisoned"))?
            .insert(request_id.clone(), sender);

        let write_result = (|| -> Result<()> {
            let mut state = self.state.lock().map_err(|_| anyhow!("Browser bridge state mutex poisoned"))?;
            let stdin = state.stdin.as_mut().ok_or_else(|| anyhow!("bridge stdin unavailable"))?;
            debug!(request_id = %request_id, session_id = %session_id, cmd = %cmd, payload = %payload, "sending command to browser bridge");
            stdin.write_all(payload.as_bytes())?;
            stdin.write_all(b"\n")?;
            stdin.flush()?;
            Ok(())
        })();

        if let Err(err) = write_result {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&request_id);
            }
            return Err(err);
        }

        let started = Instant::now();
        let response = loop {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&request_id);
                }
                let mut cancel_payload = bridge_cmd("cancel_request");
                cancel_payload["request_id"] = Value::String(request_id.clone());
                cancel_payload["session_id"] = Value::String(session_id.clone());
                if let Ok(payload) = serde_json::to_string(&cancel_payload) {
                    if let Ok(mut state) = self.state.lock() {
                        if let Some(stdin) = state.stdin.as_mut() {
                            let _ = stdin.write_all(payload.as_bytes());
                            let _ = stdin.write_all(b"\n");
                            let _ = stdin.flush();
                        }
                    }
                }
                return Err(anyhow!("workflow execution was cancelled"));
            }

            let remaining = timeout.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&request_id);
                }
                return Err(anyhow!("browser bridge request timed out (request_id={}, session_id={}, cmd={})", request_id, session_id, cmd));
            }

            let wait = if cancellation.is_some() {
                remaining.min(Duration::from_millis(100))
            } else {
                remaining
            };

            match receiver.recv_timeout(wait) {
                Ok(Ok(response)) => break response,
                Ok(Err(message)) => return Err(anyhow!(message)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    if let Ok(mut pending) = self.pending.lock() {
                        pending.remove(&request_id);
                    }
                    return Err(anyhow!("browser bridge request waiter disconnected (request_id={}, session_id={}, cmd={})", request_id, session_id, cmd));
                }
            }
        };

        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(anyhow!("workflow execution was cancelled"));
        }

        if cmd == "get_cookies" {
            debug!(request_id = %request_id, cmd = %cmd, "received browser authentication response");
            if let Some(error) = response.get("error").filter(|error| !error.is_null()) {
                let message = error.to_string().to_ascii_lowercase();
                let reason = if message.contains("unknown session") || message.contains("unknown session_id") {
                    "unknown_session"
                } else if message.contains("context") && message.contains("closed") {
                    "browser_context_closed"
                } else if message.contains("page") && message.contains("closed") {
                    "browser_page_closed"
                } else if message.contains("browser") && message.contains("closed") {
                    "browser_closed"
                } else if message.contains("target closed") {
                    "browser_target_closed"
                } else if message.contains("disconnected") {
                    "browser_disconnected"
                } else if message.contains("timeout") || message.contains("timed out") {
                    "cookie_request_timeout"
                } else if message.contains("invalid url") {
                    "invalid_cookie_url"
                } else if message.contains("protocol error") {
                    "playwright_protocol_error"
                } else {
                    "unclassified_bridge_error"
                };
                warn!(request_id = %request_id, session_id = %session_id, reason, "browser authentication request failed");
                return Err(anyhow!("Browser authentication request failed ({})", reason));
            }
        } else {
            debug!(request_id = %request_id, session_id = %session_id, cmd = %cmd, response = %response, "received response from browser bridge");
        }
        if let Some(err) = response.get("error").and_then(Value::as_str) {
            error!(request_id = %request_id, session_id = %session_id, cmd = %cmd, error = %err, "browser bridge returned error response");
            return Err(anyhow!(err.to_string()));
        }
        Ok(response)
    }

    fn shutdown(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.stdin.take();
            if let Some(mut child) = state.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            state.generation = state.generation.wrapping_add(1);
        }

        Self::fail_pending(&self.pending, "browser bridge terminated by shutdown");

        if let Ok(mut browsers) = self.launched_browsers.lock() {
            for mut browser in browsers.drain(..) {
                let _ = browser.kill();
                let _ = browser.wait();
            }
        }

        if let Ok(mut locks) = self.session_locks.lock() {
            locks.clear();
        }
    }
}

pub fn shutdown_browser_bridge() {
    begin_browser_runtime_shutdown();
    bridge_client().shutdown();
}

fn launch_browser(cfg: &BrowserConfig) -> Result<Child> {
    let executable = resolve_browser_executable(cfg)?;

    let cdp_url = if cfg.cdp_url.trim().is_empty() {
        crate::environment_file::default_browser_cdp_url()?
    } else {
        cfg.cdp_url.clone()
    };
    let user_data_dir = resolve_user_data_dir(&cfg.user_data_dir);
    let host_port = cdp_url
        .trim()
        .strip_prefix("http://")
        .or_else(|| cdp_url.trim().strip_prefix("https://"))
        .unwrap_or(cdp_url.trim())
        .split('/')
        .next()
        .filter(|value| !value.trim().is_empty())
        .context("browser CDP URL is missing host/port")?
        .to_string();
    let port = host_port
        .rsplit(':')
        .next()
        .context("browser CDP URL is missing port")?
        .parse::<u16>()
        .context("browser CDP URL has invalid port")?;
    let launch_url = normalize_browser_url_for_launch(&cfg.target_url);

    info!(executable = %executable, user_data_dir = %user_data_dir.display(), port, launch_url = %launch_url, "launching mdev browser with remote debugging");

    let child = Command::new(&executable)
        .arg(format!("--remote-debugging-port={}", port))
        .arg(format!("--user-data-dir={}", user_data_dir.to_string_lossy()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--new-window")
        .arg(launch_url)
        .spawn()
        .with_context(|| format!("failed to launch mdev browser via {}", executable))?;

    Ok(child)
}

fn bridge_client() -> &'static BridgeClient {
    static CLIENT: OnceLock<BridgeClient> = OnceLock::new();
    CLIENT.get_or_init(BridgeClient::new)
}

fn cdp_reachable(cdp_url: &str) -> bool {
    let raw = cdp_url.trim();
    if raw.is_empty() {
        return false;
    }

    let no_scheme = raw
        .strip_prefix("http://")
        .or_else(|| raw.strip_prefix("https://"))
        .unwrap_or(raw);
    let host_port = no_scheme.split('/').next().unwrap_or(no_scheme);

    match host_port.to_socket_addrs() {
        Ok(mut addrs) => addrs.any(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()),
        Err(_) => false,
    }
}

fn resolve_browser_executable(cfg: &BrowserConfig) -> Result<String> {
    crate::browser_registry::resolve_browser_executable(&cfg.edge_executable)
        .ok_or_else(|| anyhow!("no browser executable configured or discovered"))
}

fn normalize_browser_url_for_launch(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return "https://website.com/".to_string();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    format!("https://{}", trimmed.trim_start_matches('/'))
}

pub fn launch_and_attach(cfg: &mut BrowserConfig) -> Result<String> {
    ensure_browser_runtime_active()?;
    let resolved_bridge_dir = resolve_bridge_dir("");
    info!(cdp_url = %cfg.cdp_url, bridge_dir = %resolved_bridge_dir.display(), target_url = %cfg.target_url, page_url_contains = %cfg.page_url_contains, auto_launch_edge = cfg.auto_launch_edge, "launch_and_attach starting");
    if !cdp_reachable(&cfg.cdp_url) {
        warn!(cdp_url = %cfg.cdp_url, "cdp endpoint not reachable before attach");
        if cfg.auto_launch_edge {
            info!(cdp_url = %cfg.cdp_url, "attempting to launch configured browser with remote debugging");
            let mut browsers = bridge_client().launched_browsers.lock().map_err(|_| anyhow!("Browser process registry unavailable"))?;
            ensure_browser_runtime_active()?;
            let child = launch_browser(cfg)?;
            browsers.push(child);
        }
    }

    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        ensure_browser_runtime_active()?;
        if cdp_reachable(&cfg.cdp_url) {
            info!(cdp_url = %cfg.cdp_url, "cdp endpoint became reachable");
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    if !cdp_reachable(&cfg.cdp_url) {
        return Err(anyhow!("CDP endpoint did not become reachable after browser launch: {}", cfg.cdp_url));
    }

    let mut last_err: Option<anyhow::Error> = None;
    for attempt_index in 0..20 {
        ensure_browser_runtime_active()?;
        let attempt = (|| -> Result<String> {
            debug!(attempt = attempt_index + 1, cdp_url = %cfg.cdp_url, "attempting browser bridge connect_over_cdp");
            let client = bridge_client();
            client.ensure_started()?;
            let mut payload = bridge_cmd("connect_over_cdp");
            payload["cdp_url"] = Value::String(cfg.cdp_url.clone());
            payload["url"] = Value::String(normalize_browser_url_for_launch(&cfg.target_url));
            payload["profile"] = Value::String(if cfg.profile.is_empty() { "auto".to_string() } else { cfg.profile.clone() });
            let page_url_contains = if !cfg.page_url_contains.trim().is_empty() {
                cfg.page_url_contains.trim().to_string()
            } else {
                String::new()
            };
            if !page_url_contains.is_empty() {
                payload["page_url_contains"] = Value::String(page_url_contains);
            }
            if !cfg.session_id.as_deref().unwrap_or("").is_empty() {
                payload["session_id"] = Value::String(cfg.session_id.clone().unwrap_or_default());
            }
            payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());
            let value = client.send_json(payload)?;
            let session_id = value
                .get("session_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("bridge response missing session_id"))?
                .to_string();
            Ok(session_id)
        })();

        match attempt {
            Ok(session_id) => {
                info!(session_id = %session_id, previous_session_id = %cfg.session_id.clone().unwrap_or_default(), attempt = attempt_index + 1, cdp_url = %cfg.cdp_url, target_url = %cfg.target_url, "browser attached successfully");
                cfg.session_id = Some(session_id.clone());
                return Ok(session_id);
            }
            Err(err) => {
                error!(attempt = attempt_index + 1, error = %format!("{:#}", err), "browser attach attempt failed");
                last_err = Some(err);
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    }

    let err = last_err.unwrap_or_else(|| anyhow!("Browser attach failed after retries"));
    error!(error = %format!("{:#}", err), "launch_and_attach exhausted retries");
    Err(err)
}

pub fn list_session_ids() -> Result<Vec<String>> {
    let client = bridge_client();
    client.ensure_started()?;
    let payload = bridge_cmd("list_sessions");
    let value = client.send_json(payload)?;
    let data = value.get("data").cloned().unwrap_or(value);
    Ok(data
        .get("session_ids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect())
}

pub fn open_url(cfg: &mut BrowserConfig, url: &str) -> Result<()> {
    let session_id = cfg.session_id.clone().ok_or_else(|| anyhow!("Browser session missing before open_url"))?;
    let normalized_url = normalize_browser_url_for_launch(url);
    info!(session_id = %session_id, url = %normalized_url, "opening browser url");
    let client = bridge_client();
    client.ensure_started()?;
    let session_lock = client.session_lock(&session_id)?;
    let _session_guard = session_lock.lock().map_err(|_| anyhow!("Browser session mutex poisoned"))?;
    let mut payload = bridge_cmd("open_page");
    payload["session_id"] = Value::String(session_id);
    payload["url"] = Value::String(normalized_url.clone());
    payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());
    client.send_json(payload)?;
    cfg.target_url = normalized_url;
    info!(url = %cfg.target_url, "browser url opened");
    Ok(())
}

pub fn probe(cfg: &mut BrowserConfig) -> Result<BrowserProbeResult> {
    let session_id = cfg.session_id.clone().ok_or_else(|| anyhow!("Browser session missing before probe"))?;
    debug!(session_id = %session_id, "probing browser session");
    let client = bridge_client();
    client.ensure_started()?;
    let session_lock = client.session_lock(&session_id)?;
    let _session_guard = session_lock.lock().map_err(|_| anyhow!("Browser session mutex poisoned"))?;
    let mut payload = bridge_cmd("probe_page");
    payload["session_id"] = Value::String(session_id.clone());
    payload["profile"] = Value::String(if cfg.profile.is_empty() { "auto".to_string() } else { cfg.profile.clone() });
    payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());
    let value = client.send_json(payload)?;
    let data = value.get("data").cloned().unwrap_or(value);
    let probe: BrowserProbeResult = serde_json::from_value(data)?;
    info!(session_id = %session_id, ready = probe.ready, page_open = probe.page_open, chat_input_found = probe.chat_input_found, chat_submit_found = probe.chat_submit_found, url = %probe.url, "browser probe completed");
    Ok(probe)
}

pub fn upload_file(cfg: &mut BrowserConfig, file_path: &std::path::Path) -> Result<()> {
    let client = bridge_client();
    client.ensure_started()?;

    if cfg.session_id.is_none() {
        let session_id = launch_and_attach(cfg)?;
        cfg.session_id = Some(session_id);
    }

    let session_id = cfg.session_id.clone().ok_or_else(|| anyhow!("Browser session missing after connect"))?;
    let session_lock = client.session_lock(&session_id)?;
    let _session_guard = session_lock.lock().map_err(|_| anyhow!("Browser session mutex poisoned"))?;

    let mut payload = bridge_cmd("upload_file");
    payload["session_id"] = Value::String(session_id);
    payload["file_path"] = Value::String(file_path.to_string_lossy().to_string());
    payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());
    let value = client.send_json(payload)?;
    let data = value.get("data").cloned().unwrap_or_else(|| value.clone());

    let ok = value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let ready = data.get("ready").and_then(|v| v.as_bool()).unwrap_or(false);
    let uploaded = data
        .get("uploaded")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if ok && ready {
        return Ok(());
    }

    let upload_name = data
        .get("upload_name")
        .and_then(|v| v.as_str())
        .or_else(|| uploaded)
        .or_else(|| file_path.file_name().and_then(|v| v.to_str()))
        .unwrap_or("unknown");
    Err(anyhow!(
        "Browser bridge upload failed or did not become ready ({})",
        upload_name
    ))
}

pub fn get_session_cookies(cfg: &mut BrowserConfig, urls: &[String]) -> Result<String> {
    if urls.is_empty() {
        return Err(anyhow!("Browser cookie retrieval requires at least one target URL"));
    }

    let session_id = cfg.session_id.clone().ok_or_else(|| anyhow!("Browser session missing before cookie retrieval"))?;
    let client = bridge_client();
    client.ensure_started()?;
    let session_lock = client.session_lock(&session_id)?;
    let _session_guard = session_lock.lock().map_err(|_| anyhow!("Browser session mutex poisoned"))?;

    let mut payload = bridge_cmd("get_cookies");
    payload["session_id"] = Value::String(session_id.clone());
    payload["urls"] = serde_json::to_value(urls)?;
    payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());

    let value = client.send_json(payload)?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        warn!(session_id = %session_id, "browser bridge rejected cookie retrieval");
        return Err(anyhow!("Browser cookie retrieval failed"));
    }
    let data = value.get("data").cloned().unwrap_or(value);

    let cookie_header = data
        .get("cookie_header")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| {
            data.get("cookies")
                .and_then(Value::as_array)
                .map(|cookies| {
                    cookies.iter().filter_map(|cookie| {
                        let name = cookie.get("name").and_then(Value::as_str)?;
                        let value = cookie.get("value").and_then(Value::as_str)?;
                        Some(format!("{}={}", name, value))
                    }).collect::<Vec<_>>().join("; ")
                })
        })
        .unwrap_or_default();

    let names = cookie_header.split(';').filter_map(|cookie| cookie.trim().split_once('=').map(|(name, _)| name.trim())).collect::<Vec<_>>();
    let cookie_count = names.len();
    let has_sso = names.iter().any(|name| name.eq_ignore_ascii_case("MYSAPSSO2"));
    let has_session = names.iter().any(|name| name.to_ascii_uppercase().starts_with("SAP_SESSIONID_"));
    let has_usercontext = names.iter().any(|name| name.eq_ignore_ascii_case("sap-usercontext"));
    info!(session_id = %session_id, cookie_count, has_sso, has_session, has_usercontext, "SAP cookie retrieval completed");
    Ok(cookie_header)
}

pub fn send_chat_and_wait(cfg: &mut BrowserConfig, text: &str) -> Result<InferenceResult> {
    send_chat_and_wait_with_pasted_context(cfg, text, None)
}

pub fn send_chat_and_wait_with_pasted_context(
    cfg: &mut BrowserConfig,
    text: &str,
    pasted_context_text: Option<&str>,
) -> Result<InferenceResult> {
    send_chat_and_wait_with_pasted_context_cancelable(cfg, text, pasted_context_text, None)
}

pub fn send_chat_and_wait_with_pasted_context_cancelable(
    cfg: &mut BrowserConfig,
    text: &str,
    pasted_context_text: Option<&str>,
    cancellation: Option<&CancellationToken>,
) -> Result<InferenceResult> {


    let session_id = cfg.session_id.clone().ok_or_else(|| anyhow!("Browser session missing before send_chat"))?;

    let probe = probe(cfg)?;
    if !probe.ready {
        return Err(anyhow!(
            "Browser page is not chat-ready before send_chat (page_open={}, chat_input_found={}, chat_input_visible={}, url={})",
            probe.page_open,
            probe.chat_input_found,
            probe.chat_input_visible,
            probe.url
        ));
    }

    let client = bridge_client();
    client.ensure_started()?;
    let session_lock = client.session_lock(&session_id)?;
    let _session_guard = session_lock.lock().map_err(|_| anyhow!("Browser session mutex poisoned"))?;

    let mut send_payload = bridge_cmd("send_chat");
    send_payload["session_id"] = Value::String(session_id.clone());
    send_payload["text"] = Value::String(text.to_string());
    if let Some(context_text) = pasted_context_text {
        send_payload["pasted_context_text"] = Value::String(context_text.to_string());
    }
    send_payload["timeout_ms"] = Value::Number(timeout_ms(cfg).into());
    let send_value = client.send_json(send_payload)?;

    let send_data = send_value.get("data").cloned().unwrap_or(send_value);
    let sent = send_data
        .get("sent")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !sent {
        let method = send_data
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        return Err(anyhow!(
            "Browser bridge did not send chat successfully (method={})",
            method
        ));
    }

    let mut read_payload = bridge_cmd("read_response");
    read_payload["session_id"] = Value::String(session_id);
    read_payload["response_selector"] = Value::Null;
    read_payload["timeout_ms"] = Value::Number(cfg.response_timeout_ms.into());
    let read_value = client.send_json_cancelable(read_payload, cancellation)?;

    let read_data = read_value.get("data").cloned().unwrap_or(read_value);
    let text = read_data
        .get("response")
        .and_then(|v| v.as_str())
        .or_else(|| read_data.get("text").and_then(|v| v.as_str()))
        .or_else(|| read_data.get("content").and_then(|v| v.as_str()))
        .or_else(|| read_data.get("message").and_then(|v| v.as_str()))
        .or_else(|| read_data.get("output_text").and_then(|v| v.as_str()))
        .or_else(|| {
            read_data.get("response")
                .and_then(|v| v.as_object())
                .and_then(|obj| obj.get("text"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            read_data.get("message")
                .and_then(|v| v.as_object())
                .and_then(|obj| obj.get("content"))
                .and_then(|v| v.as_str())
        })
        .unwrap_or("")
        .to_string();

    Ok(InferenceResult {
        transport: InferenceTransport::Browser,
        text: json!({
            "ok": true,
            "text": text,
            "send": send_data,
            "read": read_data,
        }).to_string(),
        conversation_id: None,
        browser_session_id: cfg.session_id.clone(),
    })
}

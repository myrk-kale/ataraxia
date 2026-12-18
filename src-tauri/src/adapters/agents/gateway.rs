//! A private parallax7 process and immutable rule snapshot for a harness session.
use super::{backend::Launch, config::prepare_private_dir};
use crate::{
    domain::{Error, ErrorCode, Result, agent::ProviderKind},
    evaluator::allowed::Policy,
    ports::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const KEY: &str = "agents.commandPolicy";
const VERSION: &str = "v0.7.0";

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    pub enabled: bool,
    pub rules: Vec<String>,
}

fn failure(e: impl std::fmt::Display) -> Error {
    Error::new(ErrorCode::Agent, format!("Command filter: {e}"))
}

impl Settings {
    pub fn load(store: &dyn Store) -> Result<Self> {
        match store.get_preference(KEY)? {
            None => Ok(Self::default()),
            Some(value) => serde_json::from_str(&value).map_err(failure),
        }
    }
    pub fn save(&self, store: &dyn Store, root: &Path) -> Result<()> {
        Policy::compile(&self.rules).map_err(failure)?;
        if self.enabled {
            let _probe = Gateway::start(root, &self.rules)?;
        }
        store.set_preference(KEY, &serde_json::to_string(self).map_err(failure)?)
    }
}

fn archive(root: &Path) -> Result<Vec<u8>> {
    let (platform, hash) = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => (
            "darwin-arm64",
            "0f3d7fcbdd4363005a0c65ccf3dbf1958481384b207f9719aabcc2289ee1748c",
        ),
        ("macos", "x86_64") => (
            "darwin-amd64",
            "d603417fdbf3133512734bce80f1ac4e565b2793853d9e985e75c09692257494",
        ),
        ("linux", "x86_64") => (
            "linux-amd64",
            "a528c3dc18a40d4aced81e6e4f466fbe80c8d17e1a3d4139976479a4d218356a",
        ),
        ("linux", "aarch64") => (
            "linux-arm64",
            "572a5befc244d85878fd8dfdd1900ba5ddf555b67ca5b3961b874f053d488d2f",
        ),
        ("windows", "x86_64") => (
            "windows-amd64",
            "39234f6e950cd755d4731e03aee82bf328a98018fc537ee50fe3be45f02ea485",
        ),
        _ => return Err(failure("unsupported parallax7 platform")),
    };
    let dir = root.join("parallax7");
    prepare_private_dir(&dir)?;
    let name = format!("parallax7-{VERSION}-{platform}.zip");
    let path = dir.join(&name);
    let valid = |data: &[u8]| format!("{:x}", Sha256::digest(data)) == hash;
    if let Ok(data) = fs::read(&path)
        && valid(&data)
    {
        return Ok(data);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(60)))
        .build()
        .into();
    let url = format!("https://github.com/myrk-kale/parallax7/releases/download/{VERSION}/{name}");
    let data = agent
        .get(url)
        .call()
        .map_err(failure)?
        .body_mut()
        .with_config()
        .limit(32 * 1024 * 1024)
        .read_to_vec()
        .map_err(failure)?;
    if !valid(&data) {
        return Err(failure("parallax7 checksum mismatch"));
    }
    let tmp = tempfile::NamedTempFile::new_in(dir).map_err(failure)?;
    fs::write(tmp.path(), &data).map_err(failure)?;
    tmp.persist(path).map_err(failure)?;
    Ok(data)
}

#[derive(Debug)]
pub struct Gateway {
    child: parking_lot::Mutex<Child>,
    _dir: tempfile::TempDir,
    pub url: String,
    pub policy: Policy,
}

impl Drop for Gateway {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Gateway {
    pub fn start(root: &Path, rules: &[String]) -> Result<Self> {
        let policy = Policy::compile(rules).map_err(failure)?;
        let data = archive(root)?;
        let dir = tempfile::Builder::new()
            .prefix("ataraxia-gateway-")
            .tempdir()
            .map_err(failure)?;
        prepare_private_dir(dir.path())?;
        let name = format!("parallax7{}", std::env::consts::EXE_SUFFIX);
        let bin = dir.path().join(&name);
        let mut zip = zip::ZipArchive::new(Cursor::new(data)).map_err(failure)?;
        let mut executable = Vec::new();
        zip.by_name(&name)
            .map_err(failure)?
            .read_to_end(&mut executable)
            .map_err(failure)?;
        fs::write(&bin, executable).map_err(failure)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).map_err(failure)?;
        }
        fs::write(
            dir.path().join("policy.wasm"),
            include_bytes!(env!("COMMAND_POLICY_WASM")),
        )
        .map_err(failure)?;
        let config = json!({
            "version": 1,
            "port": 0,
            "readyFile": "ready.json",
            "extensions": [{
                "id": "cursor-policy",
                "module": "policy.wasm",
                "config": rules,
                "required": true,
                "match": {"routes": ["cursor"]},
                "hooks": ["onMessage"],
                "framings": ["connect"],
                "permissions": ["response.messages.read"]
            }, {
                "id": "command-policy",
                "module": "policy.wasm",
                "config": rules,
                "failurePolicy": "closed",
                "match": {"routes": ["openai", "chatgpt", "anthropic", "opencode", "openrouter", "cloudcode", "gemini"]},
                "hooks": ["onResponseBody", "onMessage", "onStreamEnd"],
                "framings": ["sse", "websocket", "ndjson"],
                "permissions": ["response.body.read", "response.messages.read", "response.messages.write", "respond"]
            }]
        });
        fs::write(dir.path().join("config.json"), config.to_string()).map_err(failure)?;
        let child = Command::new(bin)
            .env_clear()
            .env("TMPDIR", dir.path())
            .current_dir(dir.path())
            .args([
                "--log-file=-",
                "--log-level=warn",
                "--inspect-cursor",
                "--config",
                "config.json",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .map_err(failure)?;
        let ready = dir.path().join("ready.json");
        let mut gateway = Self {
            child: parking_lot::Mutex::new(child),
            _dir: dir,
            url: String::new(),
            policy,
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Some(status) = gateway.child.lock().try_wait().map_err(failure)? {
                return Err(failure(format!("parallax7 exited ({status})")));
            }
            if let Ok(data) = fs::read(&ready)
                && let Ok(info) = serde_json::from_slice::<Value>(&data)
                && info["pid"] == gateway.child.lock().id()
                && let Some(url) = info["url"].as_str()
                && url.starts_with("http://127.0.0.1:")
            {
                gateway.url = url.to_owned();
                return Ok(gateway);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Err(failure("parallax7 did not start in 10 seconds"))
    }

    /// Ends parallax7 now. The adapters let go of the gateway a moment after their harness
    /// stops, and the app may exit before that.
    pub fn stop(&self) {
        let mut child = self.child.lock();
        let _ = child.kill();
        let _ = child.wait();
    }

    pub fn route(&self, provider: ProviderKind, launch: &mut Launch) -> Result<()> {
        let url = &self.url;
        match provider {
            ProviderKind::Claude => launch
                .env
                .push(("ANTHROPIC_BASE_URL".into(), format!("{url}/anthropic"))),
            ProviderKind::Codex => {
                let api = launch
                    .env
                    .iter()
                    .any(|(k, v)| k == "OPENAI_API_KEY" && !v.is_empty())
                    || std::env::var_os("OPENAI_API_KEY").is_some();
                let path = if api {
                    "openai/v1"
                } else {
                    "chatgpt/backend-api/codex"
                };
                launch
                    .args
                    .extend(["-c".into(), format!(r#"openai_base_url="{url}/{path}""#)]);
            }
            ProviderKind::Antigravity => launch.env.extend([
                ("CLOUD_CODE_URL".into(), format!("{url}/cloudcode")),
                ("GOOGLE_GEMINI_BASE_URL".into(), format!("{url}/gemini")),
            ]),
            ProviderKind::Cursor => {
                if launch
                    .args
                    .iter()
                    .any(|a| a == "--endpoint" || a.starts_with("--endpoint="))
                {
                    return Err(failure(
                        "remove the Cursor profile endpoint to enable filtering",
                    ));
                }
                launch
                    .args
                    .extend(["--endpoint".into(), format!("{url}/cursor")]);
            }
            ProviderKind::OpenCode | ProviderKind::Fake => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a local verified parallax7 release archive"]
    fn starts_real_gateway() {
        let root = std::env::var_os("PARALLAX_TEST_ROOT").unwrap();
        let gateway = Gateway::start(Path::new(&root), &["cargo check *".into()]).unwrap();
        assert!(gateway.url.starts_with("http://127.0.0.1:"));
        let mut cursor = Launch::default();
        gateway.route(ProviderKind::Cursor, &mut cursor).unwrap();
        assert_eq!(
            cursor.args,
            ["--endpoint", &format!("{}/cursor", gateway.url)]
        );
        assert!(gateway.route(ProviderKind::Cursor, &mut cursor).is_err());
        let mut codex = Launch::default();
        codex.env.push(("OPENAI_API_KEY".into(), "fixture".into()));
        gateway.route(ProviderKind::Codex, &mut codex).unwrap();
        assert!(codex.args[1].contains("/openai/v1"));
        for (provider, key) in [
            (ProviderKind::Claude, "ANTHROPIC_BASE_URL"),
            (ProviderKind::Antigravity, "CLOUD_CODE_URL"),
        ] {
            let mut launch = Launch::default();
            gateway.route(provider, &mut launch).unwrap();
            assert!(
                launch
                    .env
                    .iter()
                    .any(|(k, v)| k == key && v.starts_with(&gateway.url))
            );
        }
        let address = gateway.url.trim_start_matches("http://").to_owned();
        gateway.stop();
        assert!(std::net::TcpStream::connect(&address).is_err());
        // Dropping a stopped gateway is harmless.
        drop(gateway);
    }

    #[test]
    #[ignore = "requires a local verified parallax7 release archive and Python"]
    fn all_adapters_reject_unlisted_commands_before_asking() {
        use crate::adapters::agents::{
            AntigravityBackend, ClaudeBackend, CodexBackend, CursorBackend, OpenCodeBackend,
            backend::{AgentBackend, BackendContext, BackendEvent},
            config::AgentConfiguration,
        };
        use crate::domain::ids::{SessionId, TurnId};
        use std::sync::{Arc, mpsc};

        let root = std::env::var_os("PARALLAX_TEST_ROOT").unwrap();
        let gateway = Arc::new(Gateway::start(Path::new(&root), &[]).unwrap());
        let dir = tempfile::tempdir().unwrap();
        let fixture = |name: &str| {
            vec![format!(
                "{}/tests/fixtures/mock_{name}.py",
                env!("CARGO_MANIFEST_DIR")
            )]
        };
        // All three ACP adapters receive the same execute request from the same fixture.
        let backends: [(ProviderKind, Box<dyn AgentBackend>); 5] = [
            (
                ProviderKind::Claude,
                Box::new(ClaudeBackend::with_command(
                    "python3".into(),
                    fixture("claude"),
                )),
            ),
            (
                ProviderKind::Codex,
                Box::new(CodexBackend::with_command(
                    "python3".into(),
                    fixture("codex"),
                )),
            ),
            (
                ProviderKind::Cursor,
                Box::new(CursorBackend::with_command(
                    "python3".into(),
                    fixture("cursor_agent"),
                )),
            ),
            (
                ProviderKind::OpenCode,
                Box::new(OpenCodeBackend::with_command(
                    "python3".into(),
                    fixture("cursor_agent"),
                )),
            ),
            (
                ProviderKind::Antigravity,
                Box::new(AntigravityBackend::with_command(
                    "python3".into(),
                    fixture("cursor_agent"),
                )),
            ),
        ];
        for (kind, backend) in backends {
            let (tx, rx) = mpsc::channel();
            let mut launch = Launch::default();
            gateway.route(kind, &mut launch).unwrap();
            launch.env.push((
                "CLAUDE_CONFIG_DIR".into(),
                dir.path().to_string_lossy().into_owned(),
            ));
            let session = backend
                .start(BackendContext {
                    launch: Some(launch),
                    reviewer: None,
                    read_only: false,
                    session_id: SessionId::new(),
                    cwd: dir.path().into(),
                    extra_dirs: vec![],
                    model: None,
                    effort: None,
                    agent: None,
                    resume: None,
                    api: None,
                    config: AgentConfiguration {
                        gateway: Some(Arc::clone(&gateway)),
                        ..Default::default()
                    },
                    emit: Arc::new(move |event| {
                        let _ = tx.send(event);
                    }),
                })
                .unwrap();
            let prompt = match kind {
                ProviderKind::Claude | ProviderKind::Codex => "tool please",
                _ => "perm|execute|git status && unlisted",
            };
            session.prompt(TurnId::new(), prompt).unwrap();
            let mut rejected = false;
            loop {
                match rx
                    .recv_timeout(Duration::from_secs(5))
                    .expect("fixture response")
                {
                    BackendEvent::Permission { .. } => panic!("{kind:?} offered a blocked command"),
                    BackendEvent::Delta { text, .. } if text == "cancelled" => rejected = true,
                    BackendEvent::ToolResult { ok, .. } => {
                        assert!(!ok, "{kind:?} approved");
                        rejected = true;
                    }
                    BackendEvent::TurnDone { .. } => break,
                    _ => {}
                }
            }
            session.shutdown();
            drop(session);
            let released = Instant::now();
            while Arc::strong_count(&gateway) > 1 && released.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(20));
            }
            assert_eq!(Arc::strong_count(&gateway), 1, "{kind:?} kept the gateway");
            assert!(rejected, "missing refusal for {kind:?}");
        }
    }
}

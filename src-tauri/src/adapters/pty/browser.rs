//! Open web links from a macOS PTY without granting the shell LaunchServices access.
//! The session waiter owns the socket and removes the helpers when the shell exits.

use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::{UnixListener, UnixStream};
use std::time::{Duration, Instant};

use portable_pty::CommandBuilder;
use tempfile::TempDir;
use url::Url;
use uuid::Uuid;

const OPEN: &str = r#"#!/bin/sh
if [ "$1" = -- ]; then shift; fi
if [ "$#" = 1 ]; then
    reply=$(printf '%s\n%s\0' "$ATARAXIA_BROWSER_TOKEN" "$1" | /usr/bin/nc -w 5 -U "$ATARAXIA_BROWSER_SOCKET")
    [ "$reply" = ok ] && exit 0
fi
echo 'The workspace terminal can only open one HTTP or HTTPS link.' >&2
exit 1
"#;

pub(super) struct TerminalBrowser {
    dir: TempDir,
    listener: UnixListener,
    token: String,
}

impl TerminalBrowser {
    pub(super) fn new() -> io::Result<Self> {
        // Keep the socket path below macOS's sockaddr_un limit even with a long TMPDIR.
        let dir = tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in("/private/tmp")?;
        let listener = UnixListener::bind(dir.path().join("socket"))?;
        listener.set_nonblocking(true)?;
        let open = dir.path().join("open");
        fs::write(&open, OPEN)?;
        fs::set_permissions(&open, fs::Permissions::from_mode(0o700))?;
        // MSAL invokes msedge by name after .NET's absolute /usr/bin/open fails.
        symlink("open", dir.path().join("msedge"))?;
        Ok(Self {
            dir,
            listener,
            token: Uuid::new_v4().to_string(),
        })
    }

    pub(super) fn configure(&self, mut cmd: CommandBuilder) -> CommandBuilder {
        let dir = self.dir.path();
        let path = cmd.get_env("PATH").unwrap_or_default().to_string_lossy();
        cmd.env("PATH", format!("{}:{path}", dir.display()));
        cmd.env("BROWSER", dir.join("open"));
        cmd.env("ATARAXIA_BROWSER_SOCKET", dir.join("socket"));
        cmd.env("ATARAXIA_BROWSER_TOKEN", &self.token);
        cmd
    }

    pub(super) fn serve_one(&self, open: impl FnOnce(&str) -> bool) {
        let Ok((mut stream, _)) = self.listener.accept() else {
            return;
        };
        let Some(url) = self.request(&mut stream) else {
            return;
        };
        if open(url.as_str()) {
            let _ = stream.write_all(b"ok");
        }
    }

    fn request(&self, stream: &mut UnixStream) -> Option<Url> {
        // Bound the time spent away from checking the child, even on a partial request.
        let deadline = Instant::now() + Duration::from_millis(200);
        let mut bytes = [0; 32 * 1024];
        let mut used = 0;
        loop {
            stream
                .set_read_timeout(Some(deadline.checked_duration_since(Instant::now())?))
                .ok()?;
            let n = stream.read(&mut bytes[used..]).ok()?;
            if n == 0 {
                return None;
            }
            used += n;
            if bytes[used - 1] == 0 {
                break;
            }
        }
        let (token, raw) = std::str::from_utf8(&bytes[..used - 1])
            .ok()?
            .split_once('\n')?;
        if token != self.token || raw.chars().any(char::is_control) {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        (matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none())
        .then_some(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::thread;

    #[test]
    fn shell_forwards_web_links_only_and_preserves_oauth_parameters() {
        let browser = TerminalBrowser::new().unwrap();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.env_clear();
        cmd.env("PATH", "/usr/bin:/bin");
        let cmd = browser.configure(cmd);
        let mut shell = Command::new("/bin/sh");
        shell.env_clear();
        for key in [
            "PATH",
            "BROWSER",
            "ATARAXIA_BROWSER_SOCKET",
            "ATARAXIA_BROWSER_TOKEN",
        ] {
            shell.env(key, cmd.get_env(key).unwrap());
        }
        let url =
            "https://example.org/login?redirect_uri=http%3A%2F%2Flocalhost%3A8080&state=a%2Bb#ok";
        let mut child = shell
            .args([
                "-ec",
                r#"
            "$BROWSER" "$1"
            open -- http://localhost:3000/
            msedge "$1"
            open file:///tmp/run.command && exit 1
            open 'custom://launch' && exit 1
            open -a Terminal && exit 1
            open https://example.org/ https://example.com/ && exit 1
            open https://user:secret@example.org/ && exit 1
            ATARAXIA_BROWSER_TOKEN=wrong open "$1" && exit 1
            exit 0
        "#,
                "sh",
                url,
            ])
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let mut opened = Vec::new();
        loop {
            browser.serve_one(|url| {
                opened.push(url.to_owned());
                true
            });
            if let Some(status) = child.try_wait().unwrap() {
                assert!(status.success());
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(opened, [url, "http://localhost:3000/", url]);
    }
}

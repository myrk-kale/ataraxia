//! Shell commands that wait in the terminal: watchers (`gh run watch`, `tail -f`, `--watch`) and
//! polling loops (`while ...; do sleep 30; done`). A foreground watcher holds the turn until the
//! tool times out, the chat looks stuck, and nothing resumes the agent if the process dies. Waiting
//! goes through a monitor, which runs outside the turn and always wakes the chat that made it.
//!
//! The patterns live here, once, whatever the agent: the same function judges a command from
//! Claude, Codex, OpenCode, Cursor or any other.

/// Put anywhere in a command (a comment is enough: `# ataraxia:allow-watch`) to let it through,
/// for the rare watcher that is really wanted (the developer asked for it, or a false positive).
pub const ALLOW_MARKER: &str = "ataraxia:allow-watch";

/// What was recognised in a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Watcher {
    /// Short name of the pattern, as the refusal says it: "gh watch", "tail -f".
    pub what: &'static str,
}

/// The text an agent is given when a command is refused: what it was, and what to use instead.
pub fn refusal(watcher: Watcher) -> String {
    format!(
        "Refused: `{}` waits in the terminal, which holds the turn and is lost if the process dies. Register a monitor instead (the `monitor_add` tool of the `ataraxia` MCP server; `schedule.md` in the Ataraxia guide says how): Ataraxia runs it outside your turn and always sends you a message when it ends, whatever the reason. If the developer asked for this exact command, add `# {ALLOW_MARKER}` to it.",
        watcher.what
    )
}

/// Whether `command` waits in the terminal, and how.
pub fn watcher_in(command: &str) -> Option<Watcher> {
    if command.contains(ALLOW_MARKER) {
        return None;
    }
    scan(command, 0)
}

/// How deep `bash -c '...'` is followed.
const MAX_DEPTH: usize = 3;

fn scan(command: &str, depth: usize) -> Option<Watcher> {
    let mut loops = false;
    let mut sleeps = false;
    for segment in segments(command) {
        let words = words(&segment);
        let words = skip_prefix(&words);
        let Some(first) = words.first().map(|word| base_name(word)) else {
            continue;
        };
        // `bash -c "..."`: the command is inside.
        if depth < MAX_DEPTH
            && matches!(first, "bash" | "sh" | "zsh" | "dash" | "fish")
            && let Some(index) = words.iter().position(|word| {
                word.starts_with('-') && !word.starts_with("--") && word.contains('c')
            })
            && let Some(inner) = words.get(index + 1)
            && let Some(found) = scan(inner, depth + 1)
        {
            return Some(found);
        }
        if let Some(found) = single(first, &words) {
            return Some(found);
        }
        match first {
            "while" | "until" | "for" => loops = true,
            _ => {}
        }
        let head = if matches!(first, "do" | "then" | "else") {
            words.get(1).map(|word| base_name(word))
        } else {
            Some(first)
        };
        if head == Some("sleep") {
            sleeps = true;
        }
    }
    (loops && sleeps).then_some(Watcher {
        what: "a polling loop (while/until/for with sleep)",
    })
}

/// One simple command: is it a watcher by itself?
fn single(first: &str, words: &[String]) -> Option<Watcher> {
    let rest = &words[1..];
    let has = |flag: &str| rest.iter().any(|word| word == flag);
    match first {
        "watch" => Some(Watcher { what: "watch" }),
        "fswatch" | "inotifywait" | "nodemon" | "watchexec" | "entr" => Some(Watcher {
            what: "a file watcher",
        }),
        "tail" if rest.iter().any(|word| follows(word)) => Some(Watcher { what: "tail -f" }),
        "journalctl" if rest.iter().any(|word| follows(word)) => Some(Watcher {
            what: "journalctl -f",
        }),
        "gh" if has("watch") || rest.iter().any(|word| is_watch_flag(word)) => {
            Some(Watcher { what: "gh watch" })
        }
        "cargo" if rest.first().map(String::as_str) == Some("watch") => Some(Watcher {
            what: "cargo watch",
        }),
        "docker" | "kubectl" | "podman" | "stern"
            if has("logs") && rest.iter().any(|word| follows(word)) =>
        {
            Some(Watcher { what: "logs -f" })
        }
        "kubectl" if has("-w") || rest.iter().any(|word| is_watch_flag(word)) => Some(Watcher {
            what: "kubectl --watch",
        }),
        // Commands that only look for or print the word are not watching anything.
        "grep" | "egrep" | "fgrep" | "rg" | "ag" | "echo" | "printf" | "man" | "git" => None,
        _ if rest.iter().any(|word| is_watch_flag(word)) => Some(Watcher { what: "--watch" }),
        _ => None,
    }
}

fn is_watch_flag(word: &str) -> bool {
    word == "--watch" || word.starts_with("--watch=")
}

/// `-f`, `-F`, `-fn50`, `--follow`, `--follow=name`: the flags that keep a command reading.
fn follows(word: &str) -> bool {
    if let Some(long) = word.strip_prefix("--") {
        return long == "follow" || long.starts_with("follow=");
    }
    word.strip_prefix('-')
        .is_some_and(|group| group.chars().any(|ch| ch == 'f' || ch == 'F'))
}

/// Leading words that only wrap the real command.
fn skip_prefix(words: &[String]) -> Vec<String> {
    let mut index = 0;
    while let Some(word) = words.get(index) {
        let name = base_name(word);
        let assignment = word.contains('=') && !word.starts_with('-') && !word.starts_with('=');
        if assignment
            || matches!(
                name,
                "sudo" | "time" | "nohup" | "exec" | "command" | "env" | "nice" | "stdbuf"
            )
        {
            index += 1;
        } else if name == "timeout" {
            // `timeout 300 cmd`: the duration goes too.
            index += 2;
        } else {
            break;
        }
    }
    words.get(index..).unwrap_or_default().to_vec()
}

fn base_name(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or(word)
}

/// The parts of a command that run one after another or side by side, split on `; && || | &` and
/// newlines outside quotes.
fn segments(command: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(open) => {
                current.push(ch);
                if ch == open {
                    quote = None;
                } else if ch == '\\' && open == '"' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                }
            }
            None => match ch {
                '\'' | '"' => {
                    quote = Some(ch);
                    current.push(ch);
                }
                '#' if current.is_empty() || current.ends_with(char::is_whitespace) => {
                    // A comment runs to the end of the line.
                    for next in chars.by_ref() {
                        if next == '\n' {
                            break;
                        }
                    }
                    parts.push(std::mem::take(&mut current));
                }
                ';' | '&' | '|' | '\n' | '(' | ')' | '{' | '}' => {
                    parts.push(std::mem::take(&mut current));
                }
                _ => current.push(ch),
            },
        }
    }
    parts.push(current);
    parts
}

/// The words of one segment, quotes removed.
fn words(segment: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut started = false;
    for ch in segment.chars() {
        match quote {
            Some(open) if ch == open => quote = None,
            Some(_) => current.push(ch),
            None => match ch {
                '\'' | '"' => {
                    quote = Some(ch);
                    started = true;
                }
                ch if ch.is_whitespace() => {
                    if started || !current.is_empty() {
                        words.push(std::mem::take(&mut current));
                        started = false;
                    }
                }
                _ => current.push(ch),
            },
        }
    }
    if started || !current.is_empty() {
        words.push(current);
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    fn what(command: &str) -> Option<&'static str> {
        watcher_in(command).map(|watcher| watcher.what)
    }

    #[test]
    fn the_usual_terminal_watchers_are_recognised() {
        for command in [
            "gh run watch 123 --exit-status",
            "gh pr checks 42 --watch",
            "gh run watch",
            "watch -n 5 gh run list",
            "tail -f build.log",
            "tail -F /var/log/app.log",
            "tail -fn 50 out.txt",
            "tail --follow=name out.txt",
            "npm test -- --watch",
            "pnpm vitest --watch",
            "cargo watch -x test",
            "docker logs -f web",
            "docker compose logs --follow",
            "kubectl get pods -w",
            "journalctl -u app -f",
            "fswatch -o src",
            "sudo timeout 600 gh run watch",
            "CI=1 gh run watch",
            "bash -c 'gh run watch 9'",
            "cd app && gh pr checks --watch",
            "gh pr view 1; tail -f x.log",
        ] {
            assert!(watcher_in(command).is_some(), "{command}");
        }
    }

    #[test]
    fn a_polling_loop_is_recognised() {
        assert!(what("while true; do gh run view 1 --json status; sleep 30; done").is_some());
        assert!(what("until [ -f done.txt ]; do sleep 5; done").is_some());
        assert!(what("for i in 1 2 3; do curl -s localhost; sleep 2; done").is_some());
        assert!(what("while ! pgrep -f build; do\n  sleep 1\ndone").is_some());
    }

    #[test]
    fn ordinary_commands_are_not_refused() {
        for command in [
            "gh run view 123 --json status,conclusion",
            "gh pr checks 42",
            "git log --follow src/main.rs",
            "tail -n 50 build.log",
            "tail -c 100 build.log",
            "cat watch.txt",
            "echo 'tail -f build.log'",
            "echo \"gh run watch\"",
            "grep -rn \"--watch\" docs",
            "sleep 2 && echo ok",
            "for f in *.rs; do rustfmt $f; done",
            "while read line; do echo $line; done < file.txt",
            "cargo test --lib",
            "docker logs web",
            "kubectl get pods",
        ] {
            assert_eq!(what(command), None, "{command}");
        }
    }

    #[test]
    fn the_escape_marker_lets_a_command_through() {
        assert_eq!(what("tail -f build.log # ataraxia:allow-watch"), None);
        assert_eq!(what("gh run watch 1 # ataraxia:allow-watch"), None);
    }

    #[test]
    fn the_refusal_names_the_monitor_and_the_way_out() {
        let text = refusal(watcher_in("tail -f x").unwrap());
        assert!(text.contains("monitor"));
        assert!(text.contains("monitor_add"));
        assert!(text.contains(ALLOW_MARKER));
    }
}

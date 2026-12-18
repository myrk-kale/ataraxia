//! Shared by the desktop permission handlers and the parallax7 guest.
use super::shell;

pub const DEFAULTS: &[&str] = &[
    "pwd",
    "whoami",
    "ls *",
    "cat *",
    "head *",
    "tail *",
    "wc *",
    "grep *",
    "rg *",
    "git status *",
    "git diff *",
    "git log *",
    "git show *",
    "git ls-files *",
    "git rev-parse *",
];

fn tool_name(name: &str) -> String {
    name.rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub fn is_shell_tool(name: &str) -> bool {
    matches!(
        tool_name(name).as_str(),
        "bash"
            | "shell"
            | "shell_command"
            | "exec_command"
            | "execute"
            | "run_command"
            | "runshellcommand"
            | "run_shell_command"
            | "local_shell"
            | "terminal"
            | "execute_command"
            | "run_terminal_cmd"
    )
}

// Interactive input has no independent command boundary. PowerShell needs its own grammar.
pub fn unsupported_tool(name: &str) -> bool {
    matches!(
        tool_name(name).as_str(),
        "powershell" | "pwsh" | "write_stdin" | "send_command_input"
    )
}

#[derive(Debug, Clone, Default)]
pub struct Policy {
    rules: Vec<(Vec<String>, bool)>,
}

impl Policy {
    pub fn compile(lines: &[String]) -> Result<Self, String> {
        if lines.len() > 256 {
            return Err("Use at most 256 command rules.".into());
        }
        let mut rules = Vec::new();
        for line in lines {
            let mut words: Vec<_> = line.split_whitespace().map(str::to_owned).collect();
            let prefix = words.last().is_some_and(|s| s == "*");
            if prefix {
                words.pop();
            }
            if words.is_empty()
                || line.len() > 512
                || words.iter().any(|s| {
                    !s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || "-_./:@=+".contains(c))
                })
            {
                return Err(format!(
                    "Invalid rule: {line}. Use literal words and an optional trailing *."
                ));
            }
            rules.push((words, prefix));
        }
        Ok(Self { rules })
    }

    pub fn permits_input(&self, input: &serde_json::Value) -> bool {
        let Some(fields) = input.as_object() else {
            return false;
        };
        let mut command = None;
        for (key, value) in fields {
            match key.as_str() {
                "cmd" | "command" | "CommandLine" | "commandLine" | "command_line" | "script" => {
                    if command.replace(value).is_some() {
                        return false;
                    }
                }
                "shell" | "env" | "environment" | "executable" | "interpreter" | "stdin"
                    if !value.is_null() =>
                {
                    return false;
                }
                "run_in_background" | "runInBackground" if value != false => return false,
                _ => {}
            }
        }
        command
            .and_then(|v| v.as_str())
            .is_some_and(|s| self.permits(s))
    }

    pub fn permits(&self, source: &str) -> bool {
        self.check(source).is_ok()
    }

    pub fn check(&self, source: &str) -> Result<Vec<String>, String> {
        if source.len() > 65536 {
            return Err("Command exceeds 64 KiB.".into());
        }
        if source
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            || source.contains([
                '$', '`', '{', '}', '(', ')', '<', '>', '\0', '\r', '#', '~', '\\', '!',
            ])
        {
            return Err("Unsupported shell syntax, expansion or redirection.".into());
        }
        let parsed = shell::parse_strict(source);
        if parsed.complex || parsed.commands.is_empty() {
            return Err("Cannot resolve the full command.".into());
        }
        let mut matched = Vec::new();
        for cmd in &parsed.commands {
            if cmd.background
                || !cmd.assignments.is_empty()
                || !cmd.redirects.is_empty()
                || cmd.words.iter().any(|w| w.dynamic)
            {
                return Err("Dynamic words, assignments and background jobs are blocked.".into());
            }
            let argv: Vec<_> = cmd.words.iter().map(|w| w.text.as_str()).collect();
            let Some((&program, args)) = argv.split_first() else {
                return Err("Missing program.".into());
            };
            if matches!(program, "bash" | "sh" | "/bin/sh" | "/bin/bash") {
                // The reader appends all commands in the script to parsed.commands.
                if !matches!(args, ["-c", script] if !script.trim().is_empty() && !script.contains(['*','?','[']))
                {
                    return Err("Only literal shell scripts with -c can be inspected.".into());
                }
                continue;
            }
            if let Some((words, prefix)) = self.rules.iter().find(|(words, prefix)| {
                (argv.len() == words.len() || (*prefix && argv.len() > words.len()))
                    && argv.iter().zip(words).all(|(a, b)| *a == b)
            }) {
                let suffix = if *prefix { " *" } else { "" };
                matched.push(format!("{}{suffix}", words.join(" ")));
            } else if let Some(rule) = default_rule(&argv) {
                matched.push(rule);
            } else {
                return Err(format!("No rule permits {program} with these arguments."));
            }
        }
        if matched.is_empty() {
            return Err("No executable command.".into());
        }
        Ok(matched)
    }
}

fn default_rule(argv: &[&str]) -> Option<String> {
    if argv.first()?.contains(char::is_whitespace) {
        return None;
    }
    let name = match argv {
        ["git", sub, ..] => format!("git {sub} *"),
        [name] if DEFAULTS.contains(name) => name.to_string(),
        [name, ..] => format!("{name} *"),
        _ => return None,
    };
    (DEFAULTS.contains(&name.as_str()) && default_arguments(argv)).then_some(name)
}

fn default_arguments(argv: &[&str]) -> bool {
    if argv.iter().skip(1).any(|arg| {
        let lower = arg.to_ascii_lowercase();
        lower.split(['/', '=', ':']).any(|part| {
            matches!(
                part,
                ".." | ".ssh"
                    | ".aws"
                    | ".gnupg"
                    | ".config"
                    | ".netrc"
                    | ".npmrc"
                    | ".git-credentials"
            ) || part.starts_with(".env")
        }) || arg.starts_with('/')
            || arg.contains("=/")
            || arg.contains(":/")
            || (arg.starts_with('-') && arg.contains('/'))
    }) {
        return false;
    }
    match argv {
        ["git", _, args @ ..] => args.iter().all(|a| {
            !a.starts_with('-')
                || matches!(
                    *a,
                    "--" | "--short"
                        | "--branch"
                        | "--porcelain"
                        | "-s"
                        | "-sb"
                        | "-b"
                        | "--stat"
                        | "--name-only"
                        | "--name-status"
                        | "--cached"
                        | "--staged"
                        | "--oneline"
                        | "--graph"
                        | "--all"
                        | "--decorate"
                        | "--check"
                        | "--show-toplevel"
                        | "--abbrev-ref"
                        | "-p"
                        | "-n"
                        | "-z"
                        | "--no-color"
                        | "--no-ext-diff"
                )
                || a.strip_prefix('-')
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        }),
        ["rg" | "grep", args @ ..] => args.iter().all(|arg| {
            !arg.starts_with('-')
                || matches!(
                    *arg,
                    "-" | "--"
                        | "--files"
                        | "--hidden"
                        | "--no-ignore"
                        | "--no-config"
                        | "--line-number"
                        | "--files-with-matches"
                        | "--files-without-match"
                        | "--fixed-strings"
                        | "--ignore-case"
                        | "--smart-case"
                        | "--count"
                        | "--no-heading"
                        | "--heading"
                        | "--no-filename"
                        | "--with-filename"
                        | "--word-regexp"
                        | "--only-matching"
                        | "--glob"
                        | "--type"
                        | "--context"
                        | "--after-context"
                        | "--before-context"
                        | "--max-count"
                        | "--json"
                        | "--color=never"
                        | "--stats"
                        | "--version"
                )
                || arg.strip_prefix('-').is_some_and(|opts| {
                    opts.chars()
                        .all(|c| "niwvrFlLcosSqHEhIABC0123456789".contains(c))
                })
                || matches!(*arg, "-g" | "-e" | "-m" | "-t" | "-T")
        }),
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_local_command_field_has_one_unambiguous_value() {
        use serde_json::json;
        let policy = Policy::default();
        for key in [
            "command",
            "cmd",
            "CommandLine",
            "commandLine",
            "command_line",
            "script",
        ] {
            assert!(policy.permits_input(&json!({(key):"pwd"})));
            assert!(!policy.permits_input(&json!({(key):"unlisted"})));
            for extra in [
                "env",
                "stdin",
                "shell",
                "environment",
                "interpreter",
                "executable",
                "run_in_background",
            ] {
                assert!(!policy.permits_input(&json!({(key):"pwd",(extra):true})));
            }
            for other in ["cmd", "command", "script"] {
                if other != key {
                    assert!(!policy.permits_input(&json!({(key):"pwd",(other):"whoami"})));
                }
            }
        }
    }

    #[test]
    fn strict_syntax_is_recursive_and_preserves_quoted_data() {
        let p = Policy::default();
        for text in [
            "ls [ab]",
            "sh -c 'pwd |'",
            "pwd &&",
            "pwd ;; ls",
            "pwd &",
            "pwd | | ls",
            "cat .SSH/config",
            "ls \u{7}",
        ] {
            assert!(!p.permits(text), "{text}");
        }
        for text in [
            "rg '[ab]' src",
            "rg 'x && y' src",
            "sh -c 'pwd && whoami'",
            "git status --short",
        ] {
            assert!(p.permits(text), "{text}");
        }
    }

    #[test]
    fn boundaries() {
        let p = Policy::compile(&["cargo check *".into(), "npm test".into()]).unwrap();
        for ok in [
            "git status && git log --oneline -10",
            "cat README.md | head",
            "bash -c 'git status'",
            "cargo check --locked",
            "npm test",
            "rg 'a|b' src",
        ] {
            assert!(p.permits(ok), "{ok}");
        }
        for bad in [
            "",
            "git",
            "./git status",
            "'git status' --output=x",
            "git status && rm x",
            "git diff --output=x",
            "rg --pre=sh x",
            "cargo checkmate",
            "npm 'test extra'",
            "npm test x",
            "cat x >y",
            "ls $(pwd)",
            "sh -c 'rm x'",
            "bash -c 'cat x > y'",
            "PATH=x ls",
            "ls &",
            "cat ../secret",
            "git status\npython x",
            "echo $x",
            "ls *",
        ] {
            assert!(!p.permits(bad), "{bad}");
        }
        for bad in ["*", "git* status", "git * foo", "git status; ls", ""] {
            assert!(Policy::compile(&[bad.into()]).is_err());
        }
    }
}

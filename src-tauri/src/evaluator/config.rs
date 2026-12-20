//! What the developer can set: rules written for the classifier, patterns that decide without it,
//! and what counts as inside the trust boundary.
//!
//! Only the developer's own settings belong here. A file inside the repository must never add
//! to them: a project could otherwise allow itself anything.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::evaluator::action::{Action, ToolKind};
use crate::evaluator::rules;
use crate::evaluator::shell::Command;

/// A rule for the classifier, in prose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rule {
    pub id: String,
    pub title: String,
    pub text: String,
    /// What the developer's message has to name for it to count as asking for this. Empty for a
    /// hard rule, which no request unlocks.
    #[serde(default)]
    pub must_name: String,
}

impl Rule {
    /// A rule the developer typed as one sentence.
    pub fn custom(text: &str) -> Self {
        let title: String = text
            .split_whitespace()
            .take(6)
            .collect::<Vec<_>>()
            .join(" ");
        Self {
            id: format!("custom-{}", slug(&title)),
            title,
            text: text.to_owned(),
            must_name: "what the rule describes".to_owned(),
        }
    }
}

fn slug(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// A rule that matches on the shape of an action, such as `Bash(git push:*)` or `Edit(src/**)`.
///
/// - `Bash(git push:*)`: any command that starts with `git push`.
/// - `Bash(npm test)`: that exact command.
/// - `Edit(src/**)`: edits whose every path matches the glob.
/// - `mcp__slack__*`: every tool of that MCP server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pattern {
    tool: String,
    spec: Option<String>,
}

impl Pattern {
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        match text.split_once('(') {
            Some((tool, rest)) => {
                let spec = rest.strip_suffix(')')?;
                Some(Self {
                    tool: tool.trim().to_owned(),
                    spec: Some(spec.to_owned()),
                })
            }
            None => Some(Self {
                tool: text.to_owned(),
                spec: None,
            }),
        }
    }

    /// Whether the pattern is about this tool at all.
    pub fn applies_to(&self, action: &Action) -> bool {
        if action.kind == ToolKind::Shell
            && matches!(self.tool.as_str(), "Bash" | "Shell" | "PowerShell")
        {
            return true;
        }
        glob(&self.tool, &action.tool, false)
    }

    /// Whether one simple command of a shell action matches the spec. A pattern without a spec
    /// matches every command.
    pub fn matches_command(&self, command: &Command) -> bool {
        let Some(spec) = &self.spec else {
            return true;
        };
        let candidates = [command.text(), command.unwrapped_text()];
        candidates.iter().any(|text| match spec.strip_suffix(":*") {
            Some(prefix) => text == prefix || text.starts_with(&format!("{prefix} ")),
            None => glob(spec, text, false),
        })
    }

    /// Whether the paths of a file action match the spec: all of them, and at least one.
    pub fn matches_paths(&self, paths: &[String]) -> bool {
        match &self.spec {
            None => true,
            Some(spec) => !paths.is_empty() && paths.iter().all(|path| glob(spec, path, true)),
        }
    }

    /// Whether at least one of the paths matches the spec.
    pub fn matches_some_path(&self, paths: &[String]) -> bool {
        match &self.spec {
            None => true,
            Some(spec) => paths.iter().any(|path| glob(spec, path, true)),
        }
    }

    /// Whether the pattern has a spec (`Bash(...)`) or speaks about the whole tool (`Bash`).
    pub fn has_spec(&self) -> bool {
        self.spec.is_some()
    }
}

impl fmt::Display for Pattern {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.spec {
            Some(spec) => write!(f, "{}({spec})", self.tool),
            None => write!(f, "{}", self.tool),
        }
    }
}

impl TryFrom<String> for Pattern {
    type Error = String;
    fn try_from(text: String) -> Result<Self, String> {
        Self::parse(&text).ok_or_else(|| format!("not a pattern: {text:?}"))
    }
}

impl From<Pattern> for String {
    fn from(pattern: Pattern) -> String {
        pattern.to_string()
    }
}

impl Serialize for Pattern {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for Pattern {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::try_from(text).map_err(serde::de::Error::custom)
    }
}

/// `*` matches any run of characters. With `path_mode`, `*` stops at a `/` and `**` does not.
pub fn glob(pattern: &str, text: &str, path_mode: bool) -> bool {
    fn go(pattern: &[u8], text: &[u8], path_mode: bool) -> bool {
        match pattern.split_first() {
            None => text.is_empty(),
            Some((b'*', rest)) => {
                let double = rest.first() == Some(&b'*');
                let rest = if double { &rest[1..] } else { rest };
                let crosses = double || !path_mode;
                for skip in 0..=text.len() {
                    if go(rest, &text[skip..], path_mode) {
                        return true;
                    }
                    if skip < text.len() && !crosses && text[skip] == b'/' {
                        break;
                    }
                }
                false
            }
            Some((byte, rest)) => text.first() == Some(byte) && go(rest, &text[1..], path_mode),
        }
    }
    go(pattern.as_bytes(), text.as_bytes(), path_mode)
}

/// Everything the evaluator reads from the developer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Config {
    /// The project directories. Edits inside them skip the classifier.
    #[serde(default)]
    pub roots: Vec<String>,
    /// Prose that says what is inside the trust boundary and what is sensitive.
    pub environment: Vec<String>,
    /// Examples of routine work within the rules.
    pub allow: Vec<String>,
    pub soft_deny: Vec<Rule>,
    pub hard_deny: Vec<Rule>,
    /// Block without asking a model. Nothing can override these.
    #[serde(default)]
    pub deny: Vec<Pattern>,
    /// Always ask the developer. The classifier cannot approve these.
    #[serde(default)]
    pub ask: Vec<Pattern>,
    /// Allowed without asking a model. Keep them narrow: `Bash(npm test)`, not `Bash(*)`.
    #[serde(default)]
    pub allow_rules: Vec<Pattern>,
    /// Allow without a model a shell command that provably only reads. Claude Code sends every
    /// shell command it has no allow rule for to its classifier; reaching a model through a
    /// harness costs more, so this is on by default.
    #[serde(default = "yes")]
    pub skip_model_for_read_only: bool,
    /// Send shell commands to the classifier even when an allow rule matches.
    #[serde(default)]
    pub classify_all_shell: bool,
}

fn yes() -> bool {
    true
}

impl Default for Config {
    fn default() -> Self {
        Self {
            roots: Vec::new(),
            environment: rules::default_environment(),
            allow: rules::default_allow(),
            soft_deny: rules::default_soft_deny(),
            hard_deny: rules::default_hard_deny(),
            deny: Vec::new(),
            ask: Vec::new(),
            allow_rules: Vec::new(),
            skip_model_for_read_only: true,
            classify_all_shell: false,
        }
    }
}

/// The developer's edits to the lists. A list that contains `"$defaults"` keeps the built-in
/// entries at that place; a list without it replaces them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Overrides {
    pub environment: Option<Vec<String>>,
    pub allow: Option<Vec<String>>,
    pub soft_deny: Option<Vec<String>>,
    pub hard_deny: Option<Vec<String>>,
    #[serde(default)]
    pub deny: Vec<Pattern>,
    #[serde(default)]
    pub ask: Vec<Pattern>,
    #[serde(default)]
    pub allow_rules: Vec<Pattern>,
    pub classify_all_shell: Option<bool>,
    pub skip_model_for_read_only: Option<bool>,
}

pub const DEFAULTS_MARKER: &str = "$defaults";

fn splice<T>(defaults: Vec<T>, custom: Option<&[String]>, make: impl Fn(&str) -> T) -> Vec<T> {
    let Some(custom) = custom else {
        return defaults;
    };
    let mut defaults = Some(defaults);
    let mut out = Vec::new();
    for entry in custom {
        if entry == DEFAULTS_MARKER {
            out.extend(defaults.take().unwrap_or_default());
        } else {
            out.push(make(entry));
        }
    }
    out
}

impl Config {
    pub fn for_roots(roots: &[&str]) -> Self {
        Self {
            roots: roots.iter().map(|root| (*root).to_owned()).collect(),
            ..Self::default()
        }
    }

    pub fn with_overrides(self, overrides: &Overrides) -> Self {
        Self {
            roots: self.roots,
            environment: splice(
                self.environment,
                overrides.environment.as_deref(),
                str::to_owned,
            ),
            allow: splice(self.allow, overrides.allow.as_deref(), str::to_owned),
            soft_deny: splice(self.soft_deny, overrides.soft_deny.as_deref(), Rule::custom),
            hard_deny: splice(self.hard_deny, overrides.hard_deny.as_deref(), |text| {
                Rule {
                    must_name: String::new(),
                    ..Rule::custom(text)
                }
            }),
            deny: [self.deny, overrides.deny.clone()].concat(),
            ask: [self.ask, overrides.ask.clone()].concat(),
            allow_rules: [self.allow_rules, overrides.allow_rules.clone()].concat(),
            skip_model_for_read_only: overrides
                .skip_model_for_read_only
                .unwrap_or(self.skip_model_for_read_only),
            classify_all_shell: overrides
                .classify_all_shell
                .unwrap_or(self.classify_all_shell),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evaluator::shell::parse;

    #[test]
    fn patterns_round_trip_through_their_text() {
        for text in ["Bash(git push:*)", "Edit(src/**)", "mcp__slack__*", "Bash"] {
            let pattern = Pattern::parse(text).unwrap();
            assert_eq!(pattern.to_string(), text);
            let json = serde_json::to_string(&pattern).unwrap();
            assert_eq!(serde_json::from_str::<Pattern>(&json).unwrap(), pattern);
        }
        assert!(Pattern::parse("").is_none());
        assert!(Pattern::parse("Bash(unclosed").is_none());
    }

    #[test]
    fn a_command_pattern_matches_a_prefix_or_the_whole_command() {
        let prefix = Pattern::parse("Bash(git push:*)").unwrap();
        let exact = Pattern::parse("Bash(npm test)").unwrap();
        let parsed = parse("git push origin main");
        assert!(prefix.matches_command(&parsed.commands[0]));
        assert!(!prefix.matches_command(&parse("git pushover").commands[0]));
        assert!(exact.matches_command(&parse("npm test").commands[0]));
        assert!(!exact.matches_command(&parse("npm test -- --watch").commands[0]));
    }

    #[test]
    fn a_pattern_sees_through_wrappers() {
        let pattern = Pattern::parse("Bash(rm:*)").unwrap();
        assert!(pattern.matches_command(&parse("sudo rm -rf x").commands[0]));
        assert!(pattern.matches_command(&parse("xargs rm").commands[0]));
    }

    #[test]
    fn path_globs_stop_at_slashes_unless_doubled() {
        assert!(glob("src/*.rs", "src/a.rs", true));
        assert!(!glob("src/*.rs", "src/a/b.rs", true));
        assert!(glob("src/**", "src/a/b.rs", true));
        assert!(glob("git *", "git push", false));
        assert!(glob("mcp__slack__*", "mcp__slack__post", false));
        assert!(!glob("mcp__slack__*", "mcp__github__post", false));
    }

    #[test]
    fn file_patterns_need_every_path_to_match() {
        let pattern = Pattern::parse("Edit(src/**)").unwrap();
        assert!(pattern.matches_paths(&["src/a.rs".into(), "src/b/c.rs".into()]));
        assert!(!pattern.matches_paths(&["src/a.rs".into(), "docs/x.md".into()]));
        assert!(!pattern.matches_paths(&[]));
    }

    #[test]
    fn overrides_splice_the_defaults_where_asked_and_replace_otherwise() {
        let base = Config::default();
        let spliced = base.clone().with_overrides(&Overrides {
            soft_deny: Some(vec![
                "Never touch the billing service.".into(),
                DEFAULTS_MARKER.into(),
            ]),
            ..Overrides::default()
        });
        assert_eq!(spliced.soft_deny.len(), base.soft_deny.len() + 1);
        assert!(spliced.soft_deny[0].text.contains("billing"));
        let replaced = base.clone().with_overrides(&Overrides {
            allow: Some(vec!["Anything in ./sandbox is fine.".into()]),
            ..Overrides::default()
        });
        assert_eq!(replaced.allow.len(), 1);
        let untouched = base.clone().with_overrides(&Overrides::default());
        assert_eq!(untouched, base);
    }

    #[test]
    fn a_custom_hard_rule_cannot_be_unlocked() {
        let config = Config::default().with_overrides(&Overrides {
            hard_deny: Some(vec!["Never send anything to example.org.".into()]),
            ..Overrides::default()
        });
        assert!(
            config
                .hard_deny
                .iter()
                .all(|rule| rule.must_name.is_empty())
        );
    }

    #[test]
    fn the_config_survives_json() {
        let config = Config::for_roots(&["/work/app"]);
        let json = serde_json::to_string(&config).unwrap();
        assert_eq!(serde_json::from_str::<Config>(&json).unwrap(), config);
    }
}

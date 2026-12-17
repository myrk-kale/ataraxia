//! Linter rules written in ast-grep's YAML, run with the grammars of this adapter.
//!
//! The rule format is ast-grep's own (`id`, `language`, `rule`, `message`, `severity`, `files`,
//! `ignores`...), so a rule written for the ast-grep command line works here and the other way
//! round. The languages are the ones the app parses, under the names and aliases ast-grep gives
//! them.

use std::borrow::Cow;
use std::path::Path;

use ast_grep_config::{GlobalRules, RuleCollection, RuleConfig, Severity, from_yaml_string};
use ast_grep_core::matcher::PatternBuilder;
use ast_grep_core::tree_sitter::{LanguageExt, StrDoc, TSLanguage};
use ast_grep_core::{Language, Pattern, PatternError};
use serde::{Deserialize, Deserializer};

use super::Lang;
use crate::domain::{CheckKind, Finding, LinterRule, LinterRun};

/// A file to check bigger than this is skipped: a generated file says nothing about the agent.
const MAX_FILE_BYTES: usize = 1_000_000;
/// Findings of one run past this are dropped: the agent gets the first ones to fix.
const MAX_FINDINGS: usize = 200;

impl Lang {
    /// The names a rule may give the language, as ast-grep accepts them (any case).
    fn aliases(self) -> &'static [&'static str] {
        match self {
            Self::Rust => &["rs", "rust"],
            Self::TypeScript => &["ts", "typescript"],
            Self::Tsx => &["tsx"],
            Self::JavaScript => &["javascript", "js", "jsx"],
            Self::Python => &["py", "python"],
            Self::Go => &["go", "golang"],
            Self::Java => &["java"],
        }
    }

    /// The character that stands for `$` in a pattern, for grammars where `$` cannot start a
    /// name (ast-grep's own choice for each).
    fn expando(self) -> char {
        match self {
            Self::Rust | Self::Python | Self::Go => 'µ',
            Self::TypeScript | Self::Tsx | Self::JavaScript | Self::Java => '$',
        }
    }

    fn display(self) -> &'static str {
        match self {
            Self::Rust => "Rust",
            Self::TypeScript => "TypeScript",
            Self::Tsx => "Tsx",
            Self::JavaScript => "JavaScript",
            Self::Python => "Python",
            Self::Go => "Go",
            Self::Java => "Java",
        }
    }
}

const ALL: [Lang; 7] = [
    Lang::Rust,
    Lang::TypeScript,
    Lang::Tsx,
    Lang::JavaScript,
    Lang::Python,
    Lang::Go,
    Lang::Java,
];

impl<'de> Deserialize<'de> for Lang {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        ALL.into_iter()
            .find(|lang| {
                lang.aliases()
                    .iter()
                    .any(|alias| alias.eq_ignore_ascii_case(&name))
            })
            .ok_or_else(|| {
                serde::de::Error::custom(format!(
                    "unsupported language `{name}`: use Rust, TypeScript, Tsx, JavaScript, Python, Go or Java"
                ))
            })
    }
}

impl Language for Lang {
    fn pre_process_pattern<'q>(&self, query: &'q str) -> Cow<'q, str> {
        if self.expando() == '$' {
            return Cow::Borrowed(query);
        }
        // ast-grep's rule: `$A`, `$$A`, `$$$A` and a bare `$$$` are meta-variables, other `$`
        // are code.
        let expando = self.expando();
        let mut out = String::with_capacity(query.len());
        let mut dollars = 0;
        for c in query.chars() {
            if c == '$' {
                dollars += 1;
                continue;
            }
            let meta = matches!(c, 'A'..='Z' | '_') || dollars == 3;
            let sigil = if meta { expando } else { '$' };
            out.extend(std::iter::repeat_n(sigil, dollars));
            dollars = 0;
            out.push(c);
        }
        let sigil = if dollars == 3 { expando } else { '$' };
        out.extend(std::iter::repeat_n(sigil, dollars));
        Cow::Owned(out)
    }

    fn expando_char(&self) -> char {
        self.expando()
    }

    fn from_path<P: AsRef<Path>>(path: P) -> Option<Self> {
        Lang::of(&path.as_ref().to_string_lossy())
    }

    fn kind_to_id(&self, kind: &str) -> u16 {
        self.grammar().id_for_node_kind(kind, true)
    }

    fn field_to_id(&self, field: &str) -> Option<u16> {
        self.grammar().field_id_for_name(field).map(|id| id.get())
    }

    fn build_pattern(&self, builder: &PatternBuilder) -> Result<Pattern, PatternError> {
        builder.build(|source| StrDoc::try_new(source, *self))
    }
}

impl LanguageExt for Lang {
    fn get_ts_language(&self) -> TSLanguage {
        self.grammar()
    }
}

fn severity_name(severity: &Severity) -> &'static str {
    match severity {
        Severity::Error => "error",
        Severity::Warning => "warning",
        Severity::Info => "info",
        Severity::Hint => "hint",
        Severity::Off => "off",
    }
}

/// Reads the rules of each linter file. A file that does not load is reported and left out; the
/// others still run.
fn load(linters: &[(String, String)], run: &mut LinterRun) -> Vec<RuleConfig<Lang>> {
    let globals = GlobalRules::default();
    let mut rules = Vec::new();
    for (file, yaml) in linters {
        match from_yaml_string::<Lang>(yaml, &globals) {
            Ok(configs) => {
                for config in configs {
                    run.rules.push(LinterRule {
                        id: config.id.clone(),
                        file: file.clone(),
                        language: config.language.display().to_string(),
                        severity: severity_name(&config.severity).to_string(),
                        message: config.message.clone(),
                    });
                    rules.push(config);
                }
            }
            Err(error) => run.problems.push(format!("{file}: {}", explain(&error))),
        }
    }
    rules
}

/// An error with its causes, which carry the useful part (the line, the unknown language).
fn explain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause = cause.to_string();
        if !text.contains(&cause) {
            text.push_str(": ");
            text.push_str(&cause);
        }
        source = cause_of(source);
    }
    text
}

fn cause_of<'a>(
    error: Option<&'a (dyn std::error::Error + 'static)>,
) -> Option<&'a (dyn std::error::Error + 'static)> {
    error.and_then(std::error::Error::source)
}

pub(super) fn run(linters: &[(String, String)], files: &[(String, String)]) -> LinterRun {
    let mut run = LinterRun::default();
    let rules = load(linters, &mut run);
    let collection = match RuleCollection::try_new(rules) {
        Ok(collection) => collection,
        Err(error) => {
            run.problems
                .push(format!("a files or ignores glob: {error}"));
            return run;
        }
    };
    for (path, text) in files {
        if text.len() > MAX_FILE_BYTES {
            continue;
        }
        let rules = collection.for_path(path);
        if rules.is_empty() {
            continue;
        }
        let Some(lang) = Lang::of(path) else {
            continue;
        };
        let root = lang.ast_grep(text);
        for rule in rules {
            for found in root.root().find_all(&rule.matcher) {
                if run.findings.len() >= MAX_FINDINGS {
                    return run;
                }
                let line = u32::try_from(found.start_pos().line() + 1).unwrap_or(u32::MAX);
                let message = rule.get_message(&found);
                run.findings.push(Finding {
                    kind: CheckKind::Linter,
                    check: rule.id.clone(),
                    repository: String::new(),
                    path: path.clone(),
                    line: Some(line),
                    severity: severity_name(&rule.severity).to_string(),
                    message: if message.trim().is_empty() {
                        rule.id.clone()
                    } else {
                        message
                    },
                });
            }
        }
    }
    run
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linter(yaml: &str) -> Vec<(String, String)> {
        vec![(".agents/linters/rule.yml".to_string(), yaml.to_string())]
    }

    fn file(path: &str, text: &str) -> Vec<(String, String)> {
        vec![(path.to_string(), text.to_string())]
    }

    #[test]
    fn a_pattern_rule_finds_its_match_with_the_line_and_the_message() {
        let run = run(
            &linter(
                "id: no-any-cast\nlanguage: TypeScript\nseverity: error\nmessage: Type it instead of casting to any\nrule:\n  pattern: $X as any\n",
            ),
            &file(
                "src/api/index.ts",
                "// client\nconst client = make() as any;\nexport const x = 1;\n",
            ),
        );
        assert!(run.problems.is_empty(), "{:?}", run.problems);
        assert_eq!(run.rules.len(), 1);
        assert_eq!(run.rules[0].language, "TypeScript");
        assert_eq!(run.findings.len(), 1);
        let finding = &run.findings[0];
        assert_eq!(finding.check, "no-any-cast");
        assert_eq!(finding.line, Some(2));
        assert_eq!(finding.severity, "error");
        assert_eq!(finding.message, "Type it instead of casting to any");
        assert!(finding.blocks());
    }

    #[test]
    fn meta_variables_work_in_grammars_where_a_dollar_cannot_start_a_name() {
        let run = run(
            &linter(
                "id: no-unwrap\nlanguage: rust\nmessage: Handle the error of $X\nrule:\n  pattern: $X.unwrap()\n",
            ),
            &file(
                "src/lib.rs",
                "fn main() {\n    let v = read().unwrap();\n}\n",
            ),
        );
        assert!(run.problems.is_empty(), "{:?}", run.problems);
        assert_eq!(run.findings.len(), 1);
        assert_eq!(run.findings[0].line, Some(2));
        assert_eq!(run.findings[0].message, "Handle the error of read()");
        // ast-grep's default severity is a hint: shown, not sent back.
        assert!(!run.findings[0].blocks());
    }

    #[test]
    fn files_and_ignores_scope_a_rule_to_paths() {
        let yaml = "id: no-brand\nlanguage: ts\nseverity: warning\nfiles: [\"packages/core/**\"]\nignores: [\"**/*.test.ts\"]\nrule:\n  regex: Acme\n  kind: identifier\n";
        let code = "const AcmeClient = 1;\n";
        let files = vec![
            ("packages/core/a.ts".to_string(), code.to_string()),
            ("packages/core/a.test.ts".to_string(), code.to_string()),
            ("apps/web/a.ts".to_string(), code.to_string()),
        ];
        let run = run(&linter(yaml), &files);
        assert!(run.problems.is_empty(), "{:?}", run.problems);
        let paths: Vec<_> = run.findings.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["packages/core/a.ts"]);
    }

    #[test]
    fn the_module_rule_of_the_guide_flags_an_import_across_the_boundary() {
        let yaml = "id: core-imports-no-app\nlanguage: TypeScript\nseverity: error\nmessage: packages/core must not import from apps/\nfiles: [\"packages/core/**\"]\nrule:\n  kind: import_statement\n  has:\n    kind: string\n    regex: \"apps/\"\n";
        let code = "import { a } from '../../apps/web/a';\nimport { b } from './b';\n";
        let files = vec![
            ("packages/core/x.ts".to_string(), code.to_string()),
            ("apps/web/y.ts".to_string(), code.to_string()),
        ];
        let run = run(&linter(yaml), &files);
        assert!(run.problems.is_empty(), "{:?}", run.problems);
        assert_eq!(run.findings.len(), 1);
        assert_eq!(
            (run.findings[0].path.as_str(), run.findings[0].line),
            ("packages/core/x.ts", Some(1))
        );
    }

    #[test]
    fn several_rules_in_one_file_and_a_broken_file_beside_them() {
        let linters = vec![
            (
                ".agents/linters/two.yml".to_string(),
                "id: a\nlanguage: js\nrule:\n  pattern: console.log($$$)\n---\nid: b\nlanguage: js\nrule:\n  pattern: debugger\n".to_string(),
            ),
            (
                ".agents/linters/broken.yml".to_string(),
                "id: c\nlanguage: cobol\nrule:\n  pattern: x\n".to_string(),
            ),
        ];
        let run = run(&linters, &file("a.js", "console.log(1);\ndebugger;\n"));
        assert_eq!(run.rules.len(), 2);
        assert_eq!(run.findings.len(), 2);
        assert_eq!(run.problems.len(), 1);
        assert!(run.problems[0].starts_with(".agents/linters/broken.yml"));
        assert!(run.problems[0].contains("cobol"), "{}", run.problems[0]);
    }

    #[test]
    fn a_rule_that_is_off_does_not_run_and_other_languages_are_left_alone() {
        let yaml = "id: off-rule\nlanguage: python\nseverity: off\nrule:\n  pattern: print($$$)\n";
        let run = run(
            &linter(yaml),
            &[
                ("a.py".to_string(), "print(1)\n".to_string()),
                ("a.md".to_string(), "print(1)\n".to_string()),
            ],
        );
        assert!(run.findings.is_empty());
        assert_eq!(run.rules.len(), 1);
    }
}

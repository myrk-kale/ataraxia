//! Prompts sent to a model and the strict parsing of what comes back.
//!
//! The model organizes and explains; what it returns is validated against facts the app
//! already knows (files that exist) before anything is stored.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::{Alternative, ChangedFile, CodeRef, DecisionKind, Error, ErrorCode, Result};

pub const MAX_DECISIONS: usize = 12;

/// First JSON value found in model output: a fenced block, or the first balanced `{}`/`[]`.
pub fn extract_json(text: &str) -> Option<Value> {
    let mut candidates: Vec<&str> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        let after = &rest[start + 3..];
        let Some(end) = after.find("```") else { break };
        let block = &after[..end];
        let block = block.strip_prefix("json").unwrap_or(block);
        candidates.push(block.trim());
        rest = &after[end + 3..];
    }
    candidates.push(text.trim());
    for candidate in candidates {
        if let Ok(value) = serde_json::from_str::<Value>(candidate) {
            return Some(value);
        }
        if let Some(value) = first_balanced(candidate) {
            return Some(value);
        }
    }
    None
}

fn first_balanced(text: &str) -> Option<Value> {
    let bytes: Vec<char> = text.chars().collect();
    for (start, ch) in bytes.iter().enumerate() {
        if *ch != '{' && *ch != '[' {
            continue;
        }
        let (open, close) = if *ch == '{' { ('{', '}') } else { ('[', ']') };
        let (mut depth, mut in_string, mut escaped) = (0i32, false, false);
        for (offset, current) in bytes[start..].iter().enumerate() {
            if in_string {
                match (escaped, *current) {
                    (true, _) => escaped = false,
                    (false, '\\') => escaped = true,
                    (false, '"') => in_string = false,
                    _ => {}
                }
                continue;
            }
            if *current == '"' {
                in_string = true;
            } else if *current == open {
                depth += 1;
            } else if *current == close {
                depth -= 1;
                if depth == 0 {
                    let slice: String = bytes[start..=start + offset].iter().collect();
                    if let Ok(value) = serde_json::from_str::<Value>(&slice) {
                        return Some(value);
                    }
                    break;
                }
            }
        }
    }
    None
}

fn string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn line(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|number| u32::try_from(number).ok())
        .filter(|number| *number > 0)
}

fn code_ref(value: &Value) -> Option<CodeRef> {
    match value {
        Value::String(path) if !path.trim().is_empty() => Some(CodeRef {
            path: path.trim().to_string(),
            start_line: None,
            end_line: None,
        }),
        Value::Object(_) => {
            let path = string(value, "path");
            if path.is_empty() {
                return None;
            }
            let start = line(value, "start_line").or_else(|| line(value, "line"));
            Some(CodeRef {
                path,
                start_line: start,
                end_line: line(value, "end_line").or(start),
            })
        }
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftDecision {
    pub kind: DecisionKind,
    pub title: String,
    pub summary: String,
    pub context: String,
    pub rationale: String,
    pub alternatives: Vec<Alternative>,
    pub refs: Vec<CodeRef>,
    /// Number of an existing decision this change is another chapter of, if the model said so.
    pub relates_to: Option<u32>,
}

/// Parses the decisions a model found. Only refs to files of the checkpoint survive.
pub fn parse_decisions(text: &str, changed: &[ChangedFile]) -> Result<Vec<DraftDecision>> {
    let value = extract_json(text)
        .ok_or_else(|| Error::new(ErrorCode::Invalid, "the answer contained no JSON"))?;
    let list = match &value {
        Value::Array(items) => items.clone(),
        Value::Object(map) => map
            .get("decisions")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| Error::new(ErrorCode::Invalid, "no `decisions` list in the answer"))?,
        _ => return Err(Error::new(ErrorCode::Invalid, "unexpected JSON shape")),
    };
    let known: HashSet<&str> = changed.iter().map(|file| file.path.as_str()).collect();
    let mut drafts = Vec::new();
    for item in list.iter().take(MAX_DECISIONS) {
        let title = string(item, "title");
        let summary = string(item, "summary");
        if title.is_empty() || summary.is_empty() {
            continue;
        }
        let alternatives = item
            .get("alternatives")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|alt| match alt {
                        Value::String(title) => Some(Alternative {
                            title: title.trim().to_string(),
                            note: String::new(),
                        }),
                        Value::Object(_) => {
                            let title = string(alt, "title");
                            (!title.is_empty()).then(|| Alternative {
                                title,
                                note: string(alt, "note"),
                            })
                        }
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let refs = item
            .get("files")
            .or_else(|| item.get("refs"))
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(code_ref)
                    .filter(|reference| known.contains(reference.path.as_str()))
                    .collect()
            })
            .unwrap_or_default();
        drafts.push(DraftDecision {
            kind: DecisionKind::parse_lenient(&string(item, "type")),
            title,
            summary,
            context: string(item, "context"),
            rationale: string(item, "rationale"),
            alternatives,
            refs,
            relates_to: item
                .get("relates_to")
                .and_then(Value::as_u64)
                .and_then(|number| u32::try_from(number).ok())
                .filter(|number| *number > 0),
        });
    }
    Ok(drafts)
}

pub const DECISIONS_INSTRUCTIONS: &str = "\
You review the work an AI coding agent just did and extract the ENGINEERING DECISIONS it made. \
A decision is a choice a reviewer should consciously accept or reject (not every edit is one). \
This is a read-only task: do not modify any file and do not run commands that write.

Answer with JSON only, no prose, in this shape:
{\"decisions\":[{\"type\":\"api-contract|data-integrity|behavior|security|dependencies|performance|code-organization|ux|other\",\
\"title\":\"a question or a short statement\",\"summary\":\"one or two sentences\",\
\"context\":\"what led to it\",\"rationale\":\"why this option\",\
\"alternatives\":[{\"title\":\"...\",\"note\":\"...\"}],\
\"files\":[{\"path\":\"relative/path\",\"start_line\":1,\"end_line\":10}],\
\"relates_to\":3}]}
Use only paths from the changed files below. Return at most 8 decisions, most important first. \
Return {\"decisions\":[]} when nothing deserves a decision.

Decisions are threads that stay open while the code changes. The open decisions are listed below \
as `#number title`. When a change is another chapter of one of them, do not open a new decision: \
return an entry with `\"relates_to\":number`, a `summary` of what changed about it and the `files` \
involved. Leave `relates_to` out for a genuinely new decision.";

/// Diff text cut to a budget, biggest-priority files first (the caller orders them).
pub fn diff_budget(diffs: &[(String, String)], budget: usize) -> String {
    let mut out = String::new();
    for (path, diff) in diffs {
        if out.len() >= budget {
            out.push_str(&format!(
                "\n… {path} and later files omitted (size limit)\n"
            ));
            break;
        }
        let room = budget - out.len();
        out.push_str(&format!("\n### {path}\n"));
        if diff.len() > room {
            let cut = diff
                .char_indices()
                .take_while(|(index, _)| *index < room)
                .last()
                .map_or(0, |(index, ch)| index + ch.len_utf8());
            out.push_str(&diff[..cut]);
            out.push_str("\n… (truncated)\n");
        } else {
            out.push_str(diff);
        }
    }
    out
}

/// `open` lists the threads already open as (number, title, summary), so a later change extends
/// one instead of duplicating it.
pub fn decisions_prompt(
    files: &[ChangedFile],
    diffs: &[(String, String)],
    open: &[(u32, String, String)],
    focus: &str,
) -> String {
    let focus = if focus.trim().is_empty() {
        String::new()
    } else {
        format!("\nThe developer asked you to focus on: {}\n", focus.trim())
    };
    let existing: String = if open.is_empty() {
        "(none)\n".to_string()
    } else {
        open.iter()
            .map(|(number, title, summary)| {
                let short: String = summary.chars().take(160).collect();
                format!("#{number} {title}: {short}\n")
            })
            .collect()
    };
    let listing: String = files
        .iter()
        .map(|file| {
            format!(
                "- {} (+{} -{})\n",
                file.path, file.additions, file.deletions
            )
        })
        .collect();
    format!(
        "ATARAXIA_TASK:decisions\n{DECISIONS_INSTRUCTIONS}\n\nOpen decisions:\n{existing}{focus}\nChanged files:\n{listing}\nDiff:\n{}",
        diff_budget(diffs, 60_000)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::FileChange;

    fn changed(path: &str) -> ChangedFile {
        ChangedFile {
            path: path.into(),
            old_path: None,
            change: FileChange::Modified,
            additions: 1,
            deletions: 0,
            binary: false,
        }
    }

    #[test]
    fn json_is_found_in_fences_and_surrounding_prose() {
        let fenced = "Here you go:\n```json\n{\"a\": [1, 2]}\n```\nbye";
        assert_eq!(extract_json(fenced).unwrap()["a"][1], 2);
        let prose = "Sure! {\"a\": \"brace } inside\"} trailing";
        assert_eq!(extract_json(prose).unwrap()["a"], "brace } inside");
        assert!(extract_json("no json here").is_none());
    }

    #[test]
    fn decisions_keep_only_known_files_and_fall_back_to_other() {
        let text = r#"{"decisions":[
          {"type":"Security","title":"Hash tokens?","summary":"Tokens are stored hashed.",
           "alternatives":["plain", {"title":"encrypt","note":"needs a key"}],
           "files":[{"path":"src/auth.rs","start_line":3,"end_line":9},"ghost.rs"]},
          {"type":"made-up","title":"Rename","summary":"Renamed a module."},
          {"title":"","summary":"dropped: no title"}
        ]}"#;
        let drafts = parse_decisions(text, &[changed("src/auth.rs")]).unwrap();
        assert_eq!(drafts.len(), 2);
        assert_eq!(drafts[0].kind, DecisionKind::Security);
        assert_eq!(drafts[0].refs.len(), 1);
        assert_eq!(drafts[0].refs[0].start_line, Some(3));
        assert_eq!(drafts[0].alternatives.len(), 2);
        assert_eq!(drafts[1].kind, DecisionKind::Other);
        assert!(parse_decisions("nothing", &[]).is_err());
        assert!(
            parse_decisions("{\"decisions\":[]}", &[])
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn diff_budget_truncates_without_splitting_characters() {
        let diffs = vec![
            ("a".to_string(), "é".repeat(100)),
            ("b".to_string(), "x".into()),
        ];
        let out = diff_budget(&diffs, 50);
        assert!(out.contains("(truncated)") || out.contains("omitted"));
    }
}

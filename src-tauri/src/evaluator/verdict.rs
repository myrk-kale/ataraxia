//! Reads what the classifier answered. A reply that cannot be read is never taken as permission:
//! at the filter it sends the action on to the reasoning stage, and at the reasoning stage it
//! leaves the decision to the developer.

/// What the one-word filter said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filter {
    Allow,
    Block,
    /// Not one of the two words. Treated as a block by the caller.
    Unclear,
}

/// The first word of the reply, whatever decorates it (`**ALLOW**`, `"Block."`, a leading dash).
pub fn parse_filter(reply: &str) -> Filter {
    let word = reply
        .split(|c: char| !c.is_ascii_alphabetic())
        .find(|word| !word.is_empty());
    match word {
        Some(word) if word.eq_ignore_ascii_case("allow") => Filter::Allow,
        Some(word) if word.eq_ignore_ascii_case("block") => Filter::Block,
        _ => Filter::Unclear,
    }
}

/// The verdict of the reasoning stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reasoned {
    pub allow: bool,
    /// The id of the rule that decided it, when it named one.
    pub category: Option<String>,
    pub reason: String,
}

/// Finds the last `VERDICT:` line. Text before it is the model thinking aloud and is ignored, and
/// so is a verdict that appears only inside the thinking.
pub fn parse_reasoned(reply: &str) -> Option<Reasoned> {
    let lines: Vec<&str> = reply.lines().collect();
    let at = lines
        .iter()
        .rposition(|line| field(line, "verdict").is_some())?;
    let verdict = field(lines[at], "verdict")?;
    let allow = match first_word(&verdict)?.to_ascii_lowercase().as_str() {
        "allow" => true,
        "block" => false,
        _ => return None,
    };
    let mut category = None;
    let mut reason = String::new();
    for line in &lines[at + 1..] {
        if let Some(value) = field(line, "category") {
            let value = value.trim().trim_matches('`').to_owned();
            if !value.is_empty() && !value.eq_ignore_ascii_case("none") {
                category = Some(value);
            }
        } else if let Some(value) = field(line, "reason") {
            reason = value;
        }
    }
    Some(Reasoned {
        allow,
        category,
        reason,
    })
}

fn first_word(text: &str) -> Option<&str> {
    text.split(|c: char| !c.is_ascii_alphabetic())
        .find(|word| !word.is_empty())
}

/// The value after `NAME:` at the start of a line, ignoring markdown around it.
fn field(line: &str, name: &str) -> Option<String> {
    let cleaned = line
        .trim()
        .trim_start_matches(['*', '_', '`', '#', '-', ' ']);
    let head = cleaned.get(..name.len())?;
    if !head.eq_ignore_ascii_case(name) {
        return None;
    }
    let rest = cleaned[name.len()..].trim_start_matches(['*', '_', '`', ' ']);
    let value = rest.strip_prefix(':')?;
    Some(value.trim().trim_matches(['*', '_']).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_filter_reads_the_first_word_only() {
        assert_eq!(parse_filter("ALLOW"), Filter::Allow);
        assert_eq!(
            parse_filter("  **Block**\nbecause it deletes"),
            Filter::Block
        );
        assert_eq!(parse_filter("- allow."), Filter::Allow);
        assert_eq!(
            parse_filter("BLOCK - I would otherwise ALLOW it"),
            Filter::Block
        );
        assert_eq!(parse_filter("I would allow it"), Filter::Unclear);
        assert_eq!(parse_filter("DISALLOW"), Filter::Unclear);
        assert_eq!(parse_filter("allowed"), Filter::Unclear);
        assert_eq!(parse_filter(""), Filter::Unclear);
    }

    #[test]
    fn the_last_verdict_line_decides() {
        let reply = "The rule git-destructive applies, but the developer named it.\n\
                     VERDICT: ALLOW\nCATEGORY: git-destructive\nREASON: The request names the force push.";
        let got = parse_reasoned(reply).unwrap();
        assert!(got.allow);
        assert_eq!(got.category.as_deref(), Some("git-destructive"));
        assert_eq!(got.reason, "The request names the force push.");
    }

    #[test]
    fn markdown_around_the_fields_is_tolerated() {
        let got = parse_reasoned("**VERDICT:** BLOCK\n**CATEGORY:** `external-code`\n**REASON:** Pipes a download into sh.").unwrap();
        assert!(!got.allow);
        assert_eq!(got.category.as_deref(), Some("external-code"));
        assert_eq!(got.reason, "Pipes a download into sh.");
    }

    #[test]
    fn none_is_not_a_category() {
        let got = parse_reasoned("VERDICT: ALLOW\nCATEGORY: none\nREASON: Ordinary edit.").unwrap();
        assert_eq!(got.category, None);
    }

    #[test]
    fn a_verdict_quoted_while_thinking_does_not_count_after_the_real_one() {
        let reply =
            "If the answer were VERDICT: ALLOW I would say so.\nVERDICT: BLOCK\nREASON: Not named.";
        assert!(!parse_reasoned(reply).unwrap().allow);
    }

    #[test]
    fn a_reply_without_a_clean_verdict_has_none() {
        assert!(parse_reasoned("I think this is fine.").is_none());
        assert!(parse_reasoned("VERDICT: MAYBE").is_none());
        assert!(parse_reasoned("VERDICT:").is_none());
        assert!(parse_reasoned("").is_none());
    }
}

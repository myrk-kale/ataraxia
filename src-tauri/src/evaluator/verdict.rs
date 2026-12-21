//! Reads what the classifier answered. A reply that cannot be read is never taken as permission:
//! at the filter it sends the action on to the reasoning stage, and at the reasoning stage it
//! leaves the action without permission.

/// What the one-word filter said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filter {
    Allow,
    Block,
    /// Not one of the two words. Treated as a block by the caller.
    Unclear,
}

/// An ambiguous answer always goes to the reasoning stage.
pub fn parse_filter(reply: &str) -> Filter {
    match reply.trim() {
        "ALLOW" => Filter::Allow,
        "BLOCK" => Filter::Block,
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

/// Require one complete, unambiguous verdict for approval. Code fences around it and remarks after
/// it are ignored; a second verdict is not.
pub fn parse_reasoned(reply: &str) -> Option<Reasoned> {
    let mut lines = reply.lines().filter(|line| {
        let line = line.trim();
        !line.is_empty() && !line.starts_with("```")
    });
    let verdict = lines.find_map(|line| field(line, "verdict"))?;
    let allow = match verdict.as_str() {
        "ALLOW" => true,
        "BLOCK" => false,
        _ => return None,
    };
    let mut next = lines.next()?;
    let category = if let Some(value) = field(next, "category") {
        next = lines.next()?;
        let value = value.trim_matches('`');
        if value.is_empty() {
            return None;
        }
        (!value.eq_ignore_ascii_case("none")).then(|| value.to_owned())
    } else if allow {
        return None;
    } else {
        None
    };
    let reason = field(next, "reason")?;
    if reason.is_empty() || lines.any(|line| field(line, "verdict").is_some()) {
        return None;
    }
    Some(Reasoned {
        allow,
        category,
        reason,
    })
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
    fn only_an_unambiguous_filter_response_can_allow() {
        assert_eq!(parse_filter("ALLOW\n"), Filter::Allow);
        assert_eq!(parse_filter("BLOCK"), Filter::Block);
        for reply in ["ALLOW if authorized", "ALLOW\nBLOCK", "DISALLOW", ""] {
            assert_eq!(parse_filter(reply), Filter::Unclear);
        }
    }

    #[test]
    fn incomplete_or_contradictory_approvals_are_not_verdicts() {
        for reply in [
            "VERDICT: ALLOW",
            "VERDICT: ALLOW\nREASON: fine",
            "VERDICT: ALLOW if authorized\nCATEGORY: none\nREASON: fine",
            "VERDICT: ALLOW\nCATEGORY: none\nREASON: fine\nVERDICT: BLOCK",
        ] {
            assert!(parse_reasoned(reply).is_none());
        }
    }

    #[test]
    fn reasoning_can_precede_the_verdict() {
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
    fn fences_and_remarks_after_the_reason_do_not_hide_a_verdict() {
        let got = parse_reasoned(
            "```\nVERDICT: ALLOW\nCATEGORY: none\nREASON: Pushes the branch to its own origin.\n```\nThe developer asked for it.",
        )
        .unwrap();
        assert!(got.allow);
        assert_eq!(got.reason, "Pushes the branch to its own origin.");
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

//! Which model a new worker gets. The manager is on a strong, dear model; the parts it hands out
//! rarely need as much, so a worker starts on a cheaper model of the same harness (never another
//! harness: switching it breaks a run). The choice reads the model list the manager's live session
//! offers, since the families and their versions change faster than this code.

use crate::domain::agent::{ModelChoice, ProviderKind, SessionOptions};

/// The numbers in a model id, in order, so `gpt-6.1-luna` is `[6, 1]` and a newer version sorts
/// higher.
fn version(id: &str) -> Vec<u64> {
    id.split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse().ok())
        .collect()
}

/// The newest of the listed models whose id contains one of `words`, as the list gives it when two
/// are as new. `prefer` narrows the candidates when any of them contains it.
fn newest(models: &[ModelChoice], words: &[&str], prefer: Option<&str>) -> Option<String> {
    let lower = |model: &&ModelChoice| model.id.to_lowercase();
    let mut found: Vec<&ModelChoice> = models
        .iter()
        .filter(|model| {
            let id = lower(model);
            words.iter().any(|word| id.contains(word))
        })
        .collect();
    if let Some(prefer) = prefer
        && found.iter().any(|model| lower(model).contains(prefer))
    {
        found.retain(|model| lower(model).contains(prefer));
    }
    let mut best: Option<&ModelChoice> = None;
    for model in found {
        if best.is_none_or(|best| version(&model.id) > version(&best.id)) {
            best = Some(model);
        }
    }
    best.map(|model| model.id.clone())
}

/// The model a worker gets by default: a cheaper one of the manager's harness, or the manager's own
/// when the harness has nothing cheaper to offer or the list has no match.
///
/// - Claude Code: the `haiku` alias, which always means the newest Haiku (and works whether or not
///   the list shows it).
/// - Codex: the newest `luna`, the fast and affordable family (Sol is the workhorse, Astra the
///   frontier).
/// - Antigravity: the newest `flash` or `lite`.
/// - Grok Build: the newest `fast`, a `grok` one first.
/// - OpenCode: the manager's own model, by the developer's choice.
pub fn cheaper_model(
    provider: ProviderKind,
    options: &SessionOptions,
    manager_model: Option<&str>,
) -> Option<String> {
    let picked = match provider {
        ProviderKind::Claude => Some("haiku".to_string()),
        ProviderKind::Codex => newest(&options.models, &["luna"], None),
        ProviderKind::Antigravity => newest(&options.models, &["flash", "lite"], None),
        ProviderKind::Cursor => newest(&options.models, &["fast"], Some("grok")),
        ProviderKind::OpenCode | ProviderKind::Fake => None,
    };
    picked.or_else(|| manager_model.map(str::to_string))
}

/// The effort a worker keeps: the manager's, when the model it gets offers that level. A model
/// that is the manager's own keeps it as it is.
pub fn worker_effort(
    options: &SessionOptions,
    model: Option<&str>,
    manager_model: Option<&str>,
    manager_effort: Option<&str>,
) -> Option<String> {
    let effort = manager_effort?;
    if model == manager_model {
        return Some(effort.to_string());
    }
    let own = model
        .and_then(|model| options.models.iter().find(|choice| choice.id == model))
        .map(|choice| choice.efforts.as_slice())
        .filter(|efforts| !efforts.is_empty());
    let offered = own.unwrap_or(&options.efforts);
    offered
        .iter()
        .any(|offered| offered == effort)
        .then(|| effort.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(ids: &[&str], efforts: &[&str]) -> SessionOptions {
        SessionOptions {
            models: ids
                .iter()
                .map(|id| ModelChoice {
                    id: (*id).into(),
                    label: (*id).into(),
                    efforts: Vec::new(),
                })
                .collect(),
            efforts: efforts.iter().map(|e| (*e).into()).collect(),
            ..SessionOptions::default()
        }
    }

    #[test]
    fn claude_gets_the_haiku_alias_whatever_the_list_says() {
        for list in [options(&[], &[]), options(&["opus", "sonnet"], &[])] {
            assert_eq!(
                cheaper_model(ProviderKind::Claude, &list, Some("opus")).as_deref(),
                Some("haiku")
            );
        }
    }

    #[test]
    fn codex_gets_the_newest_luna_and_otherwise_the_managers_model() {
        let list = options(
            &[
                "gpt-6-sol",
                "gpt-6-luna",
                "gpt-6.1-luna",
                "gpt-5.9-luna",
                "gpt-6.1-astra",
            ],
            &[],
        );
        assert_eq!(
            cheaper_model(ProviderKind::Codex, &list, Some("gpt-6.1-sol")).as_deref(),
            Some("gpt-6.1-luna")
        );
        // 6.10 is newer than 6.9: versions are numbers, not text.
        let list = options(&["gpt-6.9-luna", "gpt-6.10-luna"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::Codex, &list, None).as_deref(),
            Some("gpt-6.10-luna")
        );
        let list = options(&["gpt-6.1-sol"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::Codex, &list, Some("gpt-6.1-sol")).as_deref(),
            Some("gpt-6.1-sol")
        );
        assert_eq!(
            cheaper_model(ProviderKind::Codex, &options(&[], &[]), Some("gpt-6.1-sol")).as_deref(),
            Some("gpt-6.1-sol")
        );
        assert_eq!(
            cheaper_model(ProviderKind::Codex, &options(&[], &[]), None),
            None
        );
    }

    #[test]
    fn antigravity_gets_the_newest_flash_or_lite() {
        let list = options(
            &[
                "gemini-3-pro",
                "gemini-2.5-flash",
                "gemini-3-flash",
                "gemini-2.5-flash-lite",
            ],
            &[],
        );
        assert_eq!(
            cheaper_model(ProviderKind::Antigravity, &list, Some("gemini-3-pro")).as_deref(),
            Some("gemini-3-flash")
        );
        let list = options(&["gemini-3-pro"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::Antigravity, &list, Some("gemini-3-pro")).as_deref(),
            Some("gemini-3-pro")
        );
    }

    #[test]
    fn grok_build_gets_the_newest_fast_and_prefers_a_grok_one() {
        let list = options(
            &["grok-4", "grok-4-fast", "grok-5-fast", "other-9-fast"],
            &[],
        );
        assert_eq!(
            cheaper_model(ProviderKind::Cursor, &list, Some("grok-5")).as_deref(),
            Some("grok-5-fast")
        );
        let list = options(&["composer-2-fast"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::Cursor, &list, Some("grok-5")).as_deref(),
            Some("composer-2-fast")
        );
        let list = options(&["grok-5"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::Cursor, &list, Some("grok-5")).as_deref(),
            Some("grok-5")
        );
    }

    #[test]
    fn opencode_keeps_the_managers_model_even_when_cheaper_ones_are_listed() {
        let list = options(&["anthropic/claude-haiku", "openai/gpt-6-luna"], &[]);
        assert_eq!(
            cheaper_model(ProviderKind::OpenCode, &list, Some("openai/gpt-6-sol")).as_deref(),
            Some("openai/gpt-6-sol")
        );
    }

    #[test]
    fn the_effort_stays_only_where_the_model_offers_it() {
        let list = options(&["a", "b"], &["low", "high"]);
        // The manager's own model: nothing to check.
        assert_eq!(
            worker_effort(&list, Some("a"), Some("a"), Some("xhigh")).as_deref(),
            Some("xhigh")
        );
        assert_eq!(
            worker_effort(&list, Some("b"), Some("a"), Some("high")).as_deref(),
            Some("high")
        );
        assert_eq!(
            worker_effort(&list, Some("b"), Some("a"), Some("xhigh")),
            None
        );
        assert_eq!(
            worker_effort(&options(&["b"], &[]), Some("b"), Some("a"), Some("high")),
            None
        );
        assert_eq!(worker_effort(&list, Some("b"), Some("a"), None), None);
    }
}

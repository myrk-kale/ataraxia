//! Contextual memory: the Journal and the User document. The rules for reading and replacing them,
//! over the [`Store`] port, for an agent (through the MCP tools) and for the developer (Settings).
//!
//! A write replaces the whole document. It names the version it was based on, and one that is out
//! of date is refused with the current text, so two chats of a workspace that rewrite the Journal
//! at once merge instead of one erasing the other. One over its size limit is refused with the
//! count, which makes the writer consolidate.

use std::collections::HashMap;

use crate::domain::ids::WorkspaceId;
use crate::domain::memory::refuse_secrets;
use crate::domain::memory_context::{KEPT_VERSIONS, estimate_tokens};
use crate::domain::time::now_rfc3339;
use crate::domain::{
    ContextDoc, ContextKind, ContextWrite, Error, ErrorCode, MemoryAuthor, Result,
};
use crate::ports::Store;

fn invalid(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

/// The preference that switches one document off: it is no longer put in front of the agents.
/// Anything but `false` leaves it on.
fn enabled_key(kind: ContextKind) -> String {
    format!("memory.context.{}.enabled", kind.as_str())
}

pub fn enabled(store: &dyn Store, kind: ContextKind) -> bool {
    super::memory::enabled(store)
        && store
            .get_preference(&enabled_key(kind))
            .ok()
            .flatten()
            .is_none_or(|value| value != "false")
}

pub fn set_enabled(store: &dyn Store, kind: ContextKind, on: bool) -> Result<()> {
    store.set_preference(&enabled_key(kind), if on { "true" } else { "false" })
}

/// Where a document lives: a journal in a workspace, the user document with the developer.
fn scope_of(kind: ContextKind, workspace: Option<WorkspaceId>) -> Result<Option<WorkspaceId>> {
    if kind.per_workspace() {
        workspace
            .map(Some)
            .ok_or_else(|| invalid("the journal belongs to a workspace, and this chat has none"))
    } else {
        Ok(None)
    }
}

/// The document as it stands: version 0 and empty when nobody has written it.
pub fn read(
    store: &dyn Store,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> Result<ContextDoc> {
    let workspace = scope_of(kind, workspace)?;
    Ok(store
        .context_head(kind, workspace)?
        .unwrap_or_else(|| ContextDoc::empty(kind, workspace)))
}

/// The kept versions, the newest first.
pub fn history(
    store: &dyn Store,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> Result<Vec<ContextDoc>> {
    store.context_versions(kind, scope_of(kind, workspace)?)
}

/// Why a write did not go in, with what the writer needs to try again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The document moved on: here it is as it is now.
    Stale(ContextDoc),
    Invalid(String),
}

/// Replaces the document with `body`, when it is still at `base_version`.
pub fn write(
    store: &dyn Store,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
    base_version: i64,
    body: &str,
    by: MemoryAuthor,
) -> std::result::Result<ContextDoc, Refusal> {
    let invalid = |error: Error| Refusal::Invalid(error.message);
    let workspace = scope_of(kind, workspace).map_err(invalid)?;
    let body = body.trim();
    let tokens = estimate_tokens(body);
    if tokens > kind.max_tokens() {
        return Err(Refusal::Invalid(format!(
            "the {} document is {tokens} tokens and may have at most {}: consolidate it (merge what repeats, drop what is stale, keep references instead of contents) and write again",
            kind.as_str(),
            kind.max_tokens()
        )));
    }
    refuse_secrets(body).map_err(invalid)?;
    let now = now_rfc3339().map_err(invalid)?;
    match store
        .context_write(kind, workspace, base_version, body, by, &now, KEPT_VERSIONS)
        .map_err(invalid)?
    {
        ContextWrite::Written(doc) => Ok(doc),
        ContextWrite::Stale(current) => Err(Refusal::Stale(current)),
    }
}

/// Puts an earlier version back, as a new version written by the developer.
pub fn restore(
    store: &dyn Store,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
    version: i64,
) -> Result<ContextDoc> {
    let earlier = history(store, kind, workspace)?
        .into_iter()
        .find(|doc| doc.version == version)
        .ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                format!("version {version} is no longer kept"),
            )
        })?;
    let current = read(store, kind, workspace)?;
    write(
        store,
        kind,
        workspace,
        current.version,
        &earlier.body,
        MemoryAuthor::Developer,
    )
    .map_err(|refusal| match refusal {
        Refusal::Stale(_) => invalid("the document changed meanwhile; try again"),
        Refusal::Invalid(message) => invalid(message),
    })
}

/// What a chat has been given of each document, by version, so each message carries only what
/// changed since.
pub type Seen = HashMap<ContextKind, i64>;

/// The documents the agent of a chat does not have yet (or has an older version of), as text to
/// put ahead of the person's message; `None` when it is up to date.
///
/// It goes at the end of the prompt, as a new message, so everything before it stays as it was and
/// the prompt cache of the conversation is not broken. The older copy stays in the history; the
/// text says the latest one wins. A process that starts anew, or a conversation whose history was
/// compacted away, starts from nothing and is given the documents again.
pub fn update_for(
    store: &dyn Store,
    workspace: Option<WorkspaceId>,
    seen: &mut Seen,
) -> Option<String> {
    let mut parts = Vec::new();
    for kind in ContextKind::ALL {
        if !enabled(store, kind) {
            continue;
        }
        let Ok(doc) = read(store, kind, workspace) else {
            continue;
        };
        let known = seen.get(&kind).copied();
        // Nobody has written it and the agent was never told otherwise: nothing to say.
        if doc.version == 0 && known.is_none() {
            continue;
        }
        if known == Some(doc.version) {
            continue;
        }
        seen.insert(kind, doc.version);
        let body = if doc.body.is_empty() {
            "(empty)"
        } else {
            doc.body.as_str()
        };
        parts.push(format!(
            "<{name} version=\"{version}\" max_tokens=\"{max}\">\n{body}\n</{name}>\n",
            name = kind.as_str(),
            version = doc.version,
            max = kind.max_tokens(),
        ));
    }
    if parts.is_empty() {
        return None;
    }
    Some(format!(
        "[Ataraxia contextual memory] Notes kept for you across conversations. If this appears more than once in the conversation, the latest copy replaces the earlier ones. User is who the developer is and how to work with them (every workspace); Journal is your trajectory in this workspace and where to pick things up again. Update them with `memory_context_put`, giving the version you read. When you start a subagent, paste what it needs from them into its prompt: it does not see them.\n{}\n",
        parts.join("")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::sqlite::SqliteStore;
    use uuid::Uuid;

    fn store() -> SqliteStore {
        SqliteStore::open_in_memory().unwrap()
    }

    fn workspace() -> Option<WorkspaceId> {
        Some(WorkspaceId(Uuid::new_v4()))
    }

    #[test]
    fn an_unwritten_document_reads_as_empty_version_zero() {
        let store = store();
        let doc = read(&store, ContextKind::User, None).unwrap();
        assert_eq!((doc.version, doc.body.as_str()), (0, ""));
    }

    #[test]
    fn the_journal_needs_a_workspace_and_user_ignores_it() {
        let store = store();
        assert!(read(&store, ContextKind::Journal, None).is_err());
        assert!(read(&store, ContextKind::User, workspace()).is_ok());
    }

    #[test]
    fn a_write_over_the_limit_is_refused_with_the_count() {
        let store = store();
        let body = "a".repeat(ContextKind::User.max_tokens() * 3 + 1);
        let Err(Refusal::Invalid(message)) = write(
            &store,
            ContextKind::User,
            None,
            0,
            &body,
            MemoryAuthor::Agent,
        ) else {
            panic!("refused");
        };
        assert!(message.contains("1001 tokens"), "{message}");
        assert!(message.contains("at most 1000"), "{message}");
    }

    #[test]
    fn a_secret_is_refused_as_in_every_memory() {
        let store = store();
        let result = write(
            &store,
            ContextKind::User,
            None,
            0,
            "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
            MemoryAuthor::Agent,
        );
        assert!(matches!(result, Err(Refusal::Invalid(_))));
    }

    #[test]
    fn two_writers_from_the_same_version_do_not_overwrite_each_other() {
        let store = store();
        write(
            &store,
            ContextKind::User,
            None,
            0,
            "base",
            MemoryAuthor::Agent,
        )
        .unwrap();
        write(
            &store,
            ContextKind::User,
            None,
            1,
            "first writer",
            MemoryAuthor::Agent,
        )
        .unwrap();
        let Err(Refusal::Stale(current)) = write(
            &store,
            ContextKind::User,
            None,
            1,
            "second writer",
            MemoryAuthor::Agent,
        ) else {
            panic!("the second writer is stale");
        };
        assert_eq!(
            (current.version, current.body.as_str()),
            (2, "first writer")
        );
    }

    #[test]
    fn restoring_puts_an_old_text_back_as_a_new_version() {
        let store = store();
        write(
            &store,
            ContextKind::User,
            None,
            0,
            "keep me",
            MemoryAuthor::Agent,
        )
        .unwrap();
        write(&store, ContextKind::User, None, 1, "", MemoryAuthor::Agent).unwrap();
        let restored = restore(&store, ContextKind::User, None, 1).unwrap();
        assert_eq!((restored.version, restored.body.as_str()), (3, "keep me"));
        assert_eq!(restored.updated_by, MemoryAuthor::Developer);
    }

    #[test]
    fn an_agent_is_given_a_document_once_and_again_only_when_it_changes() {
        let store = store();
        let workspace = workspace();
        let mut seen = Seen::new();
        assert!(
            update_for(&store, workspace, &mut seen).is_none(),
            "nothing written yet"
        );

        write(
            &store,
            ContextKind::User,
            None,
            0,
            "prefers Portuguese",
            MemoryAuthor::Agent,
        )
        .unwrap();
        let first = update_for(&store, workspace, &mut seen).expect("the new document");
        assert!(first.contains("prefers Portuguese"));
        assert!(first.contains("<user version=\"1\""));
        assert!(
            update_for(&store, workspace, &mut seen).is_none(),
            "an unchanged document is not repeated"
        );

        write(
            &store,
            ContextKind::Journal,
            workspace,
            0,
            "migrating settings",
            MemoryAuthor::Agent,
        )
        .unwrap();
        let next = update_for(&store, workspace, &mut seen).expect("only the journal changed");
        assert!(next.contains("migrating settings"));
        assert!(!next.contains("prefers Portuguese"));
    }

    #[test]
    fn a_journal_is_not_given_to_a_chat_of_another_workspace() {
        let store = store();
        let mine = workspace();
        write(
            &store,
            ContextKind::Journal,
            mine,
            0,
            "mine",
            MemoryAuthor::Agent,
        )
        .unwrap();
        let mut elsewhere = Seen::new();
        assert!(update_for(&store, workspace(), &mut elsewhere).is_none());
    }

    #[test]
    fn a_document_switched_off_is_not_given() {
        let store = store();
        write(
            &store,
            ContextKind::User,
            None,
            0,
            "about me",
            MemoryAuthor::Agent,
        )
        .unwrap();
        set_enabled(&store, ContextKind::User, false).unwrap();
        assert!(update_for(&store, None, &mut Seen::new()).is_none());
        set_enabled(&store, ContextKind::User, true).unwrap();
        assert!(update_for(&store, None, &mut Seen::new()).is_some());
    }
}

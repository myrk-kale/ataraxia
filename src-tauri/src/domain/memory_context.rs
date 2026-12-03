//! Contextual memory: documents that are always in the context of the agent, with a size limit,
//! rewritten in full each time. The notes of the graph (see [`super::memory`]) are what an agent
//! looks up; these are what it already has in front of it.

use serde::{Deserialize, Serialize};

use super::ids::WorkspaceId;
use super::memory::MemoryAuthor;

/// The two contextual documents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContextKind {
    /// Who the developer is and how to work with them. The only global memory.
    User,
    /// The agent's trajectory in a workspace, and where to pick things up again.
    Journal,
}

impl ContextKind {
    pub const ALL: [Self; 2] = [Self::User, Self::Journal];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Journal => "journal",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }

    /// Whether the document belongs to a workspace (the journal) or to the developer (user).
    pub fn per_workspace(self) -> bool {
        self == Self::Journal
    }

    /// The most the document may weigh, in tokens as [`estimate_tokens`] counts them.
    pub fn max_tokens(self) -> usize {
        match self {
            Self::User => 1_000,
            Self::Journal => 2_000,
        }
    }
}

/// One version of a contextual document. A document nobody has written is version 0 and empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDoc {
    pub kind: ContextKind,
    /// The workspace of a journal; `None` for the developer's own document.
    pub workspace_id: Option<WorkspaceId>,
    pub body: String,
    pub version: i64,
    pub updated_at: String,
    pub updated_by: MemoryAuthor,
}

impl ContextDoc {
    pub fn empty(kind: ContextKind, workspace_id: Option<WorkspaceId>) -> Self {
        Self {
            kind,
            workspace_id,
            body: String::new(),
            version: 0,
            updated_at: String::new(),
            updated_by: MemoryAuthor::Agent,
        }
    }

    pub fn tokens(&self) -> usize {
        estimate_tokens(&self.body)
    }
}

/// How a write ended: it went in as the next version, or the document had moved on and the write
/// was refused with the text as it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextWrite {
    Written(ContextDoc),
    Stale(ContextDoc),
}

/// How many versions of each document are kept, the current one included.
pub const KEPT_VERSIONS: usize = 20;

/// A conservative count of tokens: a token is rarely shorter than three characters, so this does
/// not under-count, and over-counting only makes a document consolidate a little earlier.
pub fn estimate_tokens(text: &str) -> usize {
    text.chars().count().div_ceil(3)
}

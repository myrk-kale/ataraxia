//! The checklist an agent keeps for its chat: what the developer asked and what it will do about
//! it. Ataraxia holds the list, so it can tell the agent, when its turn ends, that items are open.

use serde::{Deserialize, Serialize};

/// Where an item stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChecklistStatus {
    Pending,
    InProgress,
    Done,
    /// Only the developer can unblock it: the agent asked them.
    Blocked,
    /// No longer needed.
    Dropped,
}

impl ChecklistStatus {
    /// Whether the agent still has this to do.
    pub fn is_open(self) -> bool {
        matches!(self, Self::Pending | Self::InProgress)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Done => "done",
            Self::Blocked => "blocked",
            Self::Dropped => "dropped",
        }
    }
}

/// Who an item came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChecklistOrigin {
    /// Something the developer asked for.
    Developer,
    /// A step the agent decided on.
    Plan,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ChecklistItem {
    pub id: String,
    pub text: String,
    pub status: ChecklistStatus,
    pub origin: ChecklistOrigin,
}

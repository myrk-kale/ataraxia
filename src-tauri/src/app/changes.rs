//! The list of files a chat's agent changed, shown in the chat when its work is over.
//!
//! When a turn ends and nothing is queued, the chat gets a summary of what the agent changed
//! since the last summary it showed, built from the checkpoints the turns recorded (so what the
//! person edited between turns is not in it). The first summary of a chat covers everything it did
//! until then. A summary is kept with the revisions it compares, so it can be shown again and a
//! file's diff can be read from it.

use std::collections::HashSet;

use uuid::Uuid;

use super::engine::Engine;
use crate::domain::ids::{RepositoryId, SessionId, WorktreeId};
use crate::domain::{
    ChangeRepo, ChangeSummary, ChangedFile, CheckpointSource, Error, ErrorCode, InsightEvent,
    Result,
};

/// How many summaries a chat keeps (the newest).
const KEEP: usize = 40;
/// The most a file's diff reads, in bytes: past that it is shown cut, not whole.
const MAX_DIFF_BYTES: usize = 600_000;

fn summaries_key(session_id: SessionId) -> String {
    format!("changes:{}", session_id.0)
}

fn marker_key(session_id: SessionId) -> String {
    format!("changes-seq:{}", session_id.0)
}

impl Engine {
    /// Every summary of the chat, oldest first.
    pub fn change_summaries(&self, session_id: SessionId) -> Result<Vec<ChangeSummary>> {
        let Some(raw) = self.db.get_preference(&summaries_key(session_id))? else {
            return Ok(Vec::new());
        };
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    /// Adds the summary of what the agent changed since the last one, if it changed anything.
    /// Called when a turn of the chat ends with nothing queued behind it.
    pub(crate) fn summarize_changes(&self, session_id: SessionId, turn_id: &str) -> Result<()> {
        let marker: u32 = self
            .db
            .get_preference(&marker_key(session_id))?
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let fresh: Vec<_> = self
            .db
            .list_checkpoints(session_id)?
            .into_iter()
            .filter(|checkpoint| {
                checkpoint.source == CheckpointSource::Turn && checkpoint.seq > marker
            })
            .collect();
        let Some(last_seq) = fresh.iter().map(|checkpoint| checkpoint.seq).max() else {
            return Ok(());
        };

        // One entry for each repository the turns changed, from the first base to the last head.
        let mut order: Vec<RepositoryId> = Vec::new();
        for checkpoint in &fresh {
            if !order.contains(&checkpoint.repository_id) {
                order.push(checkpoint.repository_id);
            }
        }
        let mut repositories = Vec::new();
        for repository_id in order {
            let group: Vec<_> = fresh
                .iter()
                .filter(|checkpoint| checkpoint.repository_id == repository_id)
                .collect();
            let (Some(first), Some(last)) = (group.first(), group.last()) else {
                continue;
            };
            let touched: HashSet<&str> = group
                .iter()
                .flat_map(|checkpoint| checkpoint.files.iter())
                .flat_map(|file| {
                    std::iter::once(file.path.as_str()).chain(file.old_path.as_deref())
                })
                .collect();
            let Some(worktree) = self.db.get_worktree(first.worktree_id)? else {
                continue;
            };
            let files: Vec<ChangedFile> = self
                .git
                .changed_files(&worktree.path, &first.base_rev, &last.head_rev)?
                .into_iter()
                .filter(|file| touched.contains(file.path.as_str()))
                .collect();
            if files.is_empty() {
                continue;
            }
            let name = self
                .db
                .get_repository(repository_id)?
                .map(|repository| repository.name)
                .unwrap_or_default();
            repositories.push(
                ChangeRepo {
                    repository_id,
                    worktree_id: first.worktree_id,
                    name,
                    base_rev: first.base_rev.clone(),
                    head_rev: last.head_rev.clone(),
                    files,
                    omitted: 0,
                }
                .capped(),
            );
        }

        // The marker moves even when the changes cancelled each other out: they were looked at.
        self.db
            .set_preference(&marker_key(session_id), &last_seq.to_string())?;
        if repositories.is_empty() {
            return Ok(());
        }
        let mut all = self.change_summaries(session_id)?;
        all.push(ChangeSummary {
            id: Uuid::new_v4().to_string(),
            session_id,
            turn_id: Some(turn_id.to_string()),
            created_at: crate::domain::time::now_rfc3339()?,
            repositories,
        });
        if all.len() > KEEP {
            all.drain(..all.len() - KEEP);
        }
        let raw = serde_json::to_string(&all)
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        self.db.set_preference(&summaries_key(session_id), &raw)?;
        self.sink
            .emit_insight(InsightEvent::ChangeSummary { session_id });
        Ok(())
    }

    /// The unified diff of one file of a summary (hunks with three lines of context). Only a file
    /// of a summary the chat kept can be read, so the revisions asked for are never taken on trust.
    pub fn change_diff(
        &self,
        session_id: SessionId,
        worktree_id: WorktreeId,
        base_rev: &str,
        head_rev: &str,
        path: &str,
    ) -> Result<String> {
        let known = self
            .change_summaries(session_id)?
            .into_iter()
            .any(|summary| {
                summary.repositories.iter().any(|repo| {
                    repo.worktree_id == worktree_id
                        && repo.base_rev == base_rev
                        && repo.head_rev == head_rev
                        && repo
                            .files
                            .iter()
                            .any(|file| file.path == path && !file.binary)
                })
            });
        if !known {
            return Err(Error::new(
                ErrorCode::NotFound,
                "that change is not in the chat",
            ));
        }
        let worktree = self
            .db
            .get_worktree(worktree_id)?
            .ok_or_else(|| Error::new(ErrorCode::NotFound, "worktree not found"))?;
        let mut diff = self
            .git
            .diff_file(&worktree.path, base_rev, head_rev, path)?;
        if diff.len() > MAX_DIFF_BYTES {
            let mut cut = MAX_DIFF_BYTES;
            while !diff.is_char_boundary(cut) {
                cut -= 1;
            }
            diff.truncate(cut);
            diff.push_str("\n\\ diff cut: too large to show whole\n");
        }
        Ok(diff)
    }
}

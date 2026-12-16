//! The checkpoint a chat hangs decisions and comments on before it has changed any code.

use uuid::Uuid;

use super::engine::Engine;
use crate::domain::{ArtifactStatus, CheckpointSource, Result};

impl Engine {
    /// A manual checkpoint with no changes: the anchor for artifacts of a chat that has not
    /// produced any yet.
    pub(crate) fn baseline_checkpoint(
        &self,
        session: &crate::domain::ChatSession,
    ) -> Result<crate::domain::Checkpoint> {
        let target = self.target_of(session, None)?;
        let root = target.path.clone();
        let head = self.git.snapshot(
            &root,
            &format!("manual/{}/{}", session.id.0, Uuid::new_v4().simple()),
        )?;
        let base = self.git.head_rev(&root).unwrap_or_else(|_| head.clone());
        let checkpoint =
            self.create_checkpoint(session, &target, base, head, CheckpointSource::Manual, None)?;
        let _ = self
            .db
            .update_checkpoint_status(checkpoint.id, ArtifactStatus::Ready);
        Ok(checkpoint)
    }
}

impl crate::api::Anchor for Engine {
    fn baseline(
        &self,
        session: crate::domain::ids::SessionId,
    ) -> Result<crate::domain::Checkpoint> {
        let session = self.session(session)?;
        self.baseline_checkpoint(&session)
    }
}

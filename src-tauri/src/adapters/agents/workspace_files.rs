//! A folder for each workspace that belongs to no repository and that the developer never sees in
//! Ataraxia: where an agent puts what is not a natural part of any of them (helper scripts, notes,
//! downloads, generated data). It sits with the user's own configuration, not in the app's data
//! folder, because an agent that searches wide on a Mac walks through `~/Library`, where macOS asks
//! the developer to allow access to other apps' data.

use std::path::{Path, PathBuf};

use crate::domain::ids::WorkspaceId;

/// Where the folder of a workspace is, under the user's Ataraxia configuration folder.
pub fn path(config_root: &Path, workspace: WorkspaceId) -> PathBuf {
    config_root.join("workspaces").join(workspace.0.to_string())
}

/// The folder of a workspace, made when it is not there yet and open to its owner alone. `None`
/// when it cannot be made: the chat goes on without it.
pub fn ensure(config_root: &Path, workspace: WorkspaceId) -> Option<PathBuf> {
    let dir = path(config_root, workspace);
    std::fs::create_dir_all(&dir).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir.canonicalize().ok().filter(|dir| dir.is_dir())
}

/// Takes the folder of a workspace away with the workspace.
pub fn forget(config_root: &Path, workspace: WorkspaceId) {
    let _ = std::fs::remove_dir_all(path(config_root, workspace));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_directory() -> PathBuf {
        std::env::temp_dir().join(format!("ataraxia-workspace-files-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn a_workspace_gets_its_own_private_folder_that_goes_with_it() {
        let root = temporary_directory();
        let (one, other) = (WorkspaceId::new(), WorkspaceId::new());
        let dir = ensure(&root, one).expect("folder");
        assert!(dir.is_dir());
        assert_ne!(Some(dir.clone()), ensure(&root, other));
        // Asked again, it is the same folder with what the agent left in it.
        std::fs::write(dir.join("notes.md"), "kept").expect("write");
        assert_eq!(ensure(&root, one), Some(dir.clone()));
        assert_eq!(
            std::fs::read_to_string(dir.join("notes.md")).expect("read"),
            "kept"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&dir)
                .expect("metadata")
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "no one else can open it");
        }

        forget(&root, one);
        assert!(!dir.exists());
        assert!(
            path(&root, other).exists(),
            "another workspace keeps its own"
        );
        std::fs::remove_dir_all(root).expect("clean");
    }

    #[test]
    fn a_folder_that_cannot_be_made_is_none_and_not_an_error() {
        let root = temporary_directory();
        std::fs::write(&root, "a file where the folder would go").expect("write");
        assert_eq!(ensure(&root, WorkspaceId::new()), None);
        std::fs::remove_file(root).expect("clean");
    }
}

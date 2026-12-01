//! What the app sees of the workers' worktrees: which files each changed since it joined, and
//! where two of them are on the same file. This is read from git, not from what the agents say, so
//! it is true without anybody reporting it.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{Board, Seat};
use crate::app::engine::Engine;
use crate::domain::FileChange;
use crate::domain::ids::{RepositoryId, SessionId};
use crate::domain::workbench::{is_generated, ranges_touch};

/// How long what a worktree changed is trusted before git is asked again.
const ACTIVITY_TTL: Duration = Duration::from_secs(4);
/// The most files read for one agent.
const MAX_FILES: usize = 400;
/// File rows sent to the window.
const MAX_ROWS: usize = 150;

/// Where one repository of an agent's chat is, and the two commits its changes lie between.
#[derive(Debug, Clone)]
struct Spot {
    repository_id: RepositoryId,
    dir: PathBuf,
    base: String,
    now: String,
}

/// One file an agent changed since it joined the run.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Touch {
    pub repository_id: RepositoryId,
    pub repository: String,
    pub path: String,
    pub change: FileChange,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Activity {
    pub(super) files: Vec<Touch>,
    spots: Vec<Spot>,
    pub(super) branch: Option<String>,
    pub(super) problem: Option<String>,
}

/// The agents that changed one file, with the repository it is in.
type Group = (String, RepositoryId, Vec<(SessionId, Touch)>);

/// How serious it is that more than one agent is on a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Severity {
    /// One agent.
    Clear,
    /// Several agents, in other parts of the file.
    Shared,
    /// The same lines, or one deleted what the other changed: git will not merge it alone.
    Collision,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toucher {
    pub session_id: SessionId,
    pub change: FileChange,
    pub additions: u32,
    pub deletions: u32,
    /// Lines of the file as it was that this agent changed; read only when the file is shared.
    pub ranges: Vec<[u32; 2]>,
    /// Its changes are on top of another agent's, or git cannot merge them (see `destructive`).
    pub clash: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub repository_id: RepositoryId,
    pub repository: String,
    pub path: String,
    /// A lockfile or the like: regenerate it when the work is joined, do not merge it by hand.
    pub generated: bool,
    pub severity: Severity,
    /// One agent deleted the file, or it is binary: git cannot merge what several did to it.
    pub destructive: bool,
    pub touchers: Vec<Toucher>,
}

impl Engine {
    pub(super) fn activity_of(&self, seat: &Seat) -> Arc<Activity> {
        if let Some((at, activity)) = self.workbench.activity.lock().get(&seat.session.id)
            && at.elapsed() < ACTIVITY_TTL
        {
            return Arc::clone(activity);
        }
        let fresh = Arc::new(self.read_activity(seat));
        self.workbench
            .activity
            .lock()
            .insert(seat.session.id, (Instant::now(), Arc::clone(&fresh)));
        fresh
    }

    fn read_activity(&self, seat: &Seat) -> Activity {
        let mut activity = Activity {
            branch: seat.member.branch.clone().or_else(|| {
                self.db
                    .get_worktree(seat.session.worktree_id)
                    .ok()
                    .flatten()
                    .and_then(|worktree| worktree.branch)
            }),
            ..Activity::default()
        };
        let targets = match self.session_targets(&seat.session) {
            Ok(targets) => targets,
            Err(error) => {
                activity.problem = Some(error.message);
                return activity;
            }
        };
        for target in targets {
            let Some(base) = seat.member.base.get(&target.repository_id.0.to_string()) else {
                continue;
            };
            let name = self
                .db
                .get_repository(target.repository_id)
                .ok()
                .flatten()
                .map(|repository| repository.name)
                .unwrap_or_default();
            let keep = format!("workbench/{}/{}", seat.session.id.0, target.repository_id.0);
            let now = match self.git.snapshot(&target.path, &keep) {
                Ok(rev) => rev,
                Err(error) => {
                    activity.problem = Some(error.message);
                    continue;
                }
            };
            match self.git.changed_files(&target.path, base, &now) {
                Ok(files) => {
                    for file in files {
                        if activity.files.len() >= MAX_FILES {
                            break;
                        }
                        activity.files.push(Touch {
                            repository_id: target.repository_id,
                            repository: name.clone(),
                            path: file.path,
                            change: file.change,
                            additions: file.additions,
                            deletions: file.deletions,
                            binary: file.binary,
                        });
                    }
                }
                Err(error) => {
                    activity.problem = Some(error.message);
                    continue;
                }
            }
            activity.spots.push(Spot {
                repository_id: target.repository_id,
                dir: target.path,
                base: base.clone(),
                now,
            });
        }
        activity
    }

    /// The lines of a file, as it was, that an agent changed.
    fn ranges_of(
        &self,
        activity: &Activity,
        repository: RepositoryId,
        path: &str,
    ) -> Vec<(u32, u32)> {
        let Some(spot) = activity
            .spots
            .iter()
            .find(|spot| spot.repository_id == repository)
        else {
            return Vec::new();
        };
        self.git
            .changed_ranges(&spot.dir, &spot.base, &spot.now, &[path.to_string()])
            .map(|hunks| {
                hunks
                    .into_iter()
                    .map(|hunk| {
                        let start = hunk.old_start.max(1);
                        (start, start + hunk.old_len.max(1) - 1)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Every file a worker changed, and who else is on it. The manager's own checkout is not
    /// watched: it changes when it joins the work, which is not an overlap.
    pub(super) fn file_rows(&self, board: &Board) -> Vec<FileRow> {
        let activities: Vec<(SessionId, Arc<Activity>)> = board
            .workers()
            .map(|seat| (seat.session.id, self.activity_of(seat)))
            .collect();
        let mut groups: BTreeMap<(String, String), Group> = BTreeMap::new();
        for (id, activity) in &activities {
            for touch in &activity.files {
                groups
                    .entry((touch.repository_id.0.to_string(), touch.path.clone()))
                    .or_insert_with(|| (touch.repository.clone(), touch.repository_id, Vec::new()))
                    .2
                    .push((*id, touch.clone()));
            }
        }
        let mut rows: Vec<FileRow> = Vec::new();
        for ((_, path), (repository, repository_id, touches)) in groups {
            let generated = is_generated(&path);
            let shared = touches.len() >= 2;
            let mut severity = if shared {
                Severity::Shared
            } else {
                Severity::Clear
            };
            let mut touchers: Vec<Toucher> = Vec::new();
            let mut all_ranges: Vec<Vec<(u32, u32)>> = Vec::new();
            for (id, touch) in &touches {
                let ranges = if shared && !touch.binary && !generated {
                    activities
                        .iter()
                        .find(|(owner, _)| owner == id)
                        .map(|(_, activity)| self.ranges_of(activity, repository_id, &path))
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                touchers.push(Toucher {
                    session_id: *id,
                    change: touch.change,
                    additions: touch.additions,
                    deletions: touch.deletions,
                    ranges: ranges.iter().map(|&(a, b)| [a, b]).collect(),
                    clash: false,
                });
                all_ranges.push(ranges);
            }
            let destructive = shared
                && !generated
                && touches
                    .iter()
                    .any(|(_, touch)| touch.change == FileChange::Deleted || touch.binary);
            if shared && !generated {
                for (i, toucher) in touchers.iter_mut().enumerate() {
                    toucher.clash = destructive
                        || (0..all_ranges.len())
                            .any(|j| j != i && ranges_touch(&all_ranges[i], &all_ranges[j]));
                }
                if touchers.iter().any(|toucher| toucher.clash) {
                    severity = Severity::Collision;
                }
            }
            rows.push(FileRow {
                repository_id,
                repository,
                path,
                generated,
                severity,
                destructive,
                touchers,
            });
        }
        let rank = |severity: Severity| match severity {
            Severity::Collision => 0,
            Severity::Shared => 1,
            Severity::Clear => 2,
        };
        rows.sort_by(|a, b| {
            rank(a.severity)
                .cmp(&rank(b.severity))
                .then(b.touchers.len().cmp(&a.touchers.len()))
                .then(a.path.cmp(&b.path))
        });
        rows.truncate(MAX_ROWS);
        rows
    }
}

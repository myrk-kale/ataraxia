//! User-owned schedules and persistent bots. The app owns their clock and run history;
//! agents only receive a turn when it is due. One job never overlaps itself.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::ids::SessionId;
use crate::domain::time::now_rfc3339;
use crate::domain::{
    ChatSession, Error, ErrorCode, InsightEvent, Result, SessionKind, SessionStatus,
};

use super::{Engine, schedule::unix_now};

const KEY: &str = "automations:v1";
const HISTORY_LIMIT: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum JobKind {
    Automation,
    Bot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobDraft {
    pub name: String,
    pub prompt: String,
    pub template: SessionId,
    pub kind: JobKind,
    pub enabled: bool,
    pub next_run: i64,
    /// A fixed interval; None runs once at next_run. No automatic expiry for user-owned jobs.
    pub every_secs: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub session: SessionId,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    #[serde(default)]
    pub turn: Option<String>,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    #[serde(flatten)]
    pub draft: JobDraft,
    /// Bots keep this conversation across runs and application restarts.
    pub bot_session: Option<SessionId>,
    pub runs: Vec<Run>,
    #[serde(default)]
    pub agent: Option<ChatSession>,
    #[serde(default)]
    pub worktrees: Vec<crate::domain::ids::WorktreeId>,
    #[serde(default)]
    pub last_error: Option<String>,
}

fn invalid(message: &str) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

impl Engine {
    pub fn automations(&self) -> Result<Vec<Job>> {
        let _held = self.automation_lock.lock();
        self.automations_read()
    }

    fn automations_read(&self) -> Result<Vec<Job>> {
        self.db.get_preference(KEY)?.map_or(Ok(Vec::new()), |text| {
            serde_json::from_str(&text)
                .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))
        })
    }

    fn automations_write(&self, jobs: &[Job]) -> Result<()> {
        let text = serde_json::to_string(jobs)
            .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
        self.db.set_preference(KEY, &text)
    }

    pub fn automation_save(&self, id: Option<&str>, mut draft: JobDraft) -> Result<Job> {
        draft.name = draft.name.trim().to_string();
        draft.prompt = draft.prompt.trim().to_string();
        if draft.name.is_empty() || draft.name.len() > 120 {
            return Err(invalid("Use a name of 1 to 120 bytes"));
        }
        if draft.prompt.is_empty() || draft.prompt.len() > 32_000 {
            return Err(invalid("Use instructions of 1 to 32000 bytes"));
        }
        if draft
            .every_secs
            .is_some_and(|every| !(60..=31_536_000).contains(&every))
        {
            return Err(invalid(
                "The interval must be between one minute and one year",
            ));
        }
        if draft.kind == JobKind::Bot && draft.every_secs.is_none() {
            return Err(invalid("A bot needs a check interval"));
        }
        if draft.next_run < 0 || draft.next_run > 253_402_300_799 {
            return Err(invalid("The next run is outside the supported date range"));
        }
        let _held = self.automation_lock.lock();
        let mut jobs = self.automations_read()?;
        let existing = id.and_then(|id| {
            jobs.iter()
                .find(|job| job.id == id && job.draft.template == draft.template)
        });
        let template = match self.db.get_session(draft.template)? {
            Some(session) => session,
            None => existing
                .and_then(|job| job.agent.clone())
                .ok_or_else(|| invalid("Choose an existing project chat"))?,
        };
        if template.kind != SessionKind::Chat {
            return Err(invalid(
                "Choose a user chat as the agent and project template",
            ));
        }
        let worktrees = if self.db.get_session(template.id)?.is_some() {
            self.db.session_worktrees(template.id)?
        } else {
            existing
                .map(|job| job.worktrees.clone())
                .unwrap_or_default()
        };
        let saved = if let Some(id) = id {
            let job = jobs
                .iter_mut()
                .find(|job| job.id == id)
                .ok_or_else(|| invalid("No such automation"))?;
            if job.runs.iter().any(|run| run.status == "running") {
                return Err(invalid("Stop the current run before editing"));
            }
            if job.draft.template != draft.template || job.draft.kind != draft.kind {
                job.bot_session = None;
            }
            job.draft = draft;
            job.agent = Some(template);
            job.worktrees = worktrees;
            job.last_error = None;
            job.clone()
        } else {
            if jobs.len() >= 100 {
                return Err(invalid("At most 100 automations and bots can be saved"));
            }
            let job = Job {
                id: Uuid::new_v4().to_string(),
                draft,
                bot_session: None,
                runs: Vec::new(),
                agent: Some(template),
                worktrees,
                last_error: None,
            };
            jobs.push(job.clone());
            job
        };
        self.automations_write(&jobs)?;
        Ok(saved)
    }

    pub fn automation_delete(&self, id: &str) -> Result<()> {
        let _held = self.automation_lock.lock();
        let mut jobs = self.automations_read()?;
        let job = jobs
            .iter()
            .find(|job| job.id == id)
            .ok_or_else(|| invalid("No such automation"))?;
        if job.runs.iter().any(|run| run.status == "running") {
            return Err(invalid("Stop the run before deleting its automation"));
        }
        jobs.retain(|job| job.id != id);
        self.automations_write(&jobs)
    }

    pub fn automation_stop(&self, id: &str) -> Result<()> {
        let _sending = self.sending.lock();
        let running = {
            let _held = self.automation_lock.lock();
            let mut jobs = self.automations_read()?;
            let job = jobs
                .iter_mut()
                .find(|job| job.id == id)
                .ok_or_else(|| invalid("No such automation"))?;
            job.draft.enabled = false;
            let running = job
                .runs
                .iter()
                .find(|run| run.status == "running")
                .map(|run| (run.session, run.id.clone()));
            self.automations_write(&jobs)?;
            running
        };
        if let Some((session, run_id)) = running {
            self.queue_set_paused(session, true)?;
            match self.runtime.cancel(&session, None) {
                Ok(()) => {}
                Err(error) if error.code == ErrorCode::NotFound => {}
                Err(error) => return Err(error),
            }
            self.automation_finish(id, &run_id, "stopped", None);
        }
        Ok(())
    }

    pub fn automation_run(self: &Arc<Self>, id: &str) -> Result<SessionId> {
        self.automation_launch(id, false)
    }

    fn automation_launch(self: &Arc<Self>, id: &str, scheduled: bool) -> Result<SessionId> {
        let (job_id, run_id, session, prompt) = {
            let _held = self.automation_lock.lock();
            let mut jobs = self.automations_read()?;
            let job = jobs
                .iter_mut()
                .find(|job| job.id == id)
                .ok_or_else(|| invalid("No such automation"))?;
            let now = unix_now();
            if scheduled && (!job.draft.enabled || job.draft.next_run > now) {
                return Err(invalid("This automation is not due"));
            }
            if job.runs.iter().any(|run| run.status == "running") {
                return Err(invalid("This automation already has a running turn"));
            }
            let kept = job
                .bot_session
                .filter(|_| job.draft.kind == JobKind::Bot)
                .map(|id| self.db.get_session(id))
                .transpose()?
                .flatten();
            let session = match kept {
                Some(session) => session,
                None => {
                    let source = match &job.agent {
                        Some(agent) => agent.clone(),
                        None => self.session(job.draft.template)?,
                    };
                    let mut session = source.clone();
                    session.id = SessionId::new();
                    session.title = if job.draft.kind == JobKind::Bot {
                        format!("Bot: {}", job.draft.name)
                    } else {
                        format!("Automation: {}", job.draft.name)
                    };
                    session.status = SessionStatus::Idle;
                    session.created_at = now_rfc3339()?;
                    session.updated_at = session.created_at.clone();
                    session.last_opened_at = None;
                    self.db.create_session(&session)?;
                    self.db.set_session_worktrees(session.id, &job.worktrees)?;
                    if job.draft.kind == JobKind::Bot {
                        job.bot_session = Some(session.id);
                    }
                    session
                }
            };
            if self.is_working(session.id) {
                return Err(invalid("The bot chat is busy"));
            }
            if self.queue(session.id).paused {
                return Err(invalid(
                    "The bot queue is held. Open its chat and resume the queue before running.",
                ));
            }
            job.last_error = None;
            let run_id = Uuid::new_v4().to_string();
            job.runs.push(Run {
                id: run_id.clone(),
                session: session.id,
                started_at: now,
                finished_at: None,
                turn: None,
                status: "running".into(),
                error: None,
            });
            if job.runs.len() > HISTORY_LIMIT {
                job.runs.remove(0);
            }
            if scheduled {
                if let Some(every) = job.draft.every_secs {
                    job.draft.next_run = now + every;
                } else {
                    job.draft.enabled = false;
                }
            }
            let prompt = if job.draft.kind == JobKind::Bot {
                format!(
                    "[Persistent bot: {}]\nYour ongoing objective:\n{}\n\nCheck the current state, continue useful work toward this objective and report what changed. Keep your conclusions in this conversation. Use Ataraxia memory for durable project facts. Finish this check when there is no useful work; Ataraxia schedules the next one. Hold the queue if you need the developer. Do not create timers or scheduled prompts of your own.",
                    job.draft.name, job.draft.prompt
                )
            } else {
                job.draft.prompt.clone()
            };
            let job_id = job.id.clone();
            self.automations_write(&jobs)?;
            (job_id, run_id, session, prompt)
        };
        if let Some(workspace_id) = session.workspace_id {
            self.sink
                .emit_insight(InsightEvent::Sessions { workspace_id });
        }
        let session_id = session.id;
        let engine = Arc::clone(self);
        std::thread::spawn(move || {
            let _sending = engine.sending.lock();
            let active = engine.automations().is_ok_and(|jobs| {
                jobs.iter().any(|job| {
                    job.id == job_id
                        && job
                            .runs
                            .iter()
                            .any(|run| run.id == run_id && run.status == "running")
                })
            });
            if !active {
                return;
            }
            let start = engine
                .ensure_chat_worktree(session.id)
                .and_then(|_| engine.session(session.id))
                .and_then(|session| {
                    engine.runtime.start_session(&session).and_then(|()| {
                        if engine.queue(session.id).paused {
                            return Err(invalid("The queue was held while the agent was starting. Inspect its chat before resuming."));
                        }
                        engine.turn_started(session.id);
                        // Only the desktop saves job instructions. Agent-created schedules and
                        // monitor notices use the untrusted queue path instead.
                        engine.runtime.prompt_with_images(&session.id, &prompt, Vec::new())
                    })
                });
            match start {
                Ok(turn) => {
                    let _held = engine.automation_lock.lock();
                    let result = (|| {
                        let mut jobs = engine.automations_read()?;
                        if let Some(job) = jobs.iter_mut().find(|job| job.id == job_id)
                            && let Some(run) = job.runs.iter_mut().find(|run| run.id == run_id)
                        {
                            run.turn = Some(turn.0.to_string());
                        }
                        engine.automations_write(&jobs)
                    })();
                    if let Err(error) = result {
                        eprintln!("ataraxia: could not save automation turn: {error}");
                    }
                }
                Err(error) => {
                    engine.automation_finish(&job_id, &run_id, "failed", Some(&error.message))
                }
            }
        });
        Ok(session_id)
    }

    fn automation_finish(&self, id: &str, run_id: &str, status: &str, error: Option<&str>) {
        let _held = self.automation_lock.lock();
        let result = (|| {
            let mut jobs = self.automations_read()?;
            if let Some(job) = jobs.iter_mut().find(|job| job.id == id)
                && let Some(run) = job
                    .runs
                    .iter_mut()
                    .find(|run| run.id == run_id && run.status == "running")
            {
                run.status = status.into();
                run.error = error.map(str::to_string);
                run.finished_at = Some(unix_now());
                if status != "succeeded" {
                    job.draft.enabled = false;
                }
            }
            self.automations_write(&jobs)
        })();
        if let Err(error) = result {
            eprintln!("ataraxia: could not save automation outcome: {error}");
        }
    }

    pub(crate) fn automation_turn_done(&self, session: SessionId, turn: &str, ok: bool) {
        // Prompt dispatch and binding its TurnId must finish before its completion is handled.
        let _sending = self.sending.lock();
        let jobs = self.automations().unwrap_or_default();
        for job in jobs {
            for run in job.runs.iter().filter(|run| {
                run.session == session
                    && run.status == "running"
                    && run.turn.as_deref() == Some(turn)
            }) {
                self.automation_finish(
                    &job.id,
                    &run.id,
                    if ok { "succeeded" } else { "stopped" },
                    None,
                );
            }
        }
    }

    /// Recovery is deliberately conservative: a turn left running on disk is not replayed.
    pub(crate) fn automations_recover(&self) -> Result<()> {
        let _held = self.automation_lock.lock();
        let mut jobs = self.automations_read()?;
        for job in &mut jobs {
            for run in job.runs.iter_mut().filter(|run| run.status == "running") {
                run.status = "interrupted".into();
                run.finished_at = Some(unix_now());
                run.error =
                    Some("Ataraxia closed during this run. Check the chat before resuming.".into());
                job.draft.enabled = false;
            }
        }
        self.automations_write(&jobs)
    }

    pub(crate) fn automations_tick(self: &Arc<Self>) {
        let Ok(jobs) = self.automations() else { return };
        for job in jobs.into_iter().filter(|job| {
            job.draft.enabled
                && job.draft.next_run <= unix_now()
                && !job.runs.iter().any(|run| run.status == "running")
        }) {
            if let Err(error) = self.automation_launch(&job.id, true) {
                if error.message == "The bot chat is busy" {
                    continue;
                }
                let _held = self.automation_lock.lock();
                if let Ok(mut jobs) = self.automations_read() {
                    if let Some(saved) = jobs.iter_mut().find(|saved| saved.id == job.id) {
                        saved.draft.enabled = false;
                        saved.last_error = Some(error.message.clone());
                    }
                    if let Err(error) = self.automations_write(&jobs) {
                        eprintln!("ataraxia: could not pause automation: {error}");
                    }
                }
            }
        }
    }
}

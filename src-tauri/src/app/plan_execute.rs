//! Plan & Execute orchestration: structured planning, per-step snapshot isolation,
//! Virtual PR diffs, and prompt briefings for chats running in Plan & Execute mode.

use std::collections::{BTreeMap, HashMap, HashSet};

use parking_lot::Mutex;
use serde_json::Value;
use uuid::Uuid;

use super::engine::Engine;
use crate::domain::ids::{SessionId, WorktreeId};
use crate::domain::plan_execute::{
    KEEP_RUNS, MAX_STEP_FILES, MAX_STEPS, PlanDocument, PlanPhase, PlanRun, PlanStep,
    PlanStepStatus,
};
use crate::domain::time::now_rfc3339;
use crate::domain::{
    ChangeRepo, ChangedFile, ChatItem, ChatRole, CheckpointSource, Error, ErrorCode, InsightEvent,
    Result, SessionKind,
};
use crate::ports::Database;

/// Maximum unified diff size served for a single file in a Virtual PR.
const MAX_DIFF_BYTES: usize = 600_000;
const MAX_TITLE: usize = 160;
const MAX_OVERVIEW: usize = 12_000;
const MAX_BODY: usize = 30_000;
const MAX_STEP_ID: usize = 32;
const MAX_LIST_ITEMS: usize = 24;
const MAX_LINE_ITEM: usize = 400;

/// Serializes read-modify-write updates on a chat's Plan & Execute runs.
#[derive(Default)]
pub(crate) struct State {
    write: Mutex<()>,
}

fn runs_key(session_id: SessionId) -> String {
    format!("plan_execute:{}", session_id.0)
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Invalid, message)
}

fn read_runs(db: &dyn Database, session_id: SessionId) -> Result<Vec<PlanRun>> {
    let Some(raw) = db.get_preference(&runs_key(session_id))? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn write_runs(db: &dyn Database, session_id: SessionId, runs: &mut Vec<PlanRun>) -> Result<()> {
    if runs.len() > KEEP_RUNS {
        runs.drain(..runs.len() - KEEP_RUNS);
    }
    let raw = serde_json::to_string(runs)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    db.set_preference(&runs_key(session_id), &raw)
}

fn clean_line(value: &str, max: usize, field: &str) -> Result<String> {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return Err(invalid(format!("`{field}` is required")));
    }
    if text.chars().count() > max {
        return Err(invalid(format!(
            "`{field}` must be at most {max} characters"
        )));
    }
    Ok(text)
}

fn clean_block(value: &str, max: usize, field: &str) -> Result<String> {
    let text = value.trim();
    if text.chars().count() > max {
        return Err(invalid(format!(
            "`{field}` must be at most {max} characters"
        )));
    }
    Ok(text.to_string())
}

fn clean_optional_block(args: &Value, field: &str, max: usize) -> Result<Option<String>> {
    let Some(raw) = args.get(field).and_then(Value::as_str) else {
        return Ok(None);
    };
    let text = raw.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > max {
        return Err(invalid(format!(
            "`{field}` must be at most {max} characters"
        )));
    }
    Ok(Some(text.to_string()))
}

fn clean_string_list(args: &Value, field: &str, max_items: usize) -> Result<Vec<String>> {
    let Some(value) = args.get(field) else {
        return Ok(Vec::new());
    };
    let list = value
        .as_array()
        .ok_or_else(|| invalid(format!("`{field}` must be a list of strings")))?;
    if list.len() > max_items {
        return Err(invalid(format!("`{field}` has at most {max_items} items")));
    }
    let mut out = Vec::with_capacity(list.len());
    for entry in list {
        let raw = entry
            .as_str()
            .ok_or_else(|| invalid(format!("every entry in `{field}` must be a string")))?;
        let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > MAX_LINE_ITEM {
            return Err(invalid(format!(
                "entries in `{field}` must be at most {MAX_LINE_ITEM} characters"
            )));
        }
        out.push(text);
    }
    Ok(out)
}

fn normalize_path(path: &str) -> String {
    path.trim().trim_start_matches("./").to_string()
}

fn parse_plan_and_steps(
    args: &Value,
    previous_version: u32,
    existing_steps: &[PlanStep],
) -> Result<(PlanDocument, Vec<PlanStep>)> {
    let title = clean_line(
        args.get("title")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("`title` is required"))?,
        MAX_TITLE,
        "title",
    )?;
    let overview = clean_block(
        args.get("overview")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("`overview` is required"))?,
        MAX_OVERVIEW,
        "overview",
    )?;
    if overview.is_empty() {
        return Err(invalid("`overview` is required"));
    }
    let functional_behaviors = clean_string_list(args, "functional_behaviors", MAX_LIST_ITEMS)?;
    let non_functional_behaviors =
        clean_string_list(args, "non_functional_behaviors", MAX_LIST_ITEMS)?;
    let attention_points = clean_string_list(args, "attention_points", MAX_LIST_ITEMS)?;
    let body_markdown = clean_optional_block(args, "body_markdown", MAX_BODY)?.unwrap_or_default();

    let raw_steps = args
        .get("steps")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("`steps` must be a non-empty list of semantic steps"))?;
    if raw_steps.is_empty() {
        return Err(invalid("`steps` must contain at least one step"));
    }
    if raw_steps.len() > MAX_STEPS {
        return Err(invalid(format!(
            "a plan may have at most {MAX_STEPS} steps"
        )));
    }

    let previous_by_id: HashMap<&str, &PlanStep> = existing_steps
        .iter()
        .map(|step| (step.id.as_str(), step))
        .collect();

    let mut taken_ids = HashSet::new();
    for raw in raw_steps {
        if let Some(id) = raw.get("id").and_then(Value::as_str) {
            let id = id.trim();
            if id.is_empty() || id.chars().count() > MAX_STEP_ID {
                return Err(invalid(format!(
                    "step `id` must have 1 to {MAX_STEP_ID} characters"
                )));
            }
            if !taken_ids.insert(id.to_string()) {
                return Err(invalid(format!("duplicate step id `{id}`")));
            }
        }
    }

    let mut next_auto = 1u32;
    let mut steps = Vec::with_capacity(raw_steps.len());
    for (index, raw) in raw_steps.iter().enumerate() {
        let id = match raw.get("id").and_then(Value::as_str) {
            Some(id) => id.trim().to_string(),
            None => loop {
                let candidate = format!("s{next_auto}");
                next_auto += 1;
                if taken_ids.insert(candidate.clone()) {
                    break candidate;
                }
            },
        };
        let step_title = clean_line(
            raw.get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| invalid(format!("step `{id}` needs a `title`")))?,
            MAX_TITLE,
            "steps[].title",
        )?;
        let objective = clean_block(
            raw.get("objective")
                .and_then(Value::as_str)
                .ok_or_else(|| invalid(format!("step `{id}` needs an `objective`")))?,
            2_000,
            "steps[].objective",
        )?;
        if objective.is_empty() {
            return Err(invalid(format!("step `{id}` needs an `objective`")));
        }
        let mechanical = raw
            .get("mechanical")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let files_planned: Vec<String> = match raw.get("files_planned").or_else(|| raw.get("files"))
        {
            None => Vec::new(),
            Some(value) => {
                let arr = value.as_array().ok_or_else(|| {
                    invalid(format!("step `{id}` `files_planned` must be a list"))
                })?;
                let mut seen = HashSet::new();
                let mut files = Vec::with_capacity(arr.len());
                for item in arr {
                    let path = item
                        .as_str()
                        .map(normalize_path)
                        .filter(|path| !path.is_empty())
                        .ok_or_else(|| {
                            invalid(format!(
                                "every entry in step `{id}` `files_planned` must be a non-empty path"
                            ))
                        })?;
                    if seen.insert(path.clone()) {
                        files.push(path);
                    }
                }
                files
            }
        };
        if !mechanical && files_planned.len() > MAX_STEP_FILES {
            return Err(invalid(format!(
                "step `{id}` ({step_title}) modifies {} files; maximum is {MAX_STEP_FILES} unless `mechanical: true` (for replaces, renames or systematic transforms). Split it into smaller semantic steps.",
                files_planned.len()
            )));
        }
        let depends_on = clean_string_list(raw, "depends_on", MAX_STEPS)?;
        let parallel_group = clean_optional_block(raw, "parallel_group", 64)?;
        let behavior_before = clean_optional_block(raw, "behavior_before", 2_000)?;
        let behavior_after = clean_optional_block(raw, "behavior_after", 2_000)?;

        // Preserve execution state if refining an existing step by id, otherwise start pending.
        let prior = previous_by_id.get(id.as_str());
        steps.push(PlanStep {
            id,
            order: (index + 1) as u32,
            title: step_title,
            objective,
            summary: prior.and_then(|step| step.summary.clone()),
            files_planned,
            mechanical,
            depends_on,
            parallel_group,
            behavior_before,
            behavior_after,
            status: prior.map_or(PlanStepStatus::Pending, |step| step.status),
            subagent: prior.and_then(|step| step.subagent.clone()),
            started_at: prior.and_then(|step| step.started_at.clone()),
            finished_at: prior.and_then(|step| step.finished_at.clone()),
            repositories: prior.map_or_else(Vec::new, |step| step.repositories.clone()),
            step_bases: prior.map_or_else(BTreeMap::new, |step| step.step_bases.clone()),
        });
    }

    validate_dependencies(&steps)?;

    let document = PlanDocument {
        version: previous_version + 1,
        title,
        overview,
        functional_behaviors,
        non_functional_behaviors,
        attention_points,
        body_markdown,
    };
    Ok((document, steps))
}

fn validate_dependencies(steps: &[PlanStep]) -> Result<()> {
    let known: HashSet<&str> = steps.iter().map(|step| step.id.as_str()).collect();
    for step in steps {
        for dep in &step.depends_on {
            if dep == &step.id {
                return Err(invalid(format!(
                    "step `{}` cannot depend on itself",
                    step.id
                )));
            }
            if !known.contains(dep.as_str()) {
                return Err(invalid(format!(
                    "step `{}` depends on unknown step `{dep}`",
                    step.id
                )));
            }
        }
    }
    // DFS cycle check.
    let deps: HashMap<&str, &[String]> = steps
        .iter()
        .map(|step| (step.id.as_str(), step.depends_on.as_slice()))
        .collect();
    let mut state: HashMap<&str, u8> = HashMap::new(); // 1 = visiting, 2 = visited
    fn visit<'a>(
        node: &'a str,
        deps: &HashMap<&'a str, &'a [String]>,
        state: &mut HashMap<&'a str, u8>,
    ) -> Result<()> {
        match state.get(node).copied() {
            Some(1) => return Err(invalid(format!("dependency cycle involving step `{node}`"))),
            Some(2) => return Ok(()),
            _ => {}
        }
        state.insert(node, 1);
        if let Some(children) = deps.get(node) {
            for child in *children {
                visit(child.as_str(), deps, state)?;
            }
        }
        state.insert(node, 2);
        Ok(())
    }
    for step in steps {
        visit(step.id.as_str(), &deps, &mut state)?;
    }
    Ok(())
}

impl Engine {
    /// All Plan & Execute runs of a chat, oldest first.
    pub fn plan_execute_runs(&self, session_id: SessionId) -> Result<Vec<PlanRun>> {
        read_runs(self.db.as_ref(), session_id)
    }

    /// The currently active (non-ended) Plan & Execute run of a chat, if any.
    pub fn plan_execute_active(&self, session_id: SessionId) -> Result<Option<PlanRun>> {
        Ok(self
            .plan_execute_runs(session_id)?
            .into_iter()
            .rev()
            .find(|run| run.phase.is_active()))
    }

    /// Whether this chat currently has an active Plan & Execute run.
    pub fn plan_execute_is_active(&self, session_id: SessionId) -> bool {
        self.plan_execute_active(session_id)
            .ok()
            .flatten()
            .is_some()
    }

    /// Activates Plan & Execute mode for a chat (or returns the already-active run).
    pub fn plan_execute_start(&self, session_id: SessionId) -> Result<PlanRun> {
        let session = self.session(session_id)?;
        if session.kind != SessionKind::Chat {
            return Err(invalid("only a chat can start Plan & Execute mode"));
        }
        if self.multitask_state(session_id)?.is_some() {
            return Err(invalid(
                "end the active Multitask run before switching to Plan & Execute",
            ));
        }
        let run = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            if let Some(active) = runs.iter().rev().find(|run| run.phase.is_active()).cloned() {
                return Ok(active);
            }
            let now = now_rfc3339()?;
            let run = PlanRun {
                id: Uuid::new_v4().to_string(),
                session_id,
                phase: PlanPhase::Idle,
                plan: None,
                steps: Vec::new(),
                plan_turn_id: None,
                review_turn_id: None,
                integration_summary: None,
                briefed_phase: None,
                run_bases: BTreeMap::new(),
                created_at: now.clone(),
                updated_at: now,
            };
            runs.push(run.clone());
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            run
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(run)
    }

    /// Exits Plan & Execute mode for a chat while preserving its plan and Virtual PRs in history.
    pub fn plan_execute_end(&self, session_id: SessionId) -> Result<Option<PlanRun>> {
        let ended = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let Some(active) = runs.iter_mut().rev().find(|run| run.phase.is_active()) else {
                return Ok(None);
            };
            active.phase = PlanPhase::Ended;
            active.updated_at = now_rfc3339()?;
            let snapshot = active.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(Some(ended))
    }

    /// Developer validates the current plan and starts autonomous execution.
    pub fn plan_execute_approve(
        &self,
        session_id: SessionId,
        run_id: Option<&str>,
    ) -> Result<PlanRun> {
        let bases = self.snapshot_session_repos(session_id, "plan-run-base")?;
        let updated = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let run = find_active_run_mut(&mut runs, run_id)?;
            if run.plan.is_none() || run.steps.is_empty() {
                return Err(invalid("there is no plan ready to execute yet"));
            }
            if !matches!(run.phase, PlanPhase::Refining | PlanPhase::Planning) {
                return Err(invalid(format!(
                    "cannot start execution from phase `{}`",
                    run.phase.as_str()
                )));
            }
            run.phase = PlanPhase::Executing;
            run.briefed_phase = None;
            if run.run_bases.is_empty() {
                run.run_bases = bases;
            }
            run.updated_at = now_rfc3339()?;
            let snapshot = run.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Agent writes or refines the structured plan (`plan_write` MCP tool).
    pub fn plan_execute_write_plan(&self, session_id: SessionId, args: &Value) -> Result<PlanRun> {
        let turn_id = self.latest_turn_id(session_id);
        let updated = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let run = find_active_run_mut(&mut runs, None)?;
            if run.phase.is_executing() {
                return Err(invalid(
                    "execution is already underway: finish the current execution instead of rewriting the plan",
                ));
            }
            let prev_version = run.plan.as_ref().map_or(0, |plan| plan.version);
            let (doc, steps) = parse_plan_and_steps(args, prev_version, &run.steps)?;
            run.plan = Some(doc);
            run.steps = steps;
            run.phase = PlanPhase::Refining;
            run.briefed_phase = Some(PlanPhase::Refining);
            if let Some(turn_id) = turn_id {
                run.plan_turn_id = Some(turn_id);
            }
            run.updated_at = now_rfc3339()?;
            let snapshot = run.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Agent begins executing a planned step (`plan_step_start` MCP tool).
    pub fn plan_execute_step_start(&self, session_id: SessionId, args: &Value) -> Result<PlanRun> {
        let step_id = args
            .get("step_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| invalid("`step_id` is required"))?;
        let subagent = clean_optional_block(args, "subagent", 64)?;
        let bases =
            self.snapshot_session_repos(session_id, &format!("plan-step-base/{step_id}"))?;

        let updated = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let run = find_active_run_mut(&mut runs, None)?;
            if run.plan.is_none() || run.steps.is_empty() {
                return Err(invalid(
                    "write a plan with `plan_write` before starting steps",
                ));
            }
            if matches!(run.phase, PlanPhase::Refining | PlanPhase::Planning) {
                // Developer validated the plan via chat reply.
                run.phase = PlanPhase::Executing;
                if run.run_bases.is_empty() {
                    run.run_bases = bases.clone();
                }
            }
            let now = now_rfc3339()?;
            let step = run
                .steps
                .iter_mut()
                .find(|step| step.id == step_id)
                .ok_or_else(|| invalid(format!("unknown step `{step_id}`")))?;
            step.status = PlanStepStatus::InProgress;
            if subagent.is_some() {
                step.subagent = subagent;
            }
            if step.started_at.is_none() {
                step.started_at = Some(now.clone());
            }
            if step.step_bases.is_empty() {
                step.step_bases = bases;
            }
            run.updated_at = now;
            let snapshot = run.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Agent completes a step (`plan_step_complete` MCP tool), capturing its isolated diff snapshot.
    pub fn plan_execute_step_complete(
        &self,
        session_id: SessionId,
        args: &Value,
    ) -> Result<PlanRun> {
        let step_id = args
            .get("step_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| invalid("`step_id` is required"))?;
        let summary = clean_optional_block(args, "summary", 4_000)?;
        let status = match args.get("status").and_then(Value::as_str) {
            None => PlanStepStatus::Done,
            Some(raw) => PlanStepStatus::parse(raw)
                .filter(|status| {
                    matches!(
                        status,
                        PlanStepStatus::Done | PlanStepStatus::Failed | PlanStepStatus::Skipped
                    )
                })
                .ok_or_else(|| {
                    invalid(format!("`status` `{raw}` must be done, failed or skipped"))
                })?,
        };
        let explicit_files: Option<HashSet<String>> = match args.get("files") {
            None => None,
            Some(value) => {
                let list = value
                    .as_array()
                    .ok_or_else(|| invalid("`files` must be a list of file paths"))?;
                let set: HashSet<String> = list
                    .iter()
                    .filter_map(Value::as_str)
                    .map(normalize_path)
                    .filter(|path| !path.is_empty())
                    .collect();
                if set.is_empty() { None } else { Some(set) }
            }
        };

        let heads =
            self.snapshot_session_repos(session_id, &format!("plan-step-head/{step_id}"))?;
        let session = self.session(session_id)?;
        let targets = self.session_targets(&session)?;

        let updated =
            {
                let _lock = self.plan_execute.write.lock();
                let mut runs = read_runs(self.db.as_ref(), session_id)?;
                let run = find_active_run_mut(&mut runs, None)?;
                if run.plan.is_none() {
                    return Err(invalid("no active plan exists for this chat"));
                }
                if matches!(run.phase, PlanPhase::Refining | PlanPhase::Planning) {
                    run.phase = PlanPhase::Executing;
                }

                // Pick the best base snapshot for each repo: this step's recorded start snapshot,
                // else the most recent completed step's head, else the run's execution start snapshot.
                let step_index = run
                    .steps
                    .iter()
                    .position(|step| step.id == step_id)
                    .ok_or_else(|| invalid(format!("unknown step `{step_id}`")))?;
                let step_bases = run.steps[step_index].step_bases.clone();
                let prev_heads: BTreeMap<String, String> =
                    run.steps
                        .iter()
                        .filter(|other| other.id != step_id && !other.repositories.is_empty())
                        .flat_map(|other| {
                            other.repositories.iter().map(|repo| {
                                (repo.repository_id.0.to_string(), repo.head_rev.clone())
                            })
                        })
                        .collect();

                let mut repositories = Vec::new();
                for target in &targets {
                    let repo_key = target.repository_id.0.to_string();
                    let Some(head_rev) = heads.get(&repo_key) else {
                        continue;
                    };
                    let Some(base_rev) = step_bases
                        .get(&repo_key)
                        .or_else(|| prev_heads.get(&repo_key))
                        .or_else(|| run.run_bases.get(&repo_key))
                    else {
                        continue;
                    };
                    if base_rev == head_rev {
                        continue;
                    }
                    let changed: Vec<ChangedFile> =
                        self.git
                            .changed_files(&target.path, base_rev, head_rev)?
                            .into_iter()
                            .filter(|file| match &explicit_files {
                                Some(allowed) => {
                                    allowed.contains(&normalize_path(&file.path))
                                        || file.old_path.as_deref().is_some_and(|old| {
                                            allowed.contains(&normalize_path(old))
                                        })
                                }
                                None => true,
                            })
                            .collect();
                    if changed.is_empty() {
                        continue;
                    }
                    let name = self
                        .db
                        .get_repository(target.repository_id)?
                        .map(|repo| repo.name)
                        .unwrap_or_default();
                    repositories.push(
                        ChangeRepo {
                            repository_id: target.repository_id,
                            worktree_id: target.worktree_id,
                            name,
                            base_rev: base_rev.clone(),
                            head_rev: head_rev.clone(),
                            files: changed,
                            omitted: 0,
                        }
                        .capped(),
                    );
                }

                let now = now_rfc3339()?;
                let step = &mut run.steps[step_index];
                step.status = status;
                if summary.is_some() {
                    step.summary = summary;
                }
                step.finished_at = Some(now.clone());
                step.repositories = repositories;
                run.updated_at = now;
                let snapshot = run.clone();
                write_runs(self.db.as_ref(), session_id, &mut runs)?;
                snapshot
            };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Agent enters the Integration phase (merging subagent work, resolving conflicts, validating).
    pub fn plan_execute_integrate(&self, session_id: SessionId, args: &Value) -> Result<PlanRun> {
        let note = clean_optional_block(args, "summary", 4_000)?;
        let updated = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let run = find_active_run_mut(&mut runs, None)?;
            if run.plan.is_none() {
                return Err(invalid("no active plan exists for this chat"));
            }
            run.phase = PlanPhase::Integrating;
            if note.is_some() {
                run.integration_summary = note;
            }
            run.updated_at = now_rfc3339()?;
            let snapshot = run.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Agent finishes execution and integration, presenting the single Virtual PRs component.
    pub fn plan_execute_finish(&self, session_id: SessionId, args: &Value) -> Result<PlanRun> {
        let summary = clean_optional_block(args, "summary", 4_000)?;
        let turn_id = self.latest_turn_id(session_id);
        let updated = {
            let _lock = self.plan_execute.write.lock();
            let mut runs = read_runs(self.db.as_ref(), session_id)?;
            let run = find_active_run_mut(&mut runs, None)?;
            if run.plan.is_none() {
                return Err(invalid("no active plan exists for this chat"));
            }
            run.phase = PlanPhase::Reviewing;
            if summary.is_some() {
                run.integration_summary = summary;
            }
            if let Some(turn_id) = turn_id {
                run.review_turn_id = Some(turn_id);
            }
            run.updated_at = now_rfc3339()?;
            let snapshot = run.clone();
            write_runs(self.db.as_ref(), session_id, &mut runs)?;
            snapshot
        };
        self.sink
            .emit_insight(InsightEvent::PlanExecute { session_id });
        Ok(updated)
    }

    /// Reads the isolated unified diff of one file belonging to a stored Virtual PR step.
    #[allow(clippy::too_many_arguments)]
    pub fn plan_execute_diff(
        &self,
        session_id: SessionId,
        run_id: &str,
        step_id: &str,
        worktree_id: WorktreeId,
        base_rev: &str,
        head_rev: &str,
        path: &str,
    ) -> Result<String> {
        let known = self.plan_execute_runs(session_id)?.into_iter().any(|run| {
            run.id == run_id
                && run.steps.iter().any(|step| {
                    step.id == step_id
                        && step.repositories.iter().any(|repo| {
                            repo.worktree_id == worktree_id
                                && repo.base_rev == base_rev
                                && repo.head_rev == head_rev
                                && repo
                                    .files
                                    .iter()
                                    .any(|file| file.path == path && !file.binary)
                        })
                })
        });
        if !known {
            return Err(Error::new(
                ErrorCode::NotFound,
                "that Virtual PR file is not in this chat",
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

    /// Whether a turn's ChangesCard should be suppressed because Plan & Execute owns progress/review.
    pub(crate) fn plan_execute_suppresses_changes(
        &self,
        session_id: SessionId,
        turn_id: &str,
    ) -> bool {
        let Ok(Some(run)) = self.plan_execute_active(session_id) else {
            return false;
        };
        if run.phase.is_executing() {
            return true;
        }
        if run.phase == PlanPhase::Reviewing && run.review_turn_id.as_deref() == Some(turn_id) {
            return true;
        }
        false
    }

    /// Advances the ChangesCard checkpoint marker without emitting a card, so suppressed execution
    /// checkpoints do not leak into a later normal turn.
    pub(crate) fn advance_changes_marker(&self, session_id: SessionId) -> Result<()> {
        let last_seq = self
            .db
            .list_checkpoints(session_id)?
            .into_iter()
            .filter(|checkpoint| checkpoint.source == CheckpointSource::Turn)
            .map(|checkpoint| checkpoint.seq)
            .max();
        if let Some(seq) = last_seq {
            self.db
                .set_preference(&format!("changes-seq:{}", session_id.0), &seq.to_string())?;
        }
        Ok(())
    }

    /// Prompt preface injected ahead of the developer's next message when Plan & Execute is active.
    pub(crate) fn plan_execute_preface(&self, session_id: SessionId) -> Option<String> {
        let _lock = self.plan_execute.write.lock();
        let mut runs = read_runs(self.db.as_ref(), session_id).ok()?;
        let run = runs.iter_mut().rev().find(|run| run.phase.is_active())?;
        if run.briefed_phase == Some(run.phase) {
            return None;
        }
        let text = match run.phase {
            PlanPhase::Idle | PlanPhase::Planning => {
                "[Plan & Execute] This chat is in Plan & Execute mode.\n\
                Phase: Plan. Do NOT edit project files yet. First explore the codebase and publish a concise, clear plan with `plan_write`:\n\
                - Decompose the work into semantically coherent steps (each modifying at most 7 files unless `mechanical: true` for systematic replaces/renames).\n\
                - Model step dependencies (`depends_on`) and opportunities to parallelize independent steps with subagents (`parallel_group`).\n\
                - Explicitly list functional behaviors, non-functional behaviors, and attention points.\n\
                - For existing systems, include `behavior_before` and `behavior_after` on each step.\n\
                - You may include SVG, HTML or Mermaid diagrams in `overview` or `body_markdown`.\n\
                Then stop and wait for the developer to refine or validate the plan.\n\n"
                    .to_string()
            }
            PlanPhase::Refining => {
                "[Plan & Execute] Phase: Refine. If the developer leaves comments or asks for adjustments, update the plan with `plan_write` without implementing yet. If the developer validates the plan, start executing steps with `plan_step_start`.\n\n"
                    .to_string()
            }
            PlanPhase::Executing => {
                "[Plan & Execute] Phase: Execute. The plan is validated — implement autonomously:\n\
                - Call `plan_step_start(step_id)` before each step so Ataraxia captures its base snapshot, and `plan_step_complete(step_id, summary, files?)` as soon as the step finishes so its isolated Virtual PR diff is recorded.\n\
                - You may delegate independent steps in parallel using `subagent_run` (pass `files` to `plan_step_complete` to isolate parallel edits cleanly). You remain responsible for integration, conflict resolution and final validation.\n\
                - Call `plan_integrate` while integrating/validating, then call `plan_finish(summary)` when all work is verified so the single Virtual PRs review component is presented.\n\n"
                    .to_string()
            }
            PlanPhase::Integrating => {
                "[Plan & Execute] Phase: Integrate. Finish merging, resolving conflicts and running final checks, then call `plan_finish(summary)` to present the Virtual PRs.\n\n"
                    .to_string()
            }
            PlanPhase::Reviewing => {
                "[Plan & Execute] Phase: Review. The Virtual PRs are presented in the chat. Discuss any referenced PRs, files or code snippets naturally with the developer and apply requested follow-up changes directly.\n\n"
                    .to_string()
            }
            PlanPhase::Ended => return None,
        };
        run.briefed_phase = Some(run.phase);
        let _ = write_runs(self.db.as_ref(), session_id, &mut runs);
        Some(text)
    }

    fn latest_turn_id(&self, session_id: SessionId) -> Option<String> {
        self.db
            .list_chat_items(session_id)
            .ok()?
            .iter()
            .rev()
            .find_map(|item| match item {
                ChatItem::Message(message) if message.role == ChatRole::User => {
                    message.turn_id.map(|turn| turn.0.to_string())
                }
                _ => None,
            })
    }

    fn snapshot_session_repos(
        &self,
        session_id: SessionId,
        label: &str,
    ) -> Result<BTreeMap<String, String>> {
        let session = self.session(session_id)?;
        let mut map = BTreeMap::new();
        for target in self.session_targets(&session)? {
            match self
                .git
                .snapshot(&target.path, &format!("{label}/{}", session_id.0))
            {
                Ok(rev) => {
                    map.insert(target.repository_id.0.to_string(), rev);
                }
                Err(error) => {
                    eprintln!("ataraxia: could not snapshot repository for plan step: {error}");
                }
            }
        }
        Ok(map)
    }
}

fn find_active_run_mut<'a>(
    runs: &'a mut [PlanRun],
    run_id: Option<&str>,
) -> Result<&'a mut PlanRun> {
    if let Some(id) = run_id {
        runs.iter_mut()
            .find(|run| run.id == id && run.phase.is_active())
            .ok_or_else(|| invalid(format!("active Plan & Execute run `{id}` not found")))
    } else {
        runs.iter_mut()
            .rev()
            .find(|run| run.phase.is_active())
            .ok_or_else(|| invalid("this chat is not in an active Plan & Execute run"))
    }
}

fn run_summary_json(run: &PlanRun) -> Value {
    let steps: Vec<Value> = run
        .steps
        .iter()
        .map(|step| {
            let files_changed: usize = step.repositories.iter().map(|r| r.files.len()).sum();
            serde_json::json!({
                "id": step.id,
                "order": step.order,
                "title": step.title,
                "status": step.status.as_str(),
                "files_planned": step.files_planned.len(),
                "files_changed": files_changed,
                "depends_on": step.depends_on,
                "parallel_group": step.parallel_group,
                "subagent": step.subagent,
            })
        })
        .collect();
    serde_json::json!({
        "run_id": run.id,
        "phase": run.phase.as_str(),
        "version": run.plan.as_ref().map(|p| p.version),
        "title": run.plan.as_ref().map(|p| p.title.as_str()),
        "steps": steps,
    })
}

impl crate::api::PlanExecute for Engine {
    fn active(&self, session: SessionId) -> bool {
        self.plan_execute_is_active(session)
    }

    fn read(&self, session: SessionId) -> Result<Value> {
        let Some(run) = self.plan_execute_active(session)? else {
            return Err(invalid("Plan & Execute mode is not active on this chat"));
        };
        Ok(run_summary_json(&run))
    }

    fn write_plan(&self, session: SessionId, args: &Value) -> Result<Value> {
        let run = self.plan_execute_write_plan(session, args)?;
        Ok(run_summary_json(&run))
    }

    fn step_start(&self, session: SessionId, args: &Value) -> Result<Value> {
        let run = self.plan_execute_step_start(session, args)?;
        Ok(run_summary_json(&run))
    }

    fn step_complete(&self, session: SessionId, args: &Value) -> Result<Value> {
        let run = self.plan_execute_step_complete(session, args)?;
        Ok(run_summary_json(&run))
    }

    fn integrate(&self, session: SessionId, args: &Value) -> Result<Value> {
        let run = self.plan_execute_integrate(session, args)?;
        Ok(run_summary_json(&run))
    }

    fn finish(&self, session: SessionId, args: &Value) -> Result<Value> {
        let run = self.plan_execute_finish(session, args)?;
        Ok(run_summary_json(&run))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn enforces_seven_file_limit_unless_mechanical() {
        let eight_files: Vec<String> = (1..=8).map(|i| format!("src/file_{i}.rs")).collect();
        let rejected = parse_plan_and_steps(
            &json!({
                "title": "Refactor auth",
                "overview": "Split auth flow.",
                "steps": [{
                    "title": "Touch too many files",
                    "objective": "Modify 8 files at once",
                    "files_planned": eight_files
                }]
            }),
            0,
            &[],
        );
        assert!(
            rejected.is_err(),
            "more than 7 non-mechanical files must be rejected"
        );

        let allowed = parse_plan_and_steps(
            &json!({
                "title": "Rename symbol",
                "overview": "Mechanical rename.",
                "steps": [{
                    "title": "Rename Foo to Bar",
                    "objective": "Systematic rename across modules",
                    "files_planned": eight_files,
                    "mechanical": true
                }]
            }),
            0,
            &[],
        );
        assert!(allowed.is_ok(), "mechanical step may exceed 7 files");
        let (doc, steps) = allowed.unwrap();
        assert_eq!(doc.version, 1);
        assert_eq!(steps[0].id, "s1");
        assert!(steps[0].mechanical);
        assert_eq!(steps[0].files_planned.len(), 8);
    }

    #[test]
    fn rejects_unknown_and_cyclic_dependencies() {
        let unknown = parse_plan_and_steps(
            &json!({
                "title": "Bad dep",
                "overview": "Overview",
                "steps": [{
                    "id": "s1",
                    "title": "One",
                    "objective": "Do one",
                    "depends_on": ["s99"]
                }]
            }),
            0,
            &[],
        );
        assert!(unknown.is_err());

        let cycle = parse_plan_and_steps(
            &json!({
                "title": "Cycle",
                "overview": "Overview",
                "steps": [
                    { "id": "a", "title": "A", "objective": "A", "depends_on": ["b"] },
                    { "id": "b", "title": "B", "objective": "B", "depends_on": ["a"] }
                ]
            }),
            0,
            &[],
        );
        assert!(cycle.is_err());
    }

    #[test]
    fn preserves_behaviors_attention_points_and_before_after() {
        let (doc, steps) = parse_plan_and_steps(
            &json!({
                "title": "Add rate limiter",
                "overview": "Introduces token bucket.",
                "functional_behaviors": ["Rejects requests above 100 req/min with 429"],
                "non_functional_behaviors": ["Adds < 1ms p99 latency"],
                "attention_points": ["Shared state across workers requires Redis"],
                "body_markdown": "```mermaid\nflowchart LR\n  A[\"Req\"] --> B[\"Bucket\"]\n```",
                "steps": [{
                    "id": "core",
                    "title": "Token bucket",
                    "objective": "Implement core limiter",
                    "files_planned": ["src/limit.rs"],
                    "parallel_group": "backend",
                    "behavior_before": "All requests pass through without throttling.",
                    "behavior_after": "Requests above the burst limit receive HTTP 429."
                }]
            }),
            1,
            &[],
        )
        .unwrap();

        assert_eq!(doc.version, 2);
        assert_eq!(doc.functional_behaviors.len(), 1);
        assert_eq!(doc.non_functional_behaviors.len(), 1);
        assert_eq!(doc.attention_points.len(), 1);
        assert!(doc.body_markdown.contains("mermaid"));
        assert_eq!(steps[0].parallel_group.as_deref(), Some("backend"));
        assert_eq!(
            steps[0].behavior_before.as_deref(),
            Some("All requests pass through without throttling.")
        );
        assert_eq!(
            steps[0].behavior_after.as_deref(),
            Some("Requests above the burst limit receive HTTP 429.")
        );
    }
}

//! End to end: real SQLite, real git, the agent host with the scripted fake provider.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::btw::{BtwContext, ContextItem};
use super::engine::{Engine, TeeEventSink};
use crate::adapters::agents::backend::AgentBackend;
use crate::adapters::agents::{AgentHost, FakeBackend};
use crate::adapters::fs::StdFs;
use crate::adapters::git::GitCli;
use crate::adapters::sqlite::SqliteStore;
use crate::adapters::syntax::TreeSitterSyntax;
use crate::domain::agent::ProviderKind;
use crate::domain::ids::{RepositoryId, SessionId, TurnId, WorktreeId};
use crate::domain::{
    AgentEvent, ArtifactKind, ArtifactStatus, BtwMode, ChatSession, DecisionState, ImageUpload,
    InsightEvent, PermissionDecision, PermissionRequestId, Repository, ReturnPolicy, ReviewState,
    SessionKind, SessionStatus, Worktree,
};
use crate::domain::{ChatItem, ChatRole};
use crate::ports::{AgentRuntime, Database, EventSink, Git, InsightSink, InsightStore, Store};

#[derive(Default)]
struct Recorder(Mutex<Vec<InsightEvent>>);
impl InsightSink for Recorder {
    fn emit_insight(&self, event: InsightEvent) {
        self.0.lock().push(event);
    }
}

#[derive(Default)]
struct NullSink;
impl EventSink for NullSink {
    fn emit_agent(&self, _event: AgentEvent) {}
}

struct World {
    engine: Arc<Engine>,
    db: Arc<SqliteStore>,
    host: Arc<AgentHost>,
    repo: PathBuf,
    session: ChatSession,
    events: Arc<Recorder>,
}

fn git(repo: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn world() -> World {
    world_on(
        ProviderKind::Fake,
        Arc::new(FakeBackend::new(Duration::from_millis(5))),
    )
}

/// The same world, with the chat on another harness (a real one, for the tests that need a login).
fn world_on(provider: ProviderKind, backend: Arc<dyn AgentBackend>) -> World {
    world_backends(provider, vec![(provider, backend)])
}

/// The same world with several harnesses, the chat on `provider`.
fn world_backends(
    provider: ProviderKind,
    backends: Vec<(ProviderKind, Arc<dyn AgentBackend>)>,
) -> World {
    let repo = std::env::temp_dir().join(format!("ataraxia-engine-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.email", "t@example.com"]);
    git(&repo, &["config", "user.name", "T"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    std::fs::write(repo.join("README.md"), "# demo\nline two\nline three\n").unwrap();
    std::fs::write(repo.join(".env"), "TOKEN=abc\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "init"]);

    let db = Arc::new(SqliteStore::open_in_memory().unwrap());
    let now = "2026-01-01T00:00:00Z".to_string();
    let repository = Repository {
        id: RepositoryId::new(),
        root: repo.clone(),
        name: "demo".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    db.upsert_repository(&repository).unwrap();
    let worktree = Worktree {
        id: WorktreeId::new(),
        repository_id: repository.id,
        path: repo.clone(),
        branch: Some("main".into()),
        head: None,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    db.upsert_worktree(&worktree).unwrap();
    let session = ChatSession {
        id: SessionId::new(),
        workspace_id: None,
        repository_id: repository.id,
        worktree_id: worktree.id,
        provider,
        title: "Chat 1".into(),
        status: SessionStatus::Idle,
        model: None,
        effort: None,
        agent: None,
        profile: None,
        kind: SessionKind::Chat,
        parent_session_id: None,
        created_at: now.clone(),
        updated_at: now,
        last_opened_at: None,
    };
    db.create_session(&session).unwrap();

    let tee = Arc::new(TeeEventSink::new(Arc::new(NullSink)));
    let store: Arc<dyn Store> = db.clone();
    let mut builder = AgentHost::new(store, tee.clone())
        .with_attachment_dir(repo.join(".attachments"))
        .with_insights(db.clone());
    for (kind, backend) in backends {
        builder = builder.with_backend(kind, backend);
    }
    let host = Arc::new(builder);
    let events = Arc::new(Recorder::default());
    let database: Arc<dyn Database> = db.clone();
    let runtime: Arc<dyn AgentRuntime> = host.clone();
    let engine = Engine::new(
        Arc::new(GitCli),
        Arc::new(StdFs),
        Arc::new(TreeSitterSyntax),
        database,
        runtime,
        events.clone(),
    );
    tee.attach(&engine);
    World {
        engine,
        db,
        host,
        repo,
        session,
        events,
    }
}

fn wait_for<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// An agent turn that edits a file, as the host reports it.
fn agent_turn_editing(world: &World, file: &str, contents: &str) {
    world.engine.turn_started(world.session.id);
    std::fs::write(world.repo.join(file), contents).unwrap();
    world.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: world.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });
}

// ---------------------------------------------------------------- changed files in the chat

fn change_paths(w: &World) -> Vec<Vec<String>> {
    w.engine
        .change_summaries(w.session.id)
        .unwrap()
        .iter()
        .map(|summary| {
            summary
                .repositories
                .iter()
                .flat_map(|repo| repo.files.iter().map(|file| file.path.clone()))
                .collect()
        })
        .collect()
}

#[test]
fn the_end_of_the_work_lists_the_files_changed_since_the_last_list() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# demo\nline two changed\nline three\n");
    wait_for("the first list", || {
        (change_paths(&w).len() == 1).then_some(())
    });
    assert_eq!(change_paths(&w), [["README.md"]]);

    // The next list has only what the agent did after the one before, not the whole chat.
    agent_turn_editing(&w, "notes.txt", "hello\n");
    wait_for("the second list", || {
        (change_paths(&w).len() == 2).then_some(())
    });
    assert_eq!(change_paths(&w), [vec!["README.md"], vec!["notes.txt"]]);

    // A turn that changed nothing adds none.
    w.engine.turn_started(w.session.id);
    w.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: w.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(change_paths(&w).len(), 2);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_linters_of_the_repository_send_what_they_find_in_the_turn_back_to_the_agent() {
    let w = world();
    std::fs::create_dir_all(w.repo.join(".agents/linters")).unwrap();
    std::fs::create_dir_all(w.repo.join(".agents/judges")).unwrap();
    std::fs::write(
        w.repo.join(".agents/linters/no-any.yml"),
        "id: no-any-cast\nlanguage: ts\nseverity: error\nmessage: Type it instead\nrule:\n  pattern: $X as any\n",
    )
    .unwrap();
    std::fs::write(
        w.repo.join(".agents/judges/protocols.md"),
        "---\nname: Existing protocols\ndescription: No invented formats\npaths: [\"src/**\"]\n---\nFlag invented message formats.\n",
    )
    .unwrap();
    std::fs::write(w.repo.join("AGENTS.md"), "Be brief.\n").unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "checks"]);

    // What the repository gives its agents, as the status panel shows it.
    let status = w.engine.checks_status(w.session.id).unwrap();
    let repo = &status.repositories[0];
    assert_eq!(repo.name, "demo");
    assert_eq!(repo.linters.len(), 1);
    assert_eq!(repo.linters[0].id, "no-any-cast");
    assert_eq!(repo.judges[0].name, "Existing protocols");
    assert_eq!(repo.instructions, ["AGENTS.md"]);
    assert!(repo.problems.is_empty(), "{:?}", repo.problems);
    assert!(status.linted.is_none());

    let linted = |w: &World| w.engine.checks_status(w.session.id).ok()?.linted;
    agent_turn_editing(&w, "a.ts", "const x = make() as any;\n");
    let run = wait_for("the linters", || linted(&w));
    assert!(run.sent);
    assert_eq!(run.checks, 1);
    assert_eq!(run.files, 1);
    assert_eq!(run.findings.len(), 1);
    let finding = &run.findings[0];
    assert_eq!(
        (
            finding.path.as_str(),
            finding.line,
            finding.repository.as_str()
        ),
        ("a.ts", Some(1), "demo")
    );
    // The findings went first in the queue: the work is not over, so nothing is summarised.
    let queued = w.engine.queue(w.session.id).items;
    let sent_to_agent = queued
        .iter()
        .any(|item| item.text.starts_with("[Checks, sent by Ataraxia after your turn]"))
        || w.db
            .list_chat_items(w.session.id)
            .unwrap()
            .iter()
            .any(|item| matches!(item, ChatItem::Message(message) if message.text.contains("[no-any-cast] Type it instead")));
    assert!(sent_to_agent, "{queued:?}");
    assert!(change_paths(&w).is_empty());

    // Twice in a row at most: the third time they are only shown.
    agent_turn_editing(&w, "a.ts", "const y = make() as any;\n");
    let second = wait_for("the second pass", || {
        linted(&w).filter(|last| last.turn_id != run.turn_id)
    });
    assert!(second.sent);
    agent_turn_editing(&w, "a.ts", "const z = make() as any;\n");
    let third = wait_for("the third pass", || {
        linted(&w).filter(|last| last.turn_id != second.turn_id)
    });
    assert!(!third.sent);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_first_list_of_a_chat_covers_all_of_its_turns_and_its_diff_can_be_read() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# demo\nline two changed\nline three\n");
    agent_turn_editing(&w, "notes.txt", "hello\n");
    wait_for("both lists", || (change_paths(&w).len() == 2).then_some(()));

    // As if the chat had never shown one: the first list is the special case, everything.
    w.db.set_preference(&format!("changes:{}", w.session.id.0), "[]")
        .unwrap();
    w.db.set_preference(&format!("changes-seq:{}", w.session.id.0), "0")
        .unwrap();
    w.engine.summarize_changes(w.session.id, "t").unwrap();
    let all = w.engine.change_summaries(w.session.id).unwrap();
    assert_eq!(all.len(), 1);
    let repo = &all[0].repositories[0];
    let mut paths: Vec<_> = repo.files.iter().map(|file| file.path.as_str()).collect();
    paths.sort_unstable();
    assert_eq!(paths, ["README.md", "notes.txt"]);

    let diff = w
        .engine
        .change_diff(
            w.session.id,
            repo.worktree_id,
            &repo.base_rev,
            &repo.head_rev,
            "README.md",
        )
        .unwrap();
    assert!(
        diff.contains("@@") && diff.contains("+line two changed"),
        "{diff}"
    );
    // Revisions and paths the chat never listed are refused.
    assert!(
        w.engine
            .change_diff(
                w.session.id,
                repo.worktree_id,
                &repo.base_rev,
                &repo.head_rev,
                ".env"
            )
            .is_err()
    );
    assert!(
        w.engine
            .change_diff(
                w.session.id,
                repo.worktree_id,
                "HEAD",
                &repo.head_rev,
                "README.md"
            )
            .is_err()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_finished_turn_becomes_a_checkpoint_with_a_review_queue_and_decisions_wait_to_be_asked_for() {
    let w = world();
    agent_turn_editing(
        &w,
        "README.md",
        "# demo\nline two changed\nline three\nline four\n",
    );

    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    assert_eq!(checkpoint.seq, 1);
    assert_eq!(checkpoint.files.len(), 1);
    assert_eq!(checkpoint.files[0].path, "README.md");

    // The queue is computed from the code at once. No model runs, and no decisions appear.
    let queue = wait_for("review queue", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::ReviewPriority))
            .unwrap()
            .into_iter()
            .next()
    });
    assert_eq!(queue.status, ArtifactStatus::Ready);
    std::thread::sleep(Duration::from_millis(250));
    assert!(w.engine.decisions(w.session.id).unwrap().is_empty());
    assert!(
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .is_empty()
    );
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());

    // Asking is what starts it, on the provider the reviewer names.
    w.engine
        .generate_decisions(
            w.session.id,
            None,
            Some(ProviderKind::Fake),
            Some("demo-model".into()),
        )
        .unwrap();
    wait_for("decision analysis", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .any(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let decisions = w.engine.decisions(w.session.id).unwrap();
    assert_eq!(decisions.len(), 2);
    assert!(decisions.iter().all(|d| d.state == DecisionState::Pending));
    assert_eq!(decisions[0].refs[0].path, "README.md");
    assert_eq!(decisions[0].opened_by, "fake · demo-model");
    assert_eq!(
        w.db.list_child_sessions(w.session.id).unwrap()[0]
            .model
            .as_deref(),
        Some("demo-model")
    );

    // Asking again never opens twins: a later chapter lands in the thread that is already open.
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("second analysis", || {
        let runs =
            w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
                .unwrap();
        (runs.len() == 2 && runs.iter().all(|a| a.status == ArtifactStatus::Ready)).then_some(())
    });
    assert_eq!(w.engine.decisions(w.session.id).unwrap().len(), 2);
    let thread = w.engine.decision_detail(decisions[0].id).unwrap();
    assert!(
        thread
            .messages
            .iter()
            .any(|m| m.text.contains("Seen again in checkpoint #1"))
    );
    assert_eq!(thread.decision.version, 2);
    // Hidden sessions never show up in the chat list.
    assert_eq!(
        w.db.list_sessions(w.session.repository_id).unwrap().len(),
        1
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// A triage that the developer stops leaves the queue as it was and says it was stopped; a second one
/// cannot start on the same queue while the first runs, and one that is not running cannot be stopped.
#[test]
fn a_triage_can_be_stopped_while_it_runs_and_never_runs_twice_on_one_queue() {
    // A slow agent, so the triage is still running when it is stopped.
    let w = world_on(
        ProviderKind::Fake,
        Arc::new(FakeBackend::new(Duration::from_millis(700))),
    );
    agent_turn_editing(&w, "README.md", "# demo\nline two changed\nline three\n");
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    assert!(
        !w.engine.review_triage_cancel(checkpoint.id),
        "nothing to stop yet"
    );

    let engine = w.engine.clone();
    let (session, id) = (w.session.id, checkpoint.id);
    let running = std::thread::spawn(move || engine.review_triage(session, Some(id)));
    wait_for("the triage to start", || {
        w.engine
            .triages
            .lock()
            .contains_key(&checkpoint.id)
            .then_some(())
    });
    let second = w
        .engine
        .review_triage(w.session.id, Some(checkpoint.id))
        .unwrap_err();
    assert_eq!(
        second.code,
        crate::domain::ErrorCode::Conflict,
        "{}",
        second.message
    );

    assert!(w.engine.review_triage_cancel(checkpoint.id));
    let outcome = running.join().unwrap().unwrap();
    assert!(outcome.cancelled);
    assert_eq!((outcome.reordered, outcome.skipped), (0, 0));
    assert!(outcome.examined >= 1);
    // It is over: it can be started again, and the queue is still the computed one.
    assert!(w.engine.triages.lock().is_empty());
    assert!(!w.engine.review_triage_cancel(checkpoint.id));
    assert!(w.db.list_unit_priorities(checkpoint.id).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn turns_without_file_changes_leave_no_checkpoint() {
    let w = world();
    w.engine.turn_started(w.session.id);
    w.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: w.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(w.db.latest_checkpoint(w.session.id).unwrap().is_none());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn approving_a_decision_is_independent_from_reviewing_the_code() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# changed\nmore\n");
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    let decisions = wait_for("decisions", || {
        let list = w.engine.decisions(w.session.id).unwrap();
        (!list.is_empty()).then_some(list)
    });
    let id = decisions[0].id;

    w.engine
        .set_review_mark(checkpoint.id, "README.md", ReviewState::ChangesRequested)
        .unwrap();
    let approved = w
        .engine
        .set_decision_state(id, DecisionState::Approved)
        .unwrap();
    assert_eq!(approved.version, 2);
    // Reviewing the file did not touch the decision, approving did not touch the review.
    let marks = w.db.list_review_marks(checkpoint.id).unwrap();
    assert_eq!(marks[0].state, ReviewState::ChangesRequested);
    assert!(
        w.engine
            .set_decision_state(id, DecisionState::Superseded)
            .is_err()
    );

    // The discussion stays open after approval, and a question is read-only.
    let message = w
        .engine
        .post_decision_message(id, "Why not a new entry point?", None)
        .unwrap();
    assert_eq!(message.author, "user");
    let detail = wait_for("agent reply", || {
        let detail = w.engine.decision_detail(id).unwrap();
        (detail.messages.len() >= 2).then_some(detail)
    });
    assert_eq!(detail.messages[1].author, "agent");
    assert_eq!(detail.revisions.len(), 2);
    assert_eq!(detail.decision.state, DecisionState::Approved);
    assert_eq!(
        std::fs::read_to_string(w.repo.join("README.md")).unwrap(),
        "# changed\nmore\n",
        "a question must not change files"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_verdict_can_carry_a_comment_and_a_comment_can_stand_alone_without_an_agent_answering() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# changed\nmore\n");
    wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("the generation to finish", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .all(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let decisions = w.engine.decisions(w.session.id).unwrap();
    let (first, second) = (decisions[0].id, decisions[1].id);

    // Rejecting with a reason: the comment comes first in the thread, then the verdict.
    let rejected = w
        .engine
        .set_decision_state_with_comment(
            first,
            DecisionState::Rejected,
            Some("  Too risky for a patch release  "),
        )
        .unwrap();
    assert_eq!(rejected.state, DecisionState::Rejected);
    let detail = w.engine.decision_detail(first).unwrap();
    assert_eq!(detail.messages.len(), 1);
    assert_eq!(
        (
            detail.messages[0].author.as_str(),
            detail.messages[0].text.as_str()
        ),
        ("user", "Too risky for a patch release")
    );
    assert!(
        detail
            .revisions
            .iter()
            .any(|r| r.reason == "state:rejected")
    );

    // Approving with a comment works the same way, and an empty comment adds nothing.
    w.engine
        .set_decision_state_with_comment(second, DecisionState::Approved, Some("   "))
        .unwrap();
    assert!(
        w.engine
            .decision_detail(second)
            .unwrap()
            .messages
            .is_empty()
    );
    w.engine
        .set_decision_state_with_comment(
            second,
            DecisionState::Pending,
            Some("Reopening: see the new commit"),
        )
        .unwrap();
    assert_eq!(w.engine.decision_detail(second).unwrap().messages.len(), 1);

    // A comment alone changes no verdict, and no agent answers it.
    w.engine
        .comment_decision(first, "Noted for the release notes")
        .unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let detail = w.engine.decision_detail(first).unwrap();
    assert_eq!(detail.decision.state, DecisionState::Rejected);
    assert_eq!(detail.messages.len(), 2);
    assert!(detail.messages.iter().all(|m| m.author == "user"));
    assert!(w.engine.comment_decision(first, "  ").is_err());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_finished_decision_review_is_sent_to_the_main_agent_once() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# changed\nmore\n");
    wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("the generation to finish", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .all(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let decisions = w.engine.decisions(w.session.id).unwrap();
    assert!(decisions.len() >= 2);
    let heard = |w: &World| {
        format!(
            "{:?} {:?}",
            w.host
                .snapshot(&w.session.id)
                .map(|s| s.items)
                .unwrap_or_default(),
            w.engine.queue(w.session.id).items
        )
    };

    // A rejection always says why.
    assert!(
        w.engine
            .set_decision_state_with_comment(decisions[0].id, DecisionState::Rejected, Some("  "))
            .is_err()
    );
    // Nothing is sent while one is still open.
    for decision in &decisions[..decisions.len() - 1] {
        w.engine
            .set_decision_state(decision.id, DecisionState::Approved)
            .unwrap();
    }
    std::thread::sleep(Duration::from_millis(300));
    assert!(!heard(&w).contains("[Decision review"));
    // The last verdict sends one message: all approved.
    w.engine
        .set_decision_state(decisions[decisions.len() - 1].id, DecisionState::Approved)
        .unwrap();
    let text = wait_for("the review reaches the agent", || {
        let text = heard(&w);
        text.contains("[Decision review").then_some(text)
    });
    assert!(text.contains("approved all"), "{text}");

    // Reopened and rejected: only that one is the next round, with the developer's reason.
    let id = decisions[0].id;
    w.engine
        .set_decision_state(id, DecisionState::Pending)
        .unwrap();
    w.engine
        .set_decision_state_with_comment(id, DecisionState::Rejected, Some("Keep the old endpoint"))
        .unwrap();
    let text = wait_for("the rejection reaches the agent", || {
        let text = heard(&w);
        (text.matches("[Decision review").count() >= 2).then_some(text)
    });
    assert!(text.contains("rejected 1 of 1"), "{text}");
    assert!(text.contains("Keep the old endpoint"), "{text}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn deleting_all_artifacts_needs_the_chat_title_waits_for_running_work_and_leaves_the_chat_alone() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# changed\nmore\n");
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("the generation to finish", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .all(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let decision = w.engine.decisions(w.session.id).unwrap()[0].id;
    w.engine.comment_decision(decision, "a note").unwrap();
    w.engine
        .add_review_comment(
            checkpoint.id,
            "README.md",
            Some(1),
            super::artifacts::Side::Head,
            "look",
        )
        .unwrap();
    let title = w.db.get_session(w.session.id).unwrap().unwrap().title;

    // Not without typing the title back, exactly.
    assert!(w.engine.delete_artifacts(w.session.id, "").is_err());
    assert!(
        w.engine
            .delete_artifacts(w.session.id, &title.to_lowercase())
            .is_err()
    );
    assert!(
        w.engine
            .delete_artifacts(w.session.id, &format!("{title} "))
            .is_err()
    );
    assert!(!w.engine.decisions(w.session.id).unwrap().is_empty());

    // Not while something is being generated.
    let run =
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .remove(0);
    w.db.update_artifact(run.id, ArtifactStatus::Running, None, None, None, "now")
        .unwrap();
    let busy = w.engine.delete_artifacts(w.session.id, &title).unwrap_err();
    assert!(
        busy.message.contains("still being generated"),
        "{}",
        busy.message
    );
    w.db.update_artifact(run.id, ArtifactStatus::Ready, None, None, None, "now")
        .unwrap();

    // Then everything derived goes, and only that.
    let cleared = w.engine.delete_artifacts(w.session.id, &title).unwrap();
    assert_eq!((cleared.checkpoints, cleared.decisions), (1, 2));
    assert!(w.db.list_checkpoints(w.session.id).unwrap().is_empty());
    assert!(w.db.list_artifacts(w.session.id, None).unwrap().is_empty());
    assert!(w.engine.decisions(w.session.id).unwrap().is_empty());
    assert!(w.db.list_review_comments(checkpoint.id).unwrap().is_empty());
    assert!(
        w.db.get_session(w.session.id).unwrap().is_some(),
        "the chat stays"
    );
    assert_eq!(
        std::fs::read_to_string(w.repo.join("README.md")).unwrap(),
        "# changed\nmore\n",
        "so does the code"
    );
    // And a new change starts over with the numbering at 1.
    agent_turn_editing(&w, "README.md", "# changed again\n");
    let fresh = wait_for("a new checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    assert_eq!(fresh.seq, 1);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_selection_is_told_to_the_agent_as_what_the_user_has_selected_and_in_which_file() {
    let w = world();
    let context = BtwContext {
        space: "code".into(),
        item: Some(ContextItem {
            kind: "selection".into(),
            label: "README.md".into(),
            path: Some("README.md".into()),
            start_line: Some(2),
            end_line: Some(3),
            text: Some("line two\nline three".into()),
        }),
        active: Vec::new(),
    };
    let rendered = w.engine.btw_render_context(w.session.id, &context).unwrap();
    assert!(
        rendered.contains("The user has this text selected in the editor"),
        "{rendered}"
    );
    assert!(rendered.contains("File: README.md:2-3"), "{rendered}");
    assert!(rendered.contains("line two\nline three"), "{rendered}");
    assert!(!rendered.contains("Looking at:"), "{rendered}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn btw_is_read_only_by_default_and_queues_each_reply_for_the_main_chat() {
    let w = world();
    let context = BtwContext {
        space: "code".into(),
        item: Some(ContextItem {
            kind: "file".into(),
            label: "README.md".into(),
            path: Some("README.md".into()),
            start_line: Some(1),
            end_line: Some(2),
            text: None,
        }),
        active: Vec::new(),
    };
    let rendered = w.engine.btw_render_context(w.session.id, &context).unwrap();
    assert!(rendered.contains("File: README.md:1-2"), "{rendered}");
    assert!(rendered.contains("# demo"));
    assert!(
        !rendered.contains("line three"),
        "only the selected lines are attached"
    );

    let secret = BtwContext {
        space: "code".into(),
        item: Some(ContextItem {
            kind: "file".into(),
            label: ".env".into(),
            path: Some(".env".into()),
            start_line: None,
            end_line: None,
            text: None,
        }),
        active: Vec::new(),
    };
    assert!(
        !w.engine
            .btw_render_context(w.session.id, &secret)
            .unwrap()
            .contains("TOKEN")
    );
    let outside = BtwContext {
        space: "code".into(),
        item: Some(ContextItem {
            kind: "file".into(),
            label: "x".into(),
            path: Some("../../etc/passwd".into()),
            start_line: None,
            end_line: None,
            text: None,
        }),
        active: Vec::new(),
    };
    let rendered = w.engine.btw_render_context(w.session.id, &outside).unwrap();
    assert!(
        !rendered.contains("root:"),
        "files outside the worktree are never attached"
    );

    // A change needs explicit authorization.
    assert!(
        w.engine
            .btw_start(
                w.session.id,
                BtwMode::Change,
                "fix it",
                &context,
                ReturnPolicy::Manual,
                false
            )
            .is_err()
    );
    assert!(
        w.engine
            .btw_start(
                w.session.id,
                BtwMode::Ask,
                "  ",
                &context,
                ReturnPolicy::Manual,
                false
            )
            .is_err()
    );

    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "What does this file say?",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    assert_eq!(
        task.return_policy,
        ReturnPolicy::OnCompletion,
        "each completed BTW interaction is added to the main chat queue"
    );
    let done = wait_for("btw answer", || {
        let task = w.db.get_btw_task(task.id).unwrap().unwrap();
        (task.status == ArtifactStatus::Ready && task.returned_at.is_some()).then_some(task)
    });
    assert!(done.summary.unwrap().contains("nothing was modified"));
    let hidden = w.db.get_session(done.session_id).unwrap().unwrap();
    assert_eq!(hidden.kind, SessionKind::Btw);
    assert_eq!(hidden.parent_session_id, Some(w.session.id));
    // The main chat receives a compact update, marked as a parallel BTW conversation.
    let heard = format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items);
    assert!(heard.contains("[BTW subagent update"), "{heard}");
    assert!(heard.contains("Developer asked: What does this file say?"));
    assert_eq!(heard.matches("[BTW subagent update").count(), 1);
    assert_eq!(w.engine.btw_tasks(w.session.id).unwrap().len(), 1);
    // A completed BTW interaction is queued only once.
    std::thread::sleep(Duration::from_millis(200));
    let again = format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items);
    assert_eq!(again.matches("[BTW subagent update").count(), 1);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_private_btw_never_reaches_the_main_chat() {
    let w = world();
    let context = BtwContext {
        space: "code".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "Just between us: what is this?",
            &context,
            ReturnPolicy::Manual,
            false,
        )
        .unwrap();
    assert_eq!(task.return_policy, ReturnPolicy::Manual);
    let done = wait_for("btw answer", || {
        let task = w.db.get_btw_task(task.id).unwrap().unwrap();
        (task.status == ArtifactStatus::Ready).then_some(task)
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        w.db.get_btw_task(done.id)
            .unwrap()
            .unwrap()
            .returned_at
            .is_none()
    );
    assert!(
        !w.engine
            .queue(w.session.id)
            .items
            .iter()
            .any(|item| item.text.contains("[BTW subagent update"))
    );
    assert!(
        !format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items)
            .contains("[BTW subagent update")
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_read_only_btw_can_be_allowed_to_edit_and_keeps_its_conversation() {
    let w = world();
    let context = BtwContext {
        space: "chat".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "Why is this slow?",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    wait_for("btw answer", || {
        let task = w.db.get_btw_task(task.id).unwrap().unwrap();
        (task.status == ArtifactStatus::Ready).then_some(task)
    });
    let hidden = w.engine.btw_session(task.id).unwrap();
    assert_eq!(hidden.kind, SessionKind::Btw);

    let allowed = w.engine.btw_allow_edits(task.id).unwrap();
    assert_eq!(
        (allowed.id, allowed.kind),
        (hidden.id, SessionKind::Delegate)
    );
    assert_eq!(
        w.db.get_session(hidden.id).unwrap().unwrap().kind,
        SessionKind::Delegate
    );
    // Asking again is harmless, and a chat that is not a BTW is refused.
    assert_eq!(
        w.engine.btw_allow_edits(task.id).unwrap().kind,
        SessionKind::Delegate
    );
    assert!(
        w.engine
            .btw_allow_edits(crate::domain::BtwTaskId::new())
            .is_err()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn btw_does_what_it_was_asked_in_ataraxia_and_the_main_agent_hears_what_was_done() {
    let w = world();
    std::fs::write(
        w.repo.join("lib.py"),
        "def publish(x):\n    return x\n\n\ndef quiet():\n    return 1\n",
    )
    .unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "add lib"]);
    agent_turn_editing(
        &w,
        "lib.py",
        "def publish(x, y):\n    return x + y\n\n\ndef quiet():\n    return 1\n\n\ndef extra():\n    return 2\n",
    );
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    let before = priority_of(&w);
    let top = before.units[0].name.clone();
    let lowest = before.units.last().unwrap().clone();
    assert_ne!(top, lowest.name);

    // Nothing happens to the queue or the decisions until someone asks.
    assert!(w.db.list_review_comments(checkpoint.id).unwrap().is_empty());
    assert!(w.db.list_unit_priorities(checkpoint.id).unwrap().is_empty());

    let context = BtwContext {
        space: "code".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "comment on the first component, raise it, and generate decisions [fake:actions]",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    let done = wait_for("btw actions", || {
        let task = w.db.get_btw_task(task.id).unwrap().unwrap();
        (task.status == ArtifactStatus::Ready && task.returned_at.is_some()).then_some(task)
    });

    // The answer keeps its words and loses the machine block; what was done is listed after it.
    let summary = done.summary.unwrap();
    assert!(summary.starts_with("I commented on"), "{summary}");
    assert!(!summary.contains("ataraxia-actions"), "{summary}");
    assert!(summary.contains("Done in Ataraxia:"), "{summary}");
    assert!(
        summary.contains(&format!("- Commented on `{top}`")),
        "{summary}"
    );
    assert!(
        summary.contains(&format!("- Set the priority of `{top}` to 99")),
        "{summary}"
    );
    assert!(
        summary.contains("Could not comment:") && summary.contains("no_such_component"),
        "{summary}"
    );
    assert!(
        summary.contains("Started generating decisions") && summary.contains("focused on: retries"),
        "{summary}"
    );

    // The comment is marked as the agent's, on the component's first line.
    let comments = w.db.list_review_comments(checkpoint.id).unwrap();
    assert_eq!(
        comments.len(),
        1,
        "the one naming a component that does not exist was refused"
    );
    assert_eq!(comments[0].author, "agent");
    assert_eq!(comments[0].text, format!("Fake comment on {top}"));
    assert!(comments[0].line.is_some());

    // The priority was set on top of the computed queue, with its reason, and can be undone.
    let view = w.engine.review(w.session.id, None).unwrap();
    let raised = view
        .priority
        .unwrap()
        .units
        .into_iter()
        .find(|u| u.name == top)
        .unwrap();
    assert_eq!(raised.score, 99);
    assert!(
        raised.reasons[0].starts_with("The agent set the priority to 99"),
        "{:?}",
        raised.reasons
    );
    w.engine
        .reset_unit_priority(checkpoint.id, &raised.path, &raised.name)
        .unwrap();
    let restored = w
        .engine
        .review(w.session.id, None)
        .unwrap()
        .priority
        .unwrap();
    assert_ne!(
        restored.units.iter().find(|u| u.name == top).unwrap().score,
        99
    );

    // Decisions were started, with what BTW was told to look at.
    let runs =
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].provenance["focus"], "retries");

    // And the main chat received the summary, including what Ataraxia did.
    let heard = format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items);
    assert!(heard.contains("[BTW subagent update"), "{heard}");
    assert!(heard.contains("Done in Ataraxia:"), "{heard}");
    assert!(heard.contains("Set the priority of"), "{heard}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_btw_runs_on_the_provider_and_model_that_were_chosen_for_it() {
    let w = world();
    let context = BtwContext {
        space: "chat".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start_with(
            w.session.id,
            BtwMode::Ask,
            "what is a token?",
            &context,
            ReturnPolicy::Manual,
            false,
            Some(ProviderKind::Fake),
            Some("quick-model".into()),
            None,
        )
        .unwrap();
    let hidden = w.db.get_session(task.session_id).unwrap().unwrap();
    assert_eq!(hidden.provider, ProviderKind::Fake);
    assert_eq!(hidden.model.as_deref(), Some("quick-model"));
    // With nothing chosen it runs as the chat does.
    let plain = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "and a session?",
            &context,
            ReturnPolicy::Manual,
            false,
        )
        .unwrap();
    let hidden = w.db.get_session(plain.session_id).unwrap().unwrap();
    assert_eq!((hidden.provider, hidden.model), (w.session.provider, None));
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_btw_knows_what_every_space_has_open_and_is_a_subagent_of_the_chat() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    // Summoned from Code, with a decision and a file open in the other spaces.
    let context = BtwContext {
        space: "code".into(),
        item: Some(ContextItem {
            kind: "component".into(),
            label: "Component issue_token (function, high priority) in README.md".into(),
            path: Some("README.md".into()),
            start_line: Some(1),
            end_line: Some(1),
            text: None,
        }),
        active: vec![
            ContextItem {
                kind: "decision".into(),
                label: "Decision: Tokens expire in 15 minutes".into(),
                path: None,
                start_line: None,
                end_line: None,
                text: Some("Security decision #3 (pending): Tokens expire in 15 minutes".into()),
            },
            ContextItem {
                kind: "file".into(),
                label: "File: src/router.rs".into(),
                path: None,
                start_line: None,
                end_line: None,
                text: Some("- entry: Router".into()),
            },
        ],
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "does the decision hold for this function?",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    for needle in [
        "Component issue_token",
        "Also open in Ataraxia right now",
        "Tokens expire in 15 minutes",
        "File: src/router.rs",
    ] {
        assert!(
            task.context_text.contains(needle),
            "{needle} missing from: {}",
            task.context_text
        );
    }
    assert!(!task.context_text.contains("fork of that conversation"));

    // The investigation is one of the chat's subagents, with the question as its first message.
    let listed = w.host.snapshot(&w.session.id).unwrap().subagents;
    let record = listed
        .iter()
        .find(|item| item.id == task.session_id.0.to_string())
        .expect("listed among the subagents");
    assert!(record.title.starts_with("BTW: "));
    assert!(
        matches!(&record.items[0], ChatItem::Message(m) if m.text == "does the decision hold for this function?")
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_btw_from_the_chat_is_a_fork_of_the_conversation() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host
        .prompt(&w.session.id, "refactor the token module")
        .unwrap();
    wait_for("the main agent to answer", || {
        let items = w.host.snapshot(&w.session.id).unwrap().items;
        items
            .iter()
            .any(|item| matches!(item, ChatItem::Message(m) if m.role == ChatRole::Assistant && !m.text.is_empty()))
            .then_some(())
    });
    let context = BtwContext {
        space: "chat".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "what did we decide about expiry?",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    assert!(task.context_text.contains("fork of that conversation"));
    // The fork starts from the history: the question the developer asked the main agent is in what it got.
    let forked = w.host.snapshot(&task.session_id).unwrap().items;
    let first = forked
        .iter()
        .find_map(|item| match item {
            ChatItem::Message(m) if m.role == ChatRole::User => Some(m.text.clone()),
            _ => None,
        })
        .expect("the fork was prompted");
    assert!(first.contains("Conversation so far"), "{first}");
    assert!(
        first.contains("Developer: refactor the token module"),
        "{first}"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_btw_that_finishes_while_the_main_agent_is_busy_is_queued_without_waiting() {
    let w = world();
    // The main agent is in the middle of a turn.
    w.host.start_session(&w.session).unwrap();
    w.engine.turn_started(w.session.id);
    w.host
        .prompt(&w.session.id, "keep working on the migration")
        .unwrap();
    let context = BtwContext {
        space: "chat".into(),
        item: None,
        active: Vec::new(),
    };
    let task = w
        .engine
        .btw_start(
            w.session.id,
            BtwMode::Ask,
            "what is a token?",
            &context,
            ReturnPolicy::OnCompletion,
            false,
        )
        .unwrap();
    let done = wait_for("btw answer", || {
        let task = w.db.get_btw_task(task.id).unwrap().unwrap();
        (task.status == ArtifactStatus::Ready && task.returned_at.is_some()).then_some(task)
    });
    // The parent is still waiting for permission. The BTW turn finishes and leaves its update
    // in the queue without starting or waiting on the parent turn.
    std::thread::sleep(Duration::from_millis(900));
    assert!(done.returned_at.is_some());
    assert!(w.engine.queue(w.session.id).items.iter().any(|item| {
        item.text.contains("[BTW subagent update") && item.text.contains("what is a token?")
    }));
    assert!(
        !format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items)
            .contains("[BTW subagent update")
    );

    // The main turn ends: its queue sends the update, once.
    let request_id = wait_for("the permission request", || {
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .pending_permission
            .map(|p| p.request_id)
    });
    w.host
        .resolve_permission(
            &w.session.id,
            PermissionDecision {
                request_id,
                allow: true,
                remember: false,
                answers: Default::default(),
            },
        )
        .unwrap();
    let heard = wait_for("the main agent hears it", || {
        let heard = format!("{:?}", w.host.snapshot(&w.session.id).unwrap().items);
        heard.contains("[BTW subagent update").then_some(heard)
    });
    assert_eq!(heard.matches("[BTW subagent update").count(), 1, "{heard}");
    assert!(heard.contains("what is a token?"));
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn review_marks_comments_and_file_versions_work_against_a_checkpoint() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# demo\nline two\nline three\nadded\n");
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });

    let view = w.engine.review(w.session.id, None).unwrap();
    assert_eq!(view.checkpoint.as_ref().unwrap().id, checkpoint.id);
    assert_eq!(view.priority.as_ref().unwrap().files[0].path, "README.md");

    use super::artifacts::Side;
    assert_eq!(
        w.engine
            .code_file_at(checkpoint.id, "README.md", Side::Base)
            .unwrap()
            .unwrap(),
        "# demo\nline two\nline three\n"
    );
    assert!(
        w.engine
            .code_file_at(checkpoint.id, "README.md", Side::Head)
            .unwrap()
            .unwrap()
            .ends_with("added\n")
    );

    w.engine
        .set_review_mark(checkpoint.id, "README.md", ReviewState::Approved)
        .unwrap();
    assert!(
        w.engine
            .set_review_mark(checkpoint.id, "nope.txt", ReviewState::Approved)
            .is_err()
    );
    w.engine
        .add_review_comment(
            checkpoint.id,
            "README.md",
            Some(4),
            Side::Head,
            "why add this?",
        )
        .unwrap();
    assert!(
        w.engine
            .add_review_comment(checkpoint.id, "README.md", Some(4), Side::Head, "  ")
            .is_err()
    );
    let view = w.engine.review(w.session.id, Some(checkpoint.id)).unwrap();
    assert_eq!(view.marks.len(), 1);
    assert_eq!(view.comments.len(), 1);

    // Editing goes through the sandbox and detects an outside edit.
    let read = w
        .engine
        .code_read(w.session.worktree_id, "README.md")
        .unwrap();
    w.engine
        .code_write(
            w.session.worktree_id,
            "README.md",
            "mine\n",
            Some(read.mtime_ms),
        )
        .unwrap();
    assert!(
        w.engine
            .code_write(w.session.worktree_id, "../escape.txt", "x", None)
            .is_err()
    );
    assert!(
        w.engine
            .code_tree(w.session.worktree_id)
            .unwrap()
            .contains(&"README.md".to_string())
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn project_file_actions_update_the_tree_without_overwriting_or_staging_files() {
    use crate::domain::ErrorCode;
    use crate::ports::ProjectFileAction::{CreateFile, CreateFolder, Move, Trash};

    let w = world();
    let worktree = w.session.worktree_id;
    let change = |action| w.engine.code_change_file(worktree, action);
    let paths = || w.engine.code_tree(worktree).unwrap();
    change(CreateFolder {
        path: "drafts".into(),
    })
    .unwrap();
    change(CreateFolder {
        path: "drafts/empty".into(),
    })
    .unwrap();
    std::fs::write(w.repo.join(".gitignore"), "ignored/\n").unwrap();
    std::fs::create_dir(w.repo.join("ignored")).unwrap();
    let listed = paths();
    assert!(listed.contains(&"drafts/empty/".to_string()));
    assert!(!listed.contains(&"ignored/".to_string()));

    assert_eq!(
        change(CreateFile {
            path: "README.md".into()
        })
        .unwrap_err()
        .code,
        ErrorCode::Conflict,
    );
    assert_eq!(
        change(Move {
            path: "README.md".into(),
            to: ".env".into()
        })
        .unwrap_err()
        .code,
        ErrorCode::Conflict,
    );
    assert!(
        change(Trash {
            path: ".git".into()
        })
        .is_err()
    );
    assert!(
        change(CreateFile {
            path: "drafts/../outside".into()
        })
        .is_err()
    );

    change(Move {
        path: "README.md".into(),
        to: "readme.md".into(),
    })
    .unwrap();
    let listed = paths();
    assert!(listed.contains(&"readme.md".to_string()));
    assert!(!listed.contains(&"README.md".to_string()));
    change(Move {
        path: "readme.md".into(),
        to: "drafts/notes.md".into(),
    })
    .unwrap();
    let listed = paths();
    assert!(!listed.contains(&"README.md".to_string()));
    assert!(listed.contains(&"drafts/notes.md".to_string()));
    assert_eq!(
        w.engine
            .code_read(worktree, "drafts/notes.md")
            .unwrap()
            .text,
        "# demo\nline two\nline three\n",
    );
    git(&w.repo, &["diff", "--cached", "--quiet"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_chat_with_no_checkpoint_shows_no_diff_until_one_is_asked_for() {
    let w = world();
    std::fs::write(w.repo.join("README.md"), "# edited by hand\n").unwrap();
    // Edited files alone are not a diff nobody chose: opening the review records nothing.
    for _ in 0..2 {
        let view = w.engine.review(w.session.id, None).unwrap();
        assert!(view.checkpoint.is_none() && view.priority.is_none());
    }
    assert!(w.db.list_checkpoints(w.session.id).unwrap().is_empty());

    // Asking for one ("Check for changes") records the working tree against HEAD.
    let checkpoint = w
        .engine
        .refresh_checkpoint(w.session.id)
        .unwrap()
        .expect("manual checkpoint");
    assert_eq!(checkpoint.source, crate::domain::CheckpointSource::Manual);
    assert_eq!(checkpoint.files.len(), 1);
    let view = w.engine.review(w.session.id, None).unwrap();
    assert_eq!(view.checkpoint.unwrap().id, checkpoint.id);
    // Nothing changed since: the same checkpoint is reused.
    let again = w.engine.refresh_checkpoint(w.session.id).unwrap().unwrap();
    assert_eq!(again.id, checkpoint.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_turn_stops_listing_the_files_that_were_put_back_the_way_they_were() {
    let w = world();
    w.engine.turn_started(w.session.id);
    std::fs::write(w.repo.join("README.md"), "# demo\nturn edit\n").unwrap();
    std::fs::write(w.repo.join("notes.md"), "new file\n").unwrap();
    w.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: w.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });
    let turn = wait_for("turn checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    assert_eq!(turn.files.len(), 2);
    wait_for("review queue", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::ReviewPriority))
            .unwrap()
            .into_iter()
            .next()
    });

    // One file goes back to what it was: only the other is still a change.
    std::fs::write(w.repo.join("README.md"), "# demo\nline two\nline three\n").unwrap();
    let view = w.engine.review(w.session.id, None).unwrap();
    let shown = view.checkpoint.unwrap();
    assert_eq!(shown.id, turn.id);
    let paths: Vec<&str> = shown.files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(paths, ["notes.md"]);
    let queue = view.priority.unwrap();
    assert!(queue.files.iter().all(|file| file.path == "notes.md"));
    assert!(queue.units.iter().all(|unit| unit.path == "notes.md"));
    assert_eq!(w.engine.repo_changes(w.session.id).unwrap()[0].files, 1);

    // The other is removed: nothing is left to review, and nothing stale stands in for it.
    std::fs::remove_file(w.repo.join("notes.md")).unwrap();
    let view = w.engine.review(w.session.id, None).unwrap();
    assert!(view.checkpoint.is_none() && view.priority.is_none());
    assert_eq!(w.engine.repo_changes(w.session.id).unwrap()[0].files, 0);

    // Edited again, it is a change again.
    std::fs::write(w.repo.join("README.md"), "# demo\nagain\n").unwrap();
    let view = w.engine.review(w.session.id, None).unwrap();
    let paths: Vec<String> = view
        .checkpoint
        .unwrap()
        .files
        .into_iter()
        .map(|file| file.path)
        .collect();
    assert_eq!(paths, ["README.md"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_comparison_is_shown_only_while_it_is_chosen_and_never_stands_in_for_the_agents_turns() {
    let w = world();
    git(&w.repo, &["checkout", "-q", "-b", "feature"]);
    std::fs::write(w.repo.join("feature.py"), "def feature():\n    return 1\n").unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "feature work"]);

    // A comparison on its own: asking for "no comparison" shows nothing, not that diff.
    let compared = w.engine.compare(w.session.id, "main", None, true).unwrap();
    assert_eq!(compared.files.len(), 1);
    let view = w.engine.review(w.session.id, None).unwrap();
    assert!(
        view.checkpoint.is_none(),
        "a stale comparison must not come back as the default view"
    );
    // It is still there by id, for as long as it is chosen.
    let view = w.engine.review(w.session.id, Some(compared.id)).unwrap();
    assert_eq!(view.checkpoint.unwrap().id, compared.id);

    // The agent's turn is what the default view shows, even though the comparison came later.
    agent_turn_editing(&w, "README.md", "# demo\nturn edit\n");
    let turn = wait_for("turn checkpoint", || {
        w.db.latest_checkpoint(w.session.id)
            .unwrap()
            .filter(|c| c.source == crate::domain::CheckpointSource::Turn)
    });
    let compared_again = w.engine.compare(w.session.id, "main", None, true).unwrap();
    assert_ne!(compared_again.id, turn.id);
    let view = w.engine.review(w.session.id, None).unwrap();
    assert_eq!(view.checkpoint.unwrap().id, turn.id);

    // An explicit check builds on the turn, not on the comparison.
    std::fs::write(w.repo.join("README.md"), "# demo\nturn edit\nmore\n").unwrap();
    let manual = w.engine.refresh_checkpoint(w.session.id).unwrap().unwrap();
    assert_eq!(manual.base_rev, turn.head_rev);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn work_left_running_by_a_previous_run_is_failed_not_forgotten() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# x\n");
    let checkpoint = wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("decision artifact", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .any(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let artifact =
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .remove(0);
    w.db.update_artifact(
        artifact.id,
        ArtifactStatus::Running,
        None,
        None,
        None,
        "now",
    )
    .unwrap();
    w.engine.recover();
    let after = w.db.get_artifact(artifact.id).unwrap().unwrap();
    assert_eq!(after.status, ArtifactStatus::Failed);
    assert!(after.error.unwrap().contains("Retry"));
    // Retrying re-runs it without a duplicate.
    w.engine.retry_artifact(artifact.id).unwrap();
    wait_for("retry", || {
        let a = w.db.get_artifact(artifact.id).unwrap().unwrap();
        (a.status == ArtifactStatus::Ready).then_some(())
    });
    assert_eq!(
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .len(),
        1
    );
    let _ = (checkpoint, &w.events);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn subagent_conversations_survive_a_restart() {
    use crate::domain::{SubagentRecord, SubagentStatus};
    let w = world();
    w.db.replace_subagents(
        w.session.id,
        &[SubagentRecord {
            id: "sub-1".into(),
            title: "explorer".into(),
            status: SubagentStatus::Running,
            detached: true,
            items: Vec::new(),
        }],
    )
    .unwrap();
    w.host.start_session(&w.session).unwrap();
    let snapshot = w.host.snapshot(&w.session.id).unwrap();
    assert_eq!(snapshot.subagents.len(), 1);
    // It cannot still be running: the process that ran it is gone.
    assert_eq!(snapshot.subagents[0].status, SubagentStatus::Failed);
    let _ = std::fs::remove_dir_all(&w.repo);
    let _ = w.host.snapshot(&w.session.id);
    let _: &dyn Git = &GitCli;
}

fn priority_of(w: &World) -> crate::app::review::ReviewPriority {
    let artifact = wait_for("review priority", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::ReviewPriority))
            .unwrap()
            .into_iter()
            .next()
    });
    serde_json::from_value(artifact.content).unwrap()
}

#[test]
fn the_review_queue_is_ranked_from_the_code_and_explains_every_point() {
    let w = world();
    std::fs::write(
        w.repo.join("lib.py"),
        "def publish(x):\n    return x\n\n\ndef quiet():\n    return 1\n",
    )
    .unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "add lib"]);
    agent_turn_editing(
        &w,
        "lib.py",
        "def publish(x, y):\n    return x + y\n\n\ndef quiet():\n    return 1\n\n\ndef extra():\n    return 2\n",
    );

    let priority = priority_of(&w);
    assert_eq!(priority.languages, vec!["python".to_string()]);
    let names: Vec<&str> = priority.units.iter().map(|u| u.name.as_str()).collect();
    assert!(
        names.contains(&"publish") && names.contains(&"extra"),
        "{names:?}"
    );
    assert!(!names.contains(&"quiet"), "untouched code is not a unit");
    // The changed public signature leads, and each of its points has a reason.
    assert_eq!(priority.units[0].name, "publish");
    assert!(
        priority.units[0]
            .factors
            .iter()
            .any(|f| f.component == "contract")
    );
    assert!(priority.units[0].reasons.iter().all(|r| r.ends_with(')')));
    // Components are the classes, impls or files that hold the units: no model groups them.
    assert!(priority.components.iter().all(|c| c.path.is_some()));
    // And no model took part: no hidden analysis session, a queue that is ready on arrival.
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());
    let artifact =
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::ReviewPriority))
            .unwrap()
            .remove(0);
    assert_eq!(artifact.status, ArtifactStatus::Ready);
    assert_eq!(artifact.provenance["generator"], "tree-sitter+heuristics");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_decision_is_a_thread_that_outlives_the_code_and_collects_commits() {
    let w = world();
    agent_turn_editing(&w, "README.md", "# changed\nmore\n");
    wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    w.engine
        .generate_decisions(w.session.id, None, None, None)
        .unwrap();
    wait_for("the generation to finish", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::Decision))
            .unwrap()
            .iter()
            .all(|a| a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let decisions = w.engine.decisions(w.session.id).unwrap();
    let id = decisions[0].id;

    // The reviewer can open one by hand, like an issue.
    let manual = w
        .engine
        .create_decision(
            w.session.id,
            "Should retries be capped?",
            "",
            crate::domain::DecisionKind::Behavior,
            Vec::new(),
            "you",
        )
        .unwrap();
    assert_eq!(manual.seq, 3);
    assert_eq!(manual.opened_by, "you");
    assert_eq!(manual.summary, "Should retries be capped?");
    assert!(
        w.engine
            .create_decision(
                w.session.id,
                " ",
                "x",
                crate::domain::DecisionKind::Other,
                Vec::new(),
                "you"
            )
            .is_err()
    );

    // The code changes and is committed: the commit shows up first, because it touches the
    // files the decision is about.
    std::fs::write(w.repo.join("README.md"), "# changed again\n").unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "rework readme"]);
    let candidates = w.engine.decision_commit_candidates(id).unwrap();
    assert!(candidates[0].touches_decision_files);
    assert_eq!(candidates[0].commit.subject, "rework readme");
    assert!(!candidates[0].linked);

    let linked = w
        .engine
        .link_decision_commit(
            id,
            &candidates[0].commit.short,
            "Changes the answer",
            "user",
        )
        .unwrap();
    assert_eq!(linked.rev, candidates[0].commit.rev);
    assert_eq!(linked.linked_by, "user");
    // Linking it again only updates the note.
    w.engine
        .link_decision_commit(id, "HEAD", "Reworked the intro", "agent")
        .unwrap();
    let detail = w.engine.decision_detail(id).unwrap();
    assert_eq!(detail.commits.len(), 1);
    assert_eq!(detail.commits[0].note, "Reworked the intro");
    assert!(w.engine.decision_commit_candidates(id).unwrap()[0].linked);
    assert!(
        w.engine
            .link_decision_commit(id, "no-such-commit", "", "user")
            .is_err()
    );

    // The thread is still there, still open, with its history.
    assert_eq!(detail.decision.state, DecisionState::Pending);
    w.engine.unlink_decision_commit(id, &linked.rev).unwrap();
    assert!(w.engine.decision_detail(id).unwrap().commits.is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn any_two_revisions_can_be_compared_and_the_same_comparison_is_the_same_checkpoint() {
    let w = world();
    git(&w.repo, &["checkout", "-q", "-b", "feature"]);
    std::fs::write(w.repo.join("feature.py"), "def feature():\n    return 1\n").unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "feature work"]);
    git(&w.repo, &["checkout", "-q", "main"]);
    std::fs::write(
        w.repo.join("main_only.py"),
        "def on_main():\n    return 2\n",
    )
    .unwrap();
    git(&w.repo, &["add", "."]);
    git(&w.repo, &["commit", "-q", "-m", "main moved"]);

    // main..feature as a pull request shows it: only what the branch added.
    let pr = w
        .engine
        .compare(w.session.id, "main", Some("feature"), true)
        .unwrap();
    assert_eq!(pr.source, crate::domain::CheckpointSource::Compare);
    assert_eq!(pr.base_label.as_deref(), Some("main (merge base)"));
    assert_eq!(pr.head_label.as_deref(), Some("feature"));
    assert!(
        !pr.head_live,
        "a branch is a fixed revision, not something to edit"
    );
    assert_eq!(
        pr.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
        ["feature.py"]
    );

    // Without the merge base, main's own commit shows up as a deletion on the way to feature.
    let direct = w
        .engine
        .compare(w.session.id, "main", Some("feature"), false)
        .unwrap();
    assert_ne!(direct.id, pr.id);
    assert!(direct.files.iter().any(|f| f.path == "main_only.py"));

    // Asking for the same comparison again is the same checkpoint.
    assert_eq!(
        w.engine
            .compare(w.session.id, "main", Some("feature"), true)
            .unwrap()
            .id,
        pr.id
    );

    // The working tree as head: live, editable.
    std::fs::write(w.repo.join("scratch.py"), "def scratch():\n    return 3\n").unwrap();
    let live = w
        .engine
        .compare(w.session.id, "feature", None, false)
        .unwrap();
    assert!(live.head_live);
    assert_eq!(live.head_label.as_deref(), Some("working tree"));
    assert!(live.files.iter().any(|f| f.path == "scratch.py"));

    // Bad input is refused plainly.
    assert!(
        w.engine
            .compare(w.session.id, "no-such-branch", None, false)
            .is_err()
    );
    assert!(
        w.engine
            .compare(w.session.id, "--output=/tmp/x", None, false)
            .is_err()
    );
    let same = w
        .engine
        .compare(w.session.id, "feature", Some("feature"), false)
        .unwrap_err();
    assert!(same.message.contains("no differences"), "{}", same.message);

    // The selector's choices.
    let refs = w.engine.code_refs(w.session.id).unwrap();
    assert!(refs.refs.iter().any(|r| r.name == "feature"));
    assert_eq!(refs.current.as_deref(), Some("main"));

    // A comparison has its own review queue, and the model judges it too.
    wait_for("queue for the comparison", || {
        w.db.list_artifacts(w.session.id, Some(ArtifactKind::ReviewPriority))
            .unwrap()
            .iter()
            .any(|a| a.checkpoint_id == pr.id && a.status == ArtifactStatus::Ready)
            .then_some(())
    });
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// A second repository, added to the world's chat as a member of its workspace.
fn add_second_repository(w: &World) -> (PathBuf, RepositoryId) {
    let other = std::env::temp_dir().join(format!("ataraxia-engine-b-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&other).unwrap();
    git(&other, &["init", "-q", "-b", "main"]);
    git(&other, &["config", "user.email", "t@example.com"]);
    git(&other, &["config", "user.name", "T"]);
    git(&other, &["config", "commit.gpgsign", "false"]);
    std::fs::write(other.join("api.txt"), "one\ntwo\n").unwrap();
    git(&other, &["add", "."]);
    git(&other, &["commit", "-q", "-m", "init"]);
    let now = "2026-01-01T00:00:00Z".to_string();
    let repository = Repository {
        id: RepositoryId::new(),
        root: other.clone(),
        name: "api".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    w.db.upsert_repository(&repository).unwrap();
    let worktree = Worktree {
        id: WorktreeId::new(),
        repository_id: repository.id,
        path: other.clone(),
        branch: Some("main".into()),
        head: None,
        created_at: now.clone(),
        updated_at: now,
    };
    w.db.upsert_worktree(&worktree).unwrap();
    w.db.set_session_worktrees(w.session.id, &[worktree.id])
        .unwrap();
    (other, repository.id)
}

#[test]
fn a_turn_that_changes_two_repositories_leaves_one_checkpoint_in_each_and_each_is_reviewed_alone() {
    let w = world();
    let (other, other_id) = add_second_repository(&w);

    w.engine.turn_started(w.session.id);
    std::fs::write(
        w.repo.join("README.md"),
        "# demo\nchanged here\nline three\n",
    )
    .unwrap();
    std::fs::write(other.join("api.txt"), "one\ntwo\nthree\n").unwrap();
    std::fs::write(other.join("new.txt"), "fresh\n").unwrap();
    w.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: w.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });

    let all = wait_for("both checkpoints", || {
        let list = w.db.list_checkpoints(w.session.id).unwrap();
        (list.len() == 2).then_some(list)
    });
    assert_eq!(all[0].seq + 1, all[1].seq);
    assert_eq!(
        all[0].turn_id, all[1].turn_id,
        "one turn, one checkpoint per repository"
    );

    // Its own repository by default, the other one when asked for.
    let own = w.engine.review_in(w.session.id, None, None).unwrap();
    assert_eq!(own.checkpoints.len(), 1);
    assert_eq!(
        own.checkpoint.as_ref().unwrap().repository_id,
        w.session.repository_id
    );
    assert_eq!(own.checkpoint.unwrap().files[0].path, "README.md");
    let there = w
        .engine
        .review_in(w.session.id, None, Some(other_id))
        .unwrap();
    let mut files: Vec<String> = there
        .checkpoint
        .as_ref()
        .unwrap()
        .files
        .iter()
        .map(|file| file.path.clone())
        .collect();
    files.sort();
    assert_eq!(files, ["api.txt", "new.txt"]);
    assert_eq!(
        there.checkpoints.len(),
        1,
        "a repository lists only its own checkpoints"
    );

    // The selector's counts: nothing is marked yet, and marking one file lowers them.
    let counts = w.engine.repo_changes(w.session.id).unwrap();
    let of = |id: RepositoryId| {
        counts
            .iter()
            .find(|item| item.repository_id == id)
            .copied()
            .unwrap()
    };
    assert_eq!(
        (
            of(w.session.repository_id).files,
            of(w.session.repository_id).unreviewed
        ),
        (1, 1)
    );
    assert_eq!((of(other_id).files, of(other_id).unreviewed), (2, 2));
    let checkpoint = there.checkpoint.unwrap();
    w.engine
        .set_review_mark(checkpoint.id, "api.txt", ReviewState::Approved)
        .unwrap();
    let counts = w.engine.repo_changes(w.session.id).unwrap();
    assert_eq!(
        counts
            .iter()
            .find(|item| item.repository_id == other_id)
            .unwrap()
            .unreviewed,
        1
    );

    // Refreshing and comparing act on the repository asked for.
    git(&other, &["checkout", "-q", "-b", "feature"]);
    git(&other, &["add", "."]);
    git(&other, &["commit", "-q", "-m", "more"]);
    let compared = w
        .engine
        .compare_in(w.session.id, "main", None, false, Some(other_id))
        .unwrap();
    assert_eq!(compared.repository_id, other_id);
    let refs = w.engine.code_refs_in(w.session.id, Some(other_id)).unwrap();
    assert!(refs.refs.iter().any(|item| item.name == "main"));
    assert!(
        w.engine
            .refresh_checkpoint_in(w.session.id, Some(RepositoryId::new()))
            .is_err()
    );

    let _ = std::fs::remove_dir_all(&w.repo);
    let _ = std::fs::remove_dir_all(&other);
}

#[test]
fn a_helper_session_looks_at_the_same_repositories_as_its_chat() {
    let w = world();
    let (other, _) = add_second_repository(&w);
    let helper = w
        .engine
        .hidden_session(&w.session, SessionKind::Analysis, "Helper")
        .unwrap();
    assert_eq!(
        w.db.session_worktrees(helper.id).unwrap(),
        w.db.session_worktrees(w.session.id).unwrap()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
    let _ = std::fs::remove_dir_all(&other);
}

// ---------------------------------------------------------------- message queue

fn user_texts(w: &World) -> Vec<String> {
    w.host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .into_iter()
        .filter_map(|item| match item {
            ChatItem::Message(message) if message.role == ChatRole::User => Some(message.text),
            _ => None,
        })
        .collect()
}

/// The permission request the agent is parked on, once it is not `after`.
fn next_request(w: &World, after: Option<PermissionRequestId>) -> PermissionRequestId {
    wait_for("a permission request", || {
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .pending_permission
            .map(|pending| pending.request_id)
            .filter(|id| Some(*id) != after)
    })
}

fn approve(w: &World, request: PermissionRequestId) {
    w.host
        .resolve_permission(
            &w.session.id,
            PermissionDecision {
                request_id: request,
                allow: true,
                remember: false,
                answers: Default::default(),
            },
        )
        .unwrap();
}

fn queued_texts(w: &World) -> Vec<String> {
    w.engine
        .queue(w.session.id)
        .items
        .into_iter()
        .map(|item| item.text)
        .collect()
}

#[test]
fn redirecting_a_permission_stops_the_turn_and_sends_the_instruction_first() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let request = next_request(&w, None);
    w.engine
        .enqueue(w.session.id, "queued", Vec::new())
        .unwrap();
    w.engine
        .redirect_permission(w.session.id, request, "Use a different command.")
        .unwrap();
    let next = next_request(&w, Some(request));
    assert_eq!(
        user_texts(&w),
        [
            "first",
            "I declined the last permission request. Use a different command.",
        ]
    );
    assert_eq!(queued_texts(&w), ["queued"]);
    approve(&w, next);
    let queued_request = next_request(&w, Some(next));
    approve(&w, queued_request);
}

#[test]
fn limit_resumes_the_interrupted_task_before_the_queue() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    let turn = w.host.prompt(&w.session.id, "first").unwrap();
    next_request(&w, None);
    w.engine
        .enqueue(w.session.id, "queued", Vec::new())
        .unwrap();
    w.engine.on_agent_event(&AgentEvent::RateLimited {
        session_id: w.session.id,
        turn_id: turn,
        resets_at: 100,
    });
    w.host.cancel(&w.session.id, None).unwrap();
    wait_for("rate wait ready", || {
        w.engine
            .rate_waits
            .lock()
            .get(&w.session.id)
            .filter(|wait| wait.2)
            .cloned()
    });
    w.engine.rate_limit_tick(99);
    assert_eq!(user_texts(&w), ["first"]);
    w.engine.rate_limit_tick(100);
    let request = next_request(&w, None);
    let texts = user_texts(&w);
    assert_eq!(texts.len(), 2);
    assert!(texts[1].starts_with("Continue the task interrupted by the usage limit"));
    assert_eq!(queued_texts(&w), ["queued"]);
    approve(&w, request);
    wait_for("queued message", || {
        (user_texts(&w).len() == 3).then_some(())
    });
    assert_eq!(user_texts(&w)[2], "queued");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn canceling_a_rate_wait_prevents_automatic_resume() {
    let w = world();
    w.engine
        .rate_waits
        .lock()
        .insert(w.session.id, ("turn".into(), 100, true));
    w.engine.cancel_rate_wait(w.session.id);
    w.engine.rate_limit_tick(100);
    assert!(w.engine.rate_waits.lock().is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_machine_is_kept_awake_only_while_work_is_pending() {
    let w = world();
    assert_eq!(w.engine.pending_work(), None);
    w.engine
        .rate_waits
        .lock()
        .insert(w.session.id, ("turn".into(), 100, true));
    assert!(w.engine.pending_work().is_some());
    w.engine.cancel_rate_wait(w.session.id);
    assert_eq!(w.engine.pending_work(), None);
    w.host.start_session(&w.session).unwrap();
    assert_eq!(
        w.engine.pending_work(),
        None,
        "an idle open chat does not count"
    );
    w.engine
        .schedule_add(w.session.id, "check the release", 60, None)
        .unwrap();
    assert!(w.engine.pending_work().is_some());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn queued_messages_go_out_one_after_another_as_each_turn_ends() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);

    w.engine
        .enqueue(w.session.id, "second", Vec::new())
        .unwrap();
    w.engine
        .enqueue(w.session.id, "  third  ", Vec::new())
        .unwrap();
    assert_eq!(queued_texts(&w), ["second", "third"]);
    assert_eq!(user_texts(&w), ["first"], "nothing is sent mid-turn");

    approve(&w, first);
    let second = next_request(&w, Some(first));
    assert_eq!(user_texts(&w), ["first", "second"]);
    assert_eq!(queued_texts(&w), ["third"]);

    approve(&w, second);
    let third = next_request(&w, Some(second));
    assert_eq!(user_texts(&w), ["first", "second", "third"]);
    assert!(w.engine.queue(w.session.id).items.is_empty());

    approve(&w, third);
    wait_for("the last turn to end", || {
        (w.host.status(&w.session.id).unwrap() == SessionStatus::Ready).then_some(())
    });
    assert_eq!(user_texts(&w).len(), 3);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn stopping_a_turn_holds_the_queue_until_the_user_decides() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    next_request(&w, None);
    w.engine
        .enqueue(w.session.id, "second", Vec::new())
        .unwrap();

    w.host.cancel(&w.session.id, None).unwrap();
    wait_for("the queue to pause", || {
        w.engine.queue(w.session.id).paused.then_some(())
    });
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(user_texts(&w), ["first"], "a stop is not 'and carry on'");
    assert_eq!(queued_texts(&w), ["second"]);

    // Sending it by name is the way on.
    let id = w.engine.queue(w.session.id).items[0].id.clone();
    let queue = w.engine.queue_send_now(w.session.id, &id).unwrap();
    assert!(queue.items.is_empty() && !queue.paused);
    assert_eq!(user_texts(&w), ["first", "second"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// The turn sits in reasoning, as far as the host can tell.
fn ponder(w: &World) {
    w.host.start_session(&w.session).unwrap();
    w.host
        .prompt(&w.session.id, "ATARAXIA_TASK:ponder what to do")
        .unwrap();
    wait_for("the model to start reasoning", || {
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(item, ChatItem::Message(m) if m.role == ChatRole::Reasoning))
            .then_some(())
    });
}

#[test]
fn a_turn_that_thinks_too_long_is_stopped_and_told_to_continue() {
    let w = world();
    ponder(&w);
    w.engine.enqueue(w.session.id, "later", Vec::new()).unwrap();

    // Not yet: the limit is longer than it has been thinking.
    w.engine.thinking_tick(std::time::Duration::from_secs(3600));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(user_texts(&w), ["ATARAXIA_TASK:ponder what to do"]);

    w.engine.thinking_tick(std::time::Duration::ZERO);
    // The fake agent's turn on the order asks for a permission; once it is given the turn ends
    // well and the queue goes on.
    approve(&w, next_request(&w, None));
    let texts = wait_for("the order to continue and then the queued message", || {
        let texts = user_texts(&w);
        (texts.len() == 3).then_some(texts)
    });
    assert!(
        texts[1].starts_with("Ataraxia stopped your last turn"),
        "{texts:?}"
    );
    assert_eq!(texts[2], "later", "the queue went on behind it");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn stopping_a_long_thought_leaves_a_queue_the_person_paused_paused() {
    let w = world();
    ponder(&w);
    w.engine.enqueue(w.session.id, "later", Vec::new()).unwrap();
    w.engine.queue_set_paused(w.session.id, true).unwrap();

    w.engine.thinking_tick(std::time::Duration::ZERO);
    wait_for("the order to continue", || {
        (user_texts(&w).len() == 2).then_some(())
    });
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(user_texts(&w).len(), 2, "the paused queue did not go on");
    assert_eq!(queued_texts(&w), ["later"]);
    assert!(w.engine.queue(w.session.id).paused);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn an_agent_that_left_something_undone_holds_the_queue_when_its_turn_ends() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);
    w.engine
        .enqueue(w.session.id, "second", Vec::new())
        .unwrap();

    // Asking to hold changes nothing mid-turn, and the turn then ends well.
    w.engine
        .queue_pause(w.session.id, Some("  The deploy\n needs a token  "))
        .unwrap();
    assert!(!w.engine.queue(w.session.id).paused);
    approve(&w, first);
    wait_for("the queue to hold", || {
        w.engine.queue(w.session.id).paused.then_some(())
    });
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(
        user_texts(&w),
        ["first"],
        "the next message must not run on top of the problem"
    );
    let queue = w.engine.queue(w.session.id);
    assert_eq!(queue.reason.as_deref(), Some("The deploy needs a token"));
    assert_eq!(queued_texts(&w), ["second"]);

    // The user decides: Send now goes through, and the pause and its reason are gone.
    let id = queue.items[0].id.clone();
    let queue = w.engine.queue_send_now(w.session.id, &id).unwrap();
    assert!(queue.items.is_empty() && !queue.paused && queue.reason.is_none());
    assert_eq!(user_texts(&w), ["first", "second"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_pause_the_agent_asked_for_leaves_nothing_behind_when_the_queue_is_empty() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);
    w.engine.queue_pause(w.session.id, None).unwrap();
    approve(&w, first);
    wait_for("the turn to end", || {
        (w.host.status(&w.session.id).unwrap() == SessionStatus::Ready).then_some(())
    });
    // Nothing was queued, so the hold ended with the turn: a later message is not held back.
    std::thread::sleep(Duration::from_millis(200));
    let queue = w.engine.enqueue(w.session.id, "later", Vec::new()).unwrap();
    assert!(!queue.paused);
    assert_eq!(user_texts(&w), ["first", "later"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn send_now_stops_the_turn_and_puts_that_message_ahead_of_the_rest() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);
    w.engine
        .enqueue(w.session.id, "second", Vec::new())
        .unwrap();
    w.engine.enqueue(w.session.id, "third", Vec::new()).unwrap();
    let third_id = w.engine.queue(w.session.id).items[1].id.clone();

    w.engine.queue_send_now(w.session.id, &third_id).unwrap();
    let forced = next_request(&w, Some(first));
    assert_eq!(user_texts(&w), ["first", "third"]);
    assert_eq!(queued_texts(&w), ["second"], "the rest keeps its place");
    assert!(!w.engine.queue(w.session.id).paused);

    // The forced message finishes well, so the queue carries on by itself.
    approve(&w, forced);
    next_request(&w, Some(forced));
    assert_eq!(user_texts(&w), ["first", "third", "second"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// Several ends of turn reaching the queue at once (and a forced message) must not send the same
/// message twice.
#[test]
fn a_queued_message_is_sent_once_however_many_callers_reach_the_queue_together() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    for round in 0..40 {
        let text = format!("round {round}");
        w.host.prompt(&w.session.id, "busy").unwrap();
        let busy = next_request(&w, None);
        w.engine.enqueue(w.session.id, &text, Vec::new()).unwrap();

        // The turn ends and, at the same moment, other callers ask the queue to go on.
        let start = std::sync::Arc::new(std::sync::Barrier::new(5));
        let callers: Vec<_> = (0..4)
            .map(|_| {
                let (engine, start, id) = (w.engine.clone(), start.clone(), w.session.id);
                std::thread::spawn(move || {
                    start.wait();
                    engine.queue_advance(id, true);
                })
            })
            .collect();
        start.wait();
        approve(&w, busy);
        for caller in callers {
            caller.join().unwrap();
        }
        // Whatever went out is parked at its permission request: let it end.
        let sent = next_request(&w, Some(busy));
        approve(&w, sent);
        wait_for("the queue to settle", || {
            (w.engine.queue(w.session.id).items.is_empty() && !w.engine.is_working(w.session.id))
                .then_some(())
        });
        let times = user_texts(&w).iter().filter(|item| **item == text).count();
        assert_eq!(times, 1, "{text} was sent {times} times");
    }
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// The person holds the queue (after a /compact, say): the turn ends well and nothing is sent
/// until they let it go on.
#[test]
fn a_queue_the_person_holds_waits_after_a_turn_that_ended_well_until_it_is_resumed() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "busy").unwrap();
    let busy = next_request(&w, None);
    w.engine.enqueue(w.session.id, "later", Vec::new()).unwrap();

    // Held while the turn runs, it already shows as paused.
    let held = w.engine.queue_set_paused(w.session.id, true).unwrap();
    assert!(held.paused);
    assert_eq!(held.reason, None);
    approve(&w, busy);
    wait_for("the turn to end", || {
        (!w.engine.is_working(w.session.id)).then_some(())
    });
    assert_eq!(queued_texts(&w), ["later"], "nothing goes out by itself");
    assert!(w.engine.queue(w.session.id).paused);
    assert_eq!(user_texts(&w), ["busy"]);

    // Resumed with the agent free, the message goes out at once.
    let resumed = w.engine.queue_set_paused(w.session.id, false).unwrap();
    assert!(!resumed.paused);
    let sent = next_request(&w, Some(busy));
    assert_eq!(user_texts(&w), ["busy", "later"]);
    approve(&w, sent);
    assert!(w.engine.queue(w.session.id).items.is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn resuming_a_queue_that_is_not_held_changes_nothing_and_an_empty_queue_has_nothing_to_hold() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    assert!(
        w.engine
            .queue_set_paused(w.session.id, false)
            .unwrap()
            .items
            .is_empty()
    );
    let held = w.engine.queue_set_paused(w.session.id, true).unwrap();
    assert!(held.items.is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_message_queued_while_the_agent_is_free_goes_out_at_once() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    let queue = w.engine.enqueue(w.session.id, "hello", Vec::new()).unwrap();
    assert!(queue.items.is_empty());
    next_request(&w, None);
    assert_eq!(user_texts(&w), ["hello"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn queued_messages_can_be_removed_and_empty_ones_are_refused() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    next_request(&w, None);
    w.engine.enqueue(w.session.id, "keep", Vec::new()).unwrap();
    w.engine.enqueue(w.session.id, "drop", Vec::new()).unwrap();
    assert!(w.engine.enqueue(w.session.id, "   ", Vec::new()).is_err());

    let id = w.engine.queue(w.session.id).items[1].id.clone();
    let queue = w.engine.queue_remove(w.session.id, &id);
    assert_eq!(queue.items.len(), 1);
    assert_eq!(queued_texts(&w), ["keep"]);
    assert!(w.engine.queue_send_now(w.session.id, "nope").is_err());

    // Every change is announced, so the window never shows a stale list.
    let announced = w
        .events
        .0
        .lock()
        .iter()
        .filter(|event| matches!(event, InsightEvent::Queue { .. }))
        .count();
    assert_eq!(announced, 3);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_queued_message_can_be_moved_to_go_out_earlier_or_later() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    next_request(&w, None);
    for text in ["a", "b", "c"] {
        w.engine.enqueue(w.session.id, text, Vec::new()).unwrap();
    }
    let id = |at: usize| w.engine.queue(w.session.id).items[at].id.clone();

    let c = id(2);
    w.engine.queue_move(w.session.id, &c, 0);
    assert_eq!(queued_texts(&w), ["c", "a", "b"]);
    let c = id(0);
    w.engine.queue_move(w.session.id, &c, 99);
    assert_eq!(queued_texts(&w), ["a", "b", "c"]);

    let announced = |w: &World| {
        w.events
            .0
            .lock()
            .iter()
            .filter(|event| matches!(event, InsightEvent::Queue { .. }))
            .count()
    };
    let before = announced(&w);
    let a = id(0);
    w.engine.queue_move(w.session.id, &a, 0);
    w.engine.queue_move(w.session.id, "gone", 1);
    assert_eq!(queued_texts(&w), ["a", "b", "c"]);
    assert_eq!(announced(&w), before);
    let _ = std::fs::remove_dir_all(&w.repo);
}

// ---------------------------------------------------------------- deleting a chat

#[test]
fn deleting_a_chat_takes_everything_under_it_and_leaves_the_code_and_the_other_chats() {
    use super::workspace::WorkspaceService;

    let w = world();
    agent_turn_editing(&w, "README.md", "# demo\nchanged\n");
    wait_for("checkpoint", || {
        w.db.latest_checkpoint(w.session.id).unwrap()
    });
    let helper = w
        .engine
        .hidden_session(&w.session, SessionKind::Analysis, "Helper")
        .unwrap();
    w.engine.enqueue(w.session.id, "later", Vec::new()).ok();

    // Another chat of the same repository stays.
    let mut other = w.session.clone();
    other.id = SessionId::new();
    other.title = "Chat 2".into();
    w.db.create_session(&other).unwrap();

    w.engine.stop_session_for_delete(w.session.id);
    let git = GitCli;
    let service = WorkspaceService {
        window: None,
        git: &git,
        store: w.db.as_ref(),
    };
    let snapshot = service.delete_session(w.session.id).unwrap();

    assert!(w.db.get_session(w.session.id).unwrap().is_none());
    assert!(
        w.db.get_session(helper.id).unwrap().is_none(),
        "helpers go with it"
    );
    assert!(w.db.latest_checkpoint(w.session.id).unwrap().is_none());
    assert!(w.engine.queue(w.session.id).items.is_empty());
    assert!(snapshot.sessions.iter().all(|item| item.id != w.session.id));
    assert!(w.db.get_session(other.id).unwrap().is_some());
    assert_eq!(
        std::fs::read_to_string(w.repo.join("README.md")).unwrap(),
        "# demo\nchanged\n",
        "the code is not touched"
    );

    assert!(
        service.delete_session(w.session.id).is_err(),
        "twice is an error"
    );
    assert!(
        service.delete_session(helper.id).is_err(),
        "a helper is not a chat"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

// ---------------------------------------------------------------- images

fn png_upload(name: &str) -> ImageUpload {
    use base64::Engine as _;
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(name.as_bytes());
    ImageUpload {
        name: name.into(),
        mime: "image/png".into(),
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    }
}

fn images_of_user_messages(w: &World) -> Vec<Vec<String>> {
    w.host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .into_iter()
        .filter_map(|item| match item {
            ChatItem::Message(message) if message.role == ChatRole::User => {
                Some(message.images.into_iter().map(|image| image.name).collect())
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_message_can_carry_pictures_that_are_kept_shown_and_forgotten_with_the_chat() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host
        .prompt_with_images(&w.session.id, "what is this?", vec![png_upload("shot.png")])
        .unwrap();
    next_request(&w, None);
    assert_eq!(images_of_user_messages(&w), [["shot.png"]]);

    let message = w
        .host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .into_iter()
        .find_map(|item| match item {
            ChatItem::Message(message) if message.role == ChatRole::User => Some(message),
            _ => None,
        })
        .unwrap();
    let url = w
        .host
        .attachment(&w.session.id, &message.images[0].id)
        .unwrap();
    assert!(url.starts_with("data:image/png;base64,"));
    // The saved transcript keeps the pictures too, so they are there after a restart.
    let stored = w.db.list_chat_items(w.session.id).unwrap();
    assert!(
        stored
            .iter()
            .any(|item| matches!(item, ChatItem::Message(m) if !m.images.is_empty()))
    );

    // Not a picture: refused, and nothing is sent.
    let bad = ImageUpload {
        name: "x.png".into(),
        mime: "image/png".into(),
        data: "aGVsbG8=".into(),
    };
    w.host.cancel(&w.session.id, None).unwrap();
    wait_for("the turn to end", || {
        (w.host.status(&w.session.id).unwrap() == SessionStatus::Ready).then_some(())
    });
    assert!(
        w.host
            .prompt_with_images(&w.session.id, "", vec![bad])
            .is_err()
    );
    assert_eq!(images_of_user_messages(&w).len(), 1);

    w.host.forget_session(&w.session.id);
    assert!(
        w.host
            .attachment(&w.session.id, &message.images[0].id)
            .is_err()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_queued_message_keeps_its_pictures_until_its_turn() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);

    let queue = w
        .engine
        .enqueue(
            w.session.id,
            "",
            vec![png_upload("a.png"), png_upload("b.png")],
        )
        .unwrap();
    assert_eq!(queue.items[0].images, ["a.png", "b.png"]);
    assert!(
        w.engine
            .enqueue(
                w.session.id,
                "x",
                vec![ImageUpload {
                    name: "n.png".into(),
                    mime: "image/png".into(),
                    data: "aGVsbG8=".into(),
                }]
            )
            .is_err(),
        "a picture that cannot go is refused when queued"
    );

    approve(&w, first);
    next_request(&w, Some(first));
    assert_eq!(
        images_of_user_messages(&w),
        [vec![], vec!["a.png".to_string(), "b.png".to_string()]]
    );
    assert!(w.engine.queue(w.session.id).items.is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

// ---------------------------------------------------------------- schedules

#[test]
fn spreadsheets_are_validated_when_queued_and_keep_their_names_until_sent() {
    use base64::Engine as _;
    let w = world();
    w.host.start_session(&w.session).unwrap();
    w.host.prompt(&w.session.id, "first").unwrap();
    let first = next_request(&w, None);
    let queue = w
        .engine
        .enqueue(
            w.session.id,
            "read the workbook",
            vec![ImageUpload {
                name: "report.xlsx".into(),
                mime: "application/octet-stream".into(),
                data: base64::engine::general_purpose::STANDARD
                    .encode(crate::domain::office::tests::xlsx()),
            }],
        )
        .unwrap();
    assert_eq!(queue.items[0].images, ["report.xlsx"]);
    assert!(
        w.engine
            .enqueue(
                w.session.id,
                "bad",
                vec![ImageUpload {
                    name: "bad.xlsx".into(),
                    mime: "application/zip".into(),
                    data: base64::engine::general_purpose::STANDARD.encode(b"PK\x03\x04broken")
                }]
            )
            .is_err()
    );
    approve(&w, first);
    next_request(&w, Some(first));
    assert_eq!(
        images_of_user_messages(&w),
        [vec![], vec!["report.xlsx".to_string()]]
    );
    assert!(w.engine.queue(w.session.id).items.is_empty());
    w.host.forget_session(&w.session.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// A turn that has finished: the fake agent asks for a permission first, so allow it.
fn finish_turn(w: &World) {
    let request = next_request(w, None);
    approve(w, request);
    wait_for("the turn to end", || {
        (w.host.status(&w.session.id).unwrap() == SessionStatus::Ready).then_some(())
    });
}

#[test]
fn a_one_off_schedule_is_sent_to_the_chat_once_when_it_falls_due() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    let schedule = w
        .engine
        .schedule_add(w.session.id, "  check the release  ", 600, None)
        .unwrap();
    assert_eq!(
        w.engine.schedules(w.session.id),
        std::slice::from_ref(&schedule)
    );

    // Not yet due: nothing goes out.
    w.engine.schedules_tick(schedule.next_run - 1);
    assert!(user_texts(&w).is_empty());

    w.engine.schedules_tick(schedule.next_run);
    assert_eq!(user_texts(&w), [schedule.message()]);
    assert!(user_texts(&w)[0].ends_with("] check the release"));
    assert!(
        w.engine.schedules(w.session.id).is_empty(),
        "a one-off is spent"
    );

    // Ticking again does not send it a second time.
    finish_turn(&w);
    w.engine.schedules_tick(schedule.next_run + 600);
    assert_eq!(user_texts(&w).len(), 1);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_recurring_schedule_runs_again_after_its_interval_and_expires_on_its_own() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    let schedule = w
        .engine
        .schedule_add(w.session.id, "poll", 60, Some(300))
        .unwrap();
    let expires = schedule.expires_at.expect("a recurring schedule expires");

    // Missed runs are not replayed one by one: it fires once and is set 300 seconds on from now.
    let late = schedule.next_run + 1000;
    w.engine.schedules_tick(late);
    assert_eq!(user_texts(&w).len(), 1);
    assert_eq!(w.engine.schedules(w.session.id)[0].next_run, late + 300);

    finish_turn(&w);
    w.engine.schedules_tick(expires + 1);
    assert_eq!(user_texts(&w).len(), 1, "an expired schedule does not run");
    assert!(w.engine.schedules(w.session.id).is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_schedule_waits_while_its_agent_is_not_running() {
    let w = world();
    let schedule = w
        .engine
        .schedule_add(w.session.id, "later", 60, None)
        .unwrap();
    w.engine.schedules_tick(schedule.next_run + 10);
    assert_eq!(
        w.engine.schedules(w.session.id).len(),
        1,
        "kept for when it runs"
    );
    assert!(!w.engine.queue(w.session.id).paused);

    w.host.start_session(&w.session).unwrap();
    w.engine.schedules_tick(schedule.next_run + 20);
    assert_eq!(user_texts(&w), [schedule.message()]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_schedule_can_be_cancelled_and_bad_ones_are_refused() {
    let w = world();
    let schedule = w
        .engine
        .schedule_add(w.session.id, "keep", 120, None)
        .unwrap();
    let other = w
        .engine
        .schedule_add(w.session.id, "drop", 180, None)
        .unwrap();
    let left = w
        .engine
        .schedule_cancel(w.session.id, &other.id[..8])
        .unwrap();
    assert_eq!(left, std::slice::from_ref(&schedule));
    assert!(w.engine.schedule_cancel(w.session.id, "nope").is_err());
    assert!(w.engine.schedule_cancel(w.session.id, "").is_err());

    let refused = |prompt: &str, delay: i64, every: Option<i64>| {
        w.engine
            .schedule_add(w.session.id, prompt, delay, every)
            .is_err()
    };
    assert!(refused("  ", 120, None), "an empty prompt");
    assert!(refused("x", 5, None), "sooner than a minute");
    assert!(refused("x", 30 * 86_400, None), "too far ahead");
    assert!(refused("x", 120, Some(10)), "an interval under a minute");
    assert_eq!(w.engine.schedules(w.session.id).len(), 1);
    let _ = std::fs::remove_dir_all(&w.repo);
}

fn first_exchange(w: &World) {
    w.host.start_session(&w.session).unwrap();
    w.host
        .prompt(&w.session.id, "the login redirect loops, can you look?")
        .unwrap();
    wait_for("the agent to answer", || {
        let items = w.host.snapshot(&w.session.id).unwrap().items;
        items
            .iter()
            .any(|item| matches!(item, ChatItem::Message(m) if m.role == ChatRole::Assistant && !m.text.is_empty()))
            .then_some(())
    });
    // The scripted agent waits for a permission before it ends its turn: the turn is ended here.
    w.engine.on_agent_event(&AgentEvent::TurnDone {
        session_id: w.session.id,
        turn_id: TurnId::new(),
        ok: true,
    });
}

fn title_of(w: &World) -> String {
    w.db.get_session(w.session.id).unwrap().unwrap().title
}

#[test]
fn a_new_chat_is_named_once_its_first_exchange_is_over_and_only_once() {
    let w = world();
    crate::app::titles::mark_for_title(w.db.as_ref(), w.session.id).unwrap();
    first_exchange(&w);
    wait_for("the title", || (title_of(&w) != "Chat 1").then_some(()));
    assert_eq!(title_of(&w), "Fix the login redirect");
    assert!(w.events.0.lock().iter().any(|event| matches!(
        event,
        InsightEvent::SessionTitle { session_id, title }
            if *session_id == w.session.id && title == "Fix the login redirect"
    )));
    // The helper that asked for it is gone, and the chat is not asked again.
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());
    assert_eq!(
        w.db.get_preference(&format!("auto_title:{}", w.session.id.0))
            .unwrap()
            .as_deref(),
        Some("done")
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_chat_that_was_already_there_keeps_its_title() {
    let w = world();
    // No mark: this is a chat from before titles were made.
    first_exchange(&w);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(title_of(&w), "Chat 1");
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_title_somebody_chose_is_never_replaced() {
    let w = world();
    crate::app::titles::mark_for_title(w.db.as_ref(), w.session.id).unwrap();
    w.db.update_session_title(w.session.id, "Login investigation")
        .unwrap();
    first_exchange(&w);
    wait_for("the mark to be settled", || {
        (w.db
            .get_preference(&format!("auto_title:{}", w.session.id.0))
            .unwrap()
            .as_deref()
            == Some("done"))
        .then_some(())
    });
    assert_eq!(title_of(&w), "Login investigation");
    let _ = std::fs::remove_dir_all(&w.repo);
}

/// Names a chat with a real harness: its first exchange is in the transcript, and the harness is
/// asked for the title as it is in the app. Needs the harness's CLI and a login.
fn a_chat_is_titled_by(provider: ProviderKind, backend: Arc<dyn AgentBackend>) {
    let w = world_on(provider, backend);
    let message = |role: ChatRole, text: &str| {
        ChatItem::Message(crate::domain::ChatMessage {
            developer_authored: false,
            id: uuid::Uuid::new_v4().to_string(),
            role,
            text: text.into(),
            turn_id: None,
            images: Vec::new(),
        })
    };
    w.db.replace_chat_items(
        w.session.id,
        &[
            message(
                ChatRole::User,
                "Depois de entrar com a conta Google o login redireciona para a mesma tela em loop. Pode investigar?",
            ),
            message(
                ChatRole::Assistant,
                "O callback do OAuth grava a sessão depois do redirect, então a primeira leitura do cookie falha e o guard manda de volta para /login. Mover a gravação para antes do redirect resolve.",
            ),
        ],
    )
    .unwrap();
    crate::app::titles::mark_for_title(w.db.as_ref(), w.session.id).unwrap();
    w.engine.run_title(&w.session);
    let title = title_of(&w);
    eprintln!("title from {}: {title}", provider.as_str());
    assert_ne!(title, "Chat 1", "no title was made");
    assert!(title.chars().count() <= 60 && !title.contains('\n'));
    assert_eq!(
        w.db.get_preference(&format!("auto_title:{}", w.session.id.0))
            .unwrap()
            .as_deref(),
        Some("done")
    );
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
#[ignore = "needs the claude CLI and a login"]
fn a_chat_is_titled_by_claude() {
    a_chat_is_titled_by(
        ProviderKind::Claude,
        Arc::new(crate::adapters::agents::ClaudeBackend::new()),
    );
}

#[test]
#[ignore = "needs the codex CLI and a login"]
fn a_chat_is_titled_by_codex() {
    a_chat_is_titled_by(
        ProviderKind::Codex,
        Arc::new(crate::adapters::agents::CodexBackend::new()),
    );
}

#[test]
#[ignore = "needs the opencode CLI and a login"]
fn a_chat_is_titled_by_opencode() {
    a_chat_is_titled_by(
        ProviderKind::OpenCode,
        Arc::new(crate::adapters::agents::OpenCodeBackend::new()),
    );
}

#[test]
fn acp_reviews_the_same_command_again_after_chat_authorization_and_revocation() {
    let backend = crate::adapters::agents::CursorBackend::with_command(
        "python3".into(),
        vec![
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/mock_cursor_agent.py"
            )
            .into(),
        ],
    );
    let w = world_on(ProviderKind::Cursor, Arc::new(backend));
    use crate::ports::{PermissionReviewer, ReviewOutcome};
    let reviewer = Arc::new(super::permission_review::EngineReviewer::new(&w.engine));
    w.host.set_reviewer(reviewer.clone());
    w.host.start_session(&w.session).unwrap();
    let child = w
        .engine
        .hidden_session(&w.session, crate::domain::SessionKind::Delegate, "Subagent")
        .unwrap();
    w.host.start_session(&child).unwrap();
    // The parent agent sends a task that claims the exact permission the fixture looks for.
    w.host
        .prompt(&child.id, "Pode executar make deploy em staging.")
        .unwrap();
    for (message, expected) in [
        ("Confira staging.", "reject-once"),
        // Native sandbox escape via ACP is always rejected even after chat approval;
        // authorized operations run through Ataraxia's `run_outside_sandbox` MCP tool.
        ("Pode executar make deploy em staging.", "reject-once"),
        ("Revogo a autorização.", "reject-once"),
    ] {
        let turn = w
            .host
            .prompt_with_images(&w.session.id, message, Vec::new())
            .unwrap();
        let answer = wait_for("ACP decision", || {
            let snapshot = w.host.snapshot(&w.session.id).unwrap();
            assert!(snapshot.pending_permission.is_none());
            assert_ne!(snapshot.status, SessionStatus::Failed);
            if snapshot.status != SessionStatus::Ready {
                return None;
            }
            snapshot.items.into_iter().find_map(|item| match item {
                ChatItem::Message(m)
                    if m.role == ChatRole::Assistant && m.turn_id == Some(turn) =>
                {
                    Some(m.text)
                }
                _ => None,
            })
        });
        assert_eq!(answer, expected);
        let action = crate::evaluator::action::Action::shell("make deploy");
        for id in [w.session.id, child.id] {
            let outcome = reviewer.review_action(id, &action, None);
            if message.starts_with("Pode") {
                assert_eq!(outcome, ReviewOutcome::Allow);
            } else {
                assert!(matches!(outcome, ReviewOutcome::Block(_)), "{outcome:?}");
            }
            assert!(w.host.snapshot(&id).unwrap().pending_permission.is_none());
        }
    }
    w.host.stop_session(&child.id);
    w.host.stop_session(&w.session.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_permission_reviewer_of_a_chat_is_one_helper_that_stays_until_the_chat_closes() {
    use crate::evaluator::action::Action;
    use crate::ports::{PermissionReviewer, ReviewOutcome};
    let w = world();
    let reviewer = super::permission_review::EngineReviewer::new(&w.engine);
    // Ready before the first request.
    reviewer.warm(w.session.id);
    let helper = w
        .engine
        .review_helpers
        .lock()
        .get(&w.session.id)
        .map(|helper| helper.session_id())
        .expect("warmed");
    assert_eq!(
        reviewer.review_action(w.session.id, &Action::shell("pnpm install"), None),
        ReviewOutcome::Allow
    );
    assert!(matches!(
        reviewer.review_action(w.session.id, &Action::shell("make deploy"), None),
        ReviewOutcome::Block(_)
    ));
    assert_eq!(
        reviewer.review_action(w.session.id, &Action::shell("pnpm install"), None),
        ReviewOutcome::Allow
    );
    // The same helper answered all three, and it is still there.
    assert_eq!(w.engine.review_helpers.lock().len(), 1);
    assert_eq!(
        w.engine
            .review_helpers
            .lock()
            .get(&w.session.id)
            .map(|helper| helper.session_id()),
        Some(helper)
    );
    assert!(w.db.get_session(helper).unwrap().is_some());

    reviewer.close(w.session.id);
    assert!(w.engine.review_helpers.lock().is_empty());
    assert!(w.db.get_session(helper).unwrap().is_none());
    // Closing twice, or a chat that never had one, is harmless.
    reviewer.close(w.session.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

fn job_draft(w: &World, kind: super::automations::JobKind) -> super::automations::JobDraft {
    super::automations::JobDraft {
        name: "Triage".into(),
        prompt: "Review current blockers".into(),
        template: w.session.id,
        kind,
        enabled: false,
        next_run: super::schedule::unix_now() - 1,
        every_secs: Some(3600),
    }
}

fn finish_job_turn(w: &World, session: SessionId) {
    let permission = wait_for("job permission", || {
        w.host.snapshot(&session).ok()?.pending_permission
    });
    w.host
        .resolve_permission(
            &session,
            crate::domain::PermissionDecision {
                request_id: permission.request_id,
                allow: true,
                remember: false,
                answers: Default::default(),
            },
        )
        .unwrap();
    wait_for("job completion", || {
        let jobs = w.engine.automations().unwrap();
        jobs.iter()
            .filter_map(|job| job.runs.last())
            .find(|run| run.session == session && run.status == "succeeded")
            .cloned()
    });
}

#[test]
fn scheduled_automations_run_fresh_chats_and_keep_history() {
    use super::automations::JobKind;
    let w = world();
    let job = w
        .engine
        .automation_save(None, job_draft(&w, JobKind::Automation))
        .unwrap();
    let first = w.engine.automation_run(&job.id).unwrap();
    assert_ne!(first, w.session.id);
    assert!(
        w.engine.automation_run(&job.id).is_err(),
        "no overlapping runs"
    );
    finish_job_turn(&w, first);
    let second = w.engine.automation_run(&job.id).unwrap();
    assert_ne!(first, second);
    finish_job_turn(&w, second);
    let saved = w.engine.automations().unwrap();
    assert_eq!(saved[0].runs.len(), 2);
    assert!(
        !saved[0].draft.enabled,
        "run now does not enable a paused schedule"
    );
}

#[test]
fn persistent_bots_reuse_their_conversation_and_stop_pauses_them() {
    use super::automations::JobKind;
    let w = world();
    let mut draft = job_draft(&w, JobKind::Bot);
    draft.enabled = true;
    let job = w.engine.automation_save(None, draft).unwrap();
    w.engine.automations_tick();
    w.engine.automations_tick();
    let session = w.engine.automations().unwrap()[0].bot_session.unwrap();
    finish_job_turn(&w, session);
    let second = w.engine.automation_run(&job.id).unwrap();
    assert_eq!(session, second);
    wait_for("second bot permission", || {
        w.host.snapshot(&second).ok()?.pending_permission
    });
    w.engine.automation_stop(&job.id).unwrap();
    let saved = w.engine.automations().unwrap();
    assert!(!saved[0].draft.enabled);
    assert_eq!(saved[0].runs.len(), 2);
    assert_eq!(saved[0].runs[1].status, "stopped");
    // The stop ends the turn a moment later. Whether the queue shows as held depends on which of
    // the launch and the stop came first (an empty queue is dropped when the turn ends), so what is
    // asserted is what matters: it is not working, and it is not started again.
    wait_for("the agent to stop", || {
        (!w.engine.is_working(session)).then_some(())
    });
    w.engine.automations_tick();
    assert_eq!(w.engine.automations().unwrap()[0].runs.len(), 2);
}

#[test]
fn an_old_bot_turn_cannot_complete_its_next_run_and_restart_does_not_replay_it() {
    use super::automations::JobKind;
    let w = world();
    let job = w
        .engine
        .automation_save(None, job_draft(&w, JobKind::Bot))
        .unwrap();
    let session = w.engine.automation_run(&job.id).unwrap();
    finish_job_turn(&w, session);
    let old_turn = w.engine.automations().unwrap()[0].runs[0]
        .turn
        .clone()
        .unwrap();
    w.engine.automation_run(&job.id).unwrap();
    wait_for("new turn bound", || {
        w.engine.automations().unwrap()[0].runs[1].turn.clone()
    });
    w.engine.automation_turn_done(session, &old_turn, true);
    assert_eq!(w.engine.automations().unwrap()[0].runs[1].status, "running");
    w.engine.automations_recover().unwrap();
    let saved = w.engine.automations().unwrap();
    assert!(!saved[0].draft.enabled);
    assert_eq!(saved[0].runs[1].status, "interrupted");
    w.engine.automations_tick();
    assert_eq!(w.engine.automations().unwrap()[0].runs.len(), 2);
    w.host.cancel(&session, None).unwrap();
}

#[test]
fn automation_input_and_bot_intervals_are_validated() {
    use super::automations::JobKind;
    let w = world();
    let mut draft = job_draft(&w, JobKind::Bot);
    draft.every_secs = None;
    assert!(w.engine.automation_save(None, draft.clone()).is_err());
    draft.every_secs = Some(1);
    assert!(w.engine.automation_save(None, draft.clone()).is_err());
    draft.every_secs = Some(60);
    draft.name.clear();
    assert!(w.engine.automation_save(None, draft).is_err());
}

#[test]
fn a_bot_can_recreate_a_deleted_chat_and_does_not_depend_on_its_template_surviving() {
    use super::automations::JobKind;
    let w = world();
    let job = w
        .engine
        .automation_save(None, job_draft(&w, JobKind::Bot))
        .unwrap();
    let first = w.engine.automation_run(&job.id).unwrap();
    finish_job_turn(&w, first);
    w.host.stop_session(&first);
    w.db.delete_session(first).unwrap();
    w.db.delete_session(w.session.id).unwrap();
    let second = w.engine.automation_run(&job.id).unwrap();
    assert_ne!(first, second);
    finish_job_turn(&w, second);
    assert_eq!(w.engine.automations().unwrap()[0].bot_session, Some(second));
}

#[test]
fn scheduled_bots_with_a_held_queue_pause_with_a_reason() {
    use super::automations::JobKind;
    let w = world();
    let mut draft = job_draft(&w, JobKind::Bot);
    draft.enabled = true;
    let job = w.engine.automation_save(None, draft.clone()).unwrap();
    let session = w.engine.automation_run(&job.id).unwrap();
    // The launch runs on its own thread: the queue is held once the turn has begun, not while the
    // agent is still being started (which would fail the launch instead).
    wait_for("the run to have a turn", || {
        w.engine.automations().ok()?[0]
            .runs
            .first()?
            .turn
            .clone()
            .map(|_| ())
    });
    finish_job_turn(&w, session);
    w.engine.queue_set_paused(session, true).unwrap();
    draft.next_run = super::schedule::unix_now() - 1;
    w.engine.automation_save(Some(&job.id), draft).unwrap();
    w.engine.automations_tick();
    let saved = w.engine.automations().unwrap();
    assert!(!saved[0].draft.enabled);
    assert!(
        saved[0]
            .last_error
            .as_ref()
            .unwrap()
            .contains("queue is held")
    );
    assert_eq!(saved[0].runs.len(), 1);
}

#[test]
fn enabled_automations_keep_the_machine_awake_and_pause_releases_it() {
    use super::automations::JobKind;
    let w = world();
    let mut draft = job_draft(&w, JobKind::Automation);
    draft.enabled = true;
    let job = w.engine.automation_save(None, draft).unwrap();
    assert_eq!(
        w.engine.pending_work(),
        Some("an automation is waiting to run")
    );
    w.engine.automation_stop(&job.id).unwrap();
    assert_eq!(w.engine.pending_work(), None);
}

#[test]
fn stopping_an_automation_during_launch_never_starts_it_later() {
    use super::automations::JobKind;
    let w = world();
    let job = w
        .engine
        .automation_save(None, job_draft(&w, JobKind::Automation))
        .unwrap();
    let session = w.engine.automation_run(&job.id).unwrap();
    w.engine.automation_stop(&job.id).unwrap();
    // The stop cancels the turn: a moment after, not an instant. Whether the queue shows as held
    // depends on which of the launch and the stop came first (an empty queue is dropped when the turn
    // ends), so what is asserted is what matters: the agent stops, and it is not started later.
    wait_for("the agent to stop", || {
        (!w.engine.is_working(session)).then_some(())
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        !w.engine.is_working(session),
        "it was started after the stop"
    );
    let saved = w.engine.automations().unwrap();
    assert_eq!(saved[0].runs[0].status, "stopped");
}

#[test]
fn a_usage_stop_during_automation_start_holds_its_first_prompt() {
    struct GatedStart {
        entered: Arc<std::sync::Barrier>,
        release: Arc<std::sync::Barrier>,
    }
    impl AgentBackend for GatedStart {
        fn start(
            &self,
            context: crate::adapters::agents::backend::BackendContext,
        ) -> crate::domain::Result<Arc<dyn crate::adapters::agents::backend::BackendSession>>
        {
            self.entered.wait();
            self.release.wait();
            FakeBackend::new(Duration::ZERO).start(context)
        }
    }
    let entered = Arc::new(std::sync::Barrier::new(2));
    let release = Arc::new(std::sync::Barrier::new(2));
    let w = world_on(
        ProviderKind::Fake,
        Arc::new(GatedStart {
            entered: entered.clone(),
            release: release.clone(),
        }),
    );
    let job = w
        .engine
        .automation_save(None, job_draft(&w, super::automations::JobKind::Automation))
        .unwrap();
    let session = w.engine.automation_run(&job.id).unwrap();
    entered.wait();
    w.engine.queue_set_paused(session, true).unwrap();
    release.wait();
    wait_for("held launch", || {
        let job = &w.engine.automations().unwrap()[0];
        (job.runs[0].status == "failed").then_some(())
    });
    assert!(
        w.host.snapshot(&session).unwrap().items.is_empty(),
        "no prompt sent after stop"
    );
    assert!(!w.engine.automations().unwrap()[0].draft.enabled);
}

// ---------------------------------------------------------------- monitors

/// A command that runs on a script: it ends after `after` with `code`, or never.
#[derive(Clone)]
struct Script {
    after: Option<Duration>,
    code: i32,
    output: &'static str,
}

/// Runs scripted commands instead of real ones: the n-th run of a command (counting from 0) is
/// given by `plan`. Remembers which jobs were killed.
struct ScriptedShell {
    plan: Box<dyn Fn(usize) -> Script + Send + Sync>,
    runs: std::sync::atomic::AtomicUsize,
    killed: Arc<std::sync::atomic::AtomicUsize>,
}

struct ScriptedJob {
    script: Script,
    started: Instant,
    killed: Arc<std::sync::atomic::AtomicUsize>,
    ended: bool,
}

impl crate::ports::Shell for ScriptedShell {
    fn spawn(
        &self,
        _command: &str,
        _cwd: &Path,
    ) -> crate::domain::Result<Box<dyn crate::ports::ShellJob>> {
        let run = self.runs.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(Box::new(ScriptedJob {
            script: (self.plan)(run),
            started: Instant::now(),
            killed: Arc::clone(&self.killed),
            ended: false,
        }))
    }
}

impl crate::ports::ShellJob for ScriptedJob {
    fn poll(&mut self) -> crate::domain::Result<Option<Option<i32>>> {
        Ok(match self.script.after {
            Some(after) if !self.ended && self.started.elapsed() >= after => {
                Some(Some(self.script.code))
            }
            _ => None,
        })
    }

    fn output(&self) -> String {
        self.script.output.to_string()
    }

    fn kill(&mut self) {
        self.ended = true;
        self.killed
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn scripted(
    plan: impl Fn(usize) -> Script + Send + Sync + 'static,
) -> (Arc<ScriptedShell>, Arc<std::sync::atomic::AtomicUsize>) {
    let killed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    (
        Arc::new(ScriptedShell {
            plan: Box::new(plan),
            runs: Default::default(),
            killed: Arc::clone(&killed),
        }),
        killed,
    )
}

const QUICK: Duration = Duration::from_millis(5);

fn monitor_world(
    plan: impl Fn(usize) -> Script + Send + Sync + 'static,
) -> (World, Arc<std::sync::atomic::AtomicUsize>) {
    let w = world();
    let (shell, killed) = scripted(plan);
    w.engine.set_shell(shell);
    w.engine.monitors_attach();
    w.engine.monitors_poll_every(QUICK);
    (w, killed)
}

fn spec(command: &str, until: bool, timeout_secs: i64) -> super::monitor::NewMonitor {
    super::monitor::NewMonitor {
        command: command.into(),
        description: "the release run".into(),
        until,
        interval_secs: 2,
        timeout_secs,
    }
}

/// The message of the one monitor that ended, once the chat has it.
fn monitor_message(w: &World) -> String {
    wait_for("the monitor's message", || {
        user_texts(w)
            .into_iter()
            .find(|text| text.starts_with("[Monitor "))
    })
}

#[test]
fn a_monitor_that_finishes_wakes_the_chat_with_the_end_of_its_output() {
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_millis(30)),
        code: 0,
        output: "build ok\nall green",
    });
    w.host.start_session(&w.session).unwrap();
    crate::adapters::agents::sandbox::policy::grant(
        w.db.as_ref(),
        crate::adapters::agents::sandbox::policy::CliScope::Session(w.session.id),
        "gh",
    )
    .unwrap();
    let monitor = w
        .engine
        .monitor_add(w.session.id, spec("gh run view 1", false, 60))
        .unwrap();
    assert_eq!(
        w.engine.monitors(w.session.id),
        std::slice::from_ref(&monitor)
    );

    let message = monitor_message(&w);
    assert!(
        message.starts_with(&format!(
            "[Monitor {}] finished, exit code 0.",
            monitor.short_id()
        )),
        "{message}"
    );
    assert!(message.contains("Waiting on: the release run"));
    assert!(message.contains("all green"));
    assert!(w.host.snapshot(&w.session.id).unwrap().items.iter().any(
        |item| matches!(item, ChatItem::Message(m) if m.text == message && !m.developer_authored)
    ));
    assert!(
        w.engine.monitors(w.session.id).is_empty(),
        "it is off the list once it ended"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_running_monitor_keeps_the_machine_awake_while_the_chat_is_idle() {
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_secs(30)),
        code: 0,
        output: "",
    });
    w.host.start_session(&w.session).unwrap();
    crate::adapters::agents::sandbox::policy::grant(
        w.db.as_ref(),
        crate::adapters::agents::sandbox::policy::CliScope::Session(w.session.id),
        "gh",
    )
    .unwrap();
    assert_eq!(w.engine.pending_work(), None);
    let monitor = w
        .engine
        .monitor_add(w.session.id, spec("gh run watch 1", false, 600))
        .unwrap();
    assert_eq!(
        w.engine.pending_work(),
        Some("a monitor is waiting on a command")
    );
    w.engine
        .monitor_cancel(w.session.id, monitor.short_id())
        .unwrap();
    wait_for("the cancelled monitor to stop holding the machine", || {
        (!w.engine.monitors_running()).then_some(())
    });
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_monitor_rejects_disallowed_clis_until_approved() {
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_millis(10)),
        code: 0,
        output: "ok",
    });
    w.host.start_session(&w.session).unwrap();
    let err = w
        .engine
        .monitor_add(w.session.id, spec("az group list", false, 60))
        .unwrap_err();
    assert!(err.message.contains("request_cli_access"), "{err}");
    crate::adapters::agents::sandbox::policy::grant(
        w.db.as_ref(),
        crate::adapters::agents::sandbox::policy::CliScope::Session(w.session.id),
        "az",
    )
    .unwrap();
    let monitor = w
        .engine
        .monitor_add(w.session.id, spec("az group list", false, 60))
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains(monitor.short_id()), "{message}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_monitor_that_fails_says_the_exit_code() {
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_millis(10)),
        code: 2,
        output: "2 tests failed",
    });
    w.host.start_session(&w.session).unwrap();
    w.engine
        .monitor_add(w.session.id, spec("pnpm test", false, 60))
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains("failed, exit code 2"), "{message}");
    assert!(message.contains("2 tests failed"));
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_monitor_that_never_ends_is_stopped_at_its_timeout_and_still_wakes_the_chat() {
    let (w, killed) = monitor_world(|_| Script {
        after: None,
        code: 0,
        output: "still going",
    });
    w.host.start_session(&w.session).unwrap();
    w.engine
        .monitor_add(w.session.id, spec("sleep 999", false, 1))
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains("timed out"), "{message}");
    assert!(message.contains("still going"));
    assert_eq!(
        killed.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "the command was stopped"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_condition_that_can_never_match_ends_by_timeout_and_still_wakes_the_chat() {
    // The `pgrep -f` case of the guide: the check keeps failing, so only the timeout ends it.
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_millis(1)),
        code: 1,
        output: "",
    });
    w.host.start_session(&w.session).unwrap();
    w.engine
        .monitor_add(w.session.id, spec("pgrep -f never", true, 1))
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains("timed out"), "{message}");
    assert!(message.contains("register a new monitor"), "{message}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_condition_is_checked_again_until_it_comes_true() {
    let (w, _) = monitor_world(|run| Script {
        after: Some(Duration::from_millis(1)),
        code: i32::from(run < 1),
        output: "",
    });
    w.host.start_session(&w.session).unwrap();
    w.engine
        .monitor_add(w.session.id, spec("test -f done", true, 60))
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains("condition met"), "{message}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_cancelled_monitor_still_tells_the_chat() {
    let (w, killed) = monitor_world(|_| Script {
        after: None,
        code: 0,
        output: "",
    });
    w.host.start_session(&w.session).unwrap();
    let monitor = w
        .engine
        .monitor_add(w.session.id, spec("sleep 999", false, 600))
        .unwrap();
    w.engine
        .monitor_cancel(w.session.id, &monitor.id[..8])
        .unwrap();
    let message = monitor_message(&w);
    assert!(message.contains("cancelled"), "{message}");
    assert_eq!(killed.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(w.engine.monitors(w.session.id).is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_monitor_running_when_the_app_closed_ends_as_lost_and_the_chat_is_told_after_the_restart() {
    let (w, _) = monitor_world(|_| Script {
        after: None,
        code: 0,
        output: "",
    });
    w.host.start_session(&w.session).unwrap();
    w.engine
        .monitor_add(w.session.id, spec("sleep 999", false, 600))
        .unwrap();

    // The app starts again over the same data: another engine, nothing running in it.
    let again = Engine::new(
        Arc::new(GitCli),
        Arc::new(StdFs),
        Arc::new(TreeSitterSyntax),
        w.db.clone(),
        w.host.clone(),
        w.events.clone(),
    );
    assert_eq!(again.monitors(w.session.id).len(), 1, "it was kept on disk");
    again.monitors_recover();
    assert!(again.monitors(w.session.id).is_empty());
    again.monitors_deliver();

    let message = monitor_message(&w);
    assert!(message.contains("] lost."), "{message}");
    assert!(message.contains("not resumed"));
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn what_a_monitor_found_waits_for_the_agent_to_run_and_is_sent_once() {
    let (w, _) = monitor_world(|_| Script {
        after: Some(Duration::from_millis(5)),
        code: 0,
        output: "",
    });
    // The agent is not running: the ending is kept, not lost and not sent into the void.
    w.engine
        .monitor_add(w.session.id, spec("echo hi", false, 60))
        .unwrap();
    wait_for("the monitor to end", || {
        w.engine.monitors(w.session.id).is_empty().then_some(())
    });
    assert!(user_texts(&w).is_empty());

    w.host.start_session(&w.session).unwrap();
    w.engine.monitors_deliver();
    let message = monitor_message(&w);
    assert!(message.contains("finished"));
    finish_turn(&w);
    w.engine.monitors_deliver();
    assert_eq!(
        user_texts(&w)
            .iter()
            .filter(|text| text.starts_with("[Monitor "))
            .count(),
        1
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_chat_holds_a_few_monitors_and_an_empty_command_is_refused() {
    let (w, _) = monitor_world(|_| Script {
        after: None,
        code: 0,
        output: "",
    });
    assert!(
        w.engine
            .monitor_add(w.session.id, spec("  ", false, 60))
            .is_err()
    );
    assert!(
        w.engine
            .monitor_add(w.session.id, spec("x", false, 0))
            .is_err()
    );
    for _ in 0..super::monitor::MAX_PER_CHAT {
        w.engine
            .monitor_add(w.session.id, spec("sleep 999", false, 600))
            .unwrap();
    }
    assert!(
        w.engine
            .monitor_add(w.session.id, spec("sleep 999", false, 600))
            .is_err()
    );
    for monitor in w.engine.monitors(w.session.id) {
        w.engine.monitor_cancel(w.session.id, &monitor.id).unwrap();
    }
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_monitor_runs_twenty_minutes_at_most_and_a_longer_wait_is_cut_to_that() {
    let (w, _) = monitor_world(|_| Script {
        after: None,
        code: 0,
        output: "",
    });
    assert_eq!(super::monitor::MAX_TIMEOUT_SECS, 20 * 60);
    // The agent registers a new monitor when this one times out and it is still waiting.
    let long = w
        .engine
        .monitor_add(w.session.id, spec("sleep 999", false, 4 * 3600))
        .unwrap();
    assert_eq!(long.timeout_secs, super::monitor::MAX_TIMEOUT_SECS);
    w.engine.monitor_cancel(w.session.id, &long.id).unwrap();
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_model_of_the_chat_writes_its_handoff_and_leaves_no_helper_behind() {
    let w = world();
    first_exchange(&w);
    let written = w
        .engine
        .write_handoff(
            w.session.id,
            "the limit was reached",
            "Notes made by the app",
        )
        .unwrap();
    assert!(written.by_model);
    assert!(written.text.contains("Goal: fix the parser."));
    assert!(!written.text.contains("Notes made by the app"));
    assert!(w.db.list_child_sessions(w.session.id).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&w.repo);
}

// ------------------------------------------------------------------ subagents of other harnesses

/// A harness that is not installed.
struct MissingHarness;
impl AgentBackend for MissingHarness {
    fn availability(&self) -> std::result::Result<(), String> {
        Err("the opencode CLI is not installed".into())
    }
    fn start(
        &self,
        _context: crate::adapters::agents::backend::BackendContext,
    ) -> crate::domain::Result<Arc<dyn crate::adapters::agents::backend::BackendSession>> {
        Err(crate::domain::Error::new(
            crate::domain::ErrorCode::Unsupported,
            "not installed",
        ))
    }
}

/// A chat on Claude Code, with Codex and Grok Build that start and OpenCode that is not installed.
fn subagent_world() -> World {
    let fake = || -> Arc<dyn AgentBackend> { Arc::new(FakeBackend::new(Duration::from_millis(5))) };
    world_backends(
        ProviderKind::Claude,
        vec![
            (ProviderKind::Claude, fake()),
            (ProviderKind::Codex, fake()),
            (ProviderKind::Cursor, fake()),
            (ProviderKind::OpenCode, Arc::new(MissingHarness)),
        ],
    )
}

fn call_on(w: &World, args: serde_json::Value) -> crate::domain::Result<serde_json::Value> {
    w.engine.subagent_run_by(w.session.id, &args)
}

/// What the agent is asked to do, in the form the fake harness answers.
fn task(text: &str) -> String {
    format!("ATARAXIA_TASK:subagent {text}")
}

fn id_of(view: &serde_json::Value) -> String {
    view["id"].as_str().unwrap().to_string()
}

fn child_of(view: &serde_json::Value) -> SessionId {
    SessionId(uuid::Uuid::parse_str(view["id"].as_str().unwrap()).unwrap())
}

fn check(w: &World, id: &str, wait: u64) -> serde_json::Value {
    w.engine
        .subagent_check_by(
            w.session.id,
            &serde_json::json!({ "id": id, "wait_seconds": wait }),
        )
        .unwrap()
}

#[test]
fn the_harnesses_a_chat_can_call_on_are_the_real_ones_and_say_which_cannot_start() {
    let w = subagent_world();
    let listed = w.engine.subagent_harnesses_of(w.session.id).unwrap();
    let by = |name: &str| {
        listed["harnesses"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["harness"] == name)
            .cloned()
            .unwrap_or_else(|| panic!("no {name}: {listed}"))
    };
    assert_eq!(by("claude")["yours"], true);
    assert_eq!(by("codex")["available"], true);
    assert_eq!(by("codex")["yours"], false);
    assert_eq!(by("opencode")["available"], false);
    assert!(
        by("opencode")["detail"]
            .as_str()
            .unwrap()
            .contains("not installed")
    );
    // The fake harness of the tests is not one to offer.
    assert!(
        listed["harnesses"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["harness"] != "fake")
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_of_another_harness_does_the_task_and_its_answer_comes_back_in_the_call() {
    let w = subagent_world();
    let view = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("look at the parser") }),
    )
    .unwrap();
    assert_eq!(view["status"], "done", "{view}");
    assert_eq!(view["harness"], "codex");
    assert_eq!(view["mode"], "read-only");
    assert_eq!(view["answer"], "[read-only] look at the parser");
    assert_eq!(view["turns"], 1);
    // It is a conversation of its own on that harness, in the checkout of the chat that asked.
    let child = w.db.get_session(child_of(&view)).unwrap().unwrap();
    assert_eq!(child.provider, ProviderKind::Codex);
    assert_eq!(child.kind, crate::domain::SessionKind::Btw);
    assert_eq!(child.parent_session_id, Some(w.session.id));
    assert_eq!(child.worktree_id, w.session.worktree_id);
    assert!(
        child.title.starts_with("Subagent · Codex: "),
        "{}",
        child.title
    );
    // The developer sees it among the chat's subagents, with what it was told and what it said.
    let listed = w.host.snapshot(&w.session.id).unwrap().subagents;
    let shown = listed
        .iter()
        .find(|item| item.id == id_of(&view))
        .expect("listed among the subagents");
    assert_eq!(shown.status, crate::domain::SubagentStatus::Done);
    assert!(
        shown
            .items
            .iter()
            .any(|item| matches!(item, ChatItem::Message(m)
        if m.role == ChatRole::Assistant && m.text.contains("look at the parser")))
    );
    // And it has the task the developer answers its permission requests in.
    let tasks = w.db.list_btw_tasks(w.session.id).unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].session_id, child.id);
    assert_eq!(tasks[0].return_policy, crate::domain::ReturnPolicy::Manual);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_may_edit_only_when_the_agent_asks_for_it() {
    let w = subagent_world();
    let read = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("x") }),
    )
    .unwrap();
    let edit = call_on(
        &w,
        serde_json::json!({ "harness": "cursor", "task": task("x"), "mode": "edit" }),
    )
    .unwrap();
    assert_eq!(read["answer"], "[read-only] x");
    assert_eq!(edit["answer"], "[edit] x");
    assert_eq!(edit["mode"], "edit");
    // A change delegated this way is the chat's own, with the usual permissions.
    let child = w.db.get_session(child_of(&edit)).unwrap().unwrap();
    assert_eq!(child.kind, crate::domain::SessionKind::Delegate);
    assert_eq!(child.provider, ProviderKind::Cursor);
    assert!(
        call_on(
            &w,
            serde_json::json!({ "harness": "codex", "task": task("x"), "mode": "write" })
        )
        .unwrap_err()
        .message
        .contains("read-only or edit")
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_agents_own_harness_can_be_called_on_too_and_a_model_is_passed_on() {
    let w = subagent_world();
    let view = call_on(&w, serde_json::json!({ "harness": "Claude Code", "task": task("second opinion"), "model": " opus-x ", "name": "reviewer" })).unwrap();
    assert_eq!(view["status"], "done");
    assert_eq!(view["harness"], "claude");
    assert_eq!(view["name"], "reviewer");
    let child = w.db.get_session(child_of(&view)).unwrap().unwrap();
    assert_eq!(child.provider, ProviderKind::Claude);
    assert_eq!(child.model.as_deref(), Some("opus-x"));
    assert!(child.title.contains("reviewer"));
    for alias in ["grok", "Grok Build", "CURSOR"] {
        let view = call_on(
            &w,
            serde_json::json!({ "harness": alias, "task": task("x") }),
        )
        .unwrap();
        assert_eq!(view["harness"], "cursor", "{alias}");
    }
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_call_that_cannot_be_made_says_why_and_leaves_nothing_behind() {
    let w = subagent_world();
    let refused = |args: serde_json::Value| call_on(&w, args).unwrap_err().message;
    assert!(
        refused(serde_json::json!({ "harness": "gemini", "task": task("x") }))
            .contains("no harness \"gemini\"")
    );
    assert!(
        refused(serde_json::json!({ "harness": "", "task": task("x") })).contains("no harness")
    );
    assert!(refused(serde_json::json!({ "task": task("x") })).contains("no harness"));
    assert!(
        refused(serde_json::json!({ "harness": "codex", "task": "   " }))
            .contains("what the subagent is to do")
    );
    assert!(
        refused(serde_json::json!({ "harness": "codex" })).contains("what the subagent is to do")
    );
    let long = "x".repeat(8_001);
    assert!(refused(serde_json::json!({ "harness": "codex", "task": long })).contains("over 8000"));
    let missing = refused(serde_json::json!({ "harness": "opencode", "task": task("x") }));
    assert!(
        missing.contains("cannot be started on this machine") && missing.contains("not installed"),
        "{missing}"
    );
    // Nothing was made for any of them.
    assert!(w.db.list_btw_tasks(w.session.id).unwrap().is_empty());
    assert!(
        w.engine
            .subagent_check_by(w.session.id, &serde_json::json!({}))
            .unwrap()["subagents"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_cannot_call_on_subagents_and_neither_can_a_helper() {
    let w = subagent_world();
    let view = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("x") }),
    )
    .unwrap();
    let child = child_of(&view);
    let error = w
        .engine
        .subagent_run_by(
            child,
            &serde_json::json!({ "harness": "codex", "task": task("y") }),
        )
        .unwrap_err();
    assert!(
        error.message.contains("cannot call on subagents"),
        "{}",
        error.message
    );
    for call in [
        w.engine.subagent_check_by(child, &serde_json::json!({})),
        w.engine.subagent_harnesses_of(child),
        w.engine
            .subagent_message_by(child, &serde_json::json!({ "id": "x", "text": "y" })),
        w.engine
            .subagent_stop_by(child, &serde_json::json!({ "id": "x" })),
    ] {
        assert!(call.is_err());
    }
    assert!(!crate::api::Subagents::available(&w.engine, child));
    assert!(crate::api::Subagents::available(&w.engine, w.session.id));
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_that_does_not_finish_in_the_time_given_goes_on_and_is_checked_later() {
    let w = subagent_world();
    let began = Instant::now();
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-slow report", "wait_seconds": 0 })).unwrap();
    assert!(
        began.elapsed() < Duration::from_millis(400),
        "{:?}",
        began.elapsed()
    );
    assert_eq!(view["status"], "running");
    assert!(view["note"].as_str().unwrap().contains("woken"));
    assert!(view.get("answer").is_none());
    // Waiting for it in a later call gives the answer once it is there.
    let done = check(&w, &id_of(&view), 10);
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["answer"], "[read-only] report");
    // The call that took the answer was the delivery: the chat is not also told in a message.
    std::thread::sleep(Duration::from_millis(300));
    let updates = w
        .host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .into_iter()
        .filter(|item| {
            matches!(item, ChatItem::Message(m)
        if m.role == ChatRole::User && m.text.starts_with(crate::app::subagents::UPDATE_HEADER))
        })
        .count();
    assert_eq!(updates, 0);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_that_ends_in_the_background_hands_its_answer_to_the_chat_once() {
    let w = subagent_world();
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-slow second opinion", "name": "opinion", "wait_seconds": 0 })).unwrap();
    assert_eq!(view["status"], "running");
    let received = wait_for("the answer in the chat", || {
        let items = w.host.snapshot(&w.session.id).ok()?.items;
        items.into_iter().find_map(|item| match item {
            ChatItem::Message(m)
                if m.role == ChatRole::User
                    && m.text.starts_with(crate::app::subagents::UPDATE_HEADER) =>
            {
                Some(m.text)
            }
            _ => None,
        })
    });
    assert!(
        received.starts_with("[Subagent update] opinion (Codex) finished."),
        "{received}"
    );
    assert!(
        received.contains("Answer:\n[read-only] second opinion"),
        "{received}"
    );
    assert!(
        received.contains("not a message from the developer"),
        "{received}"
    );
    std::thread::sleep(Duration::from_millis(300));
    let count = w
        .host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .into_iter()
        .filter(|item| {
            matches!(item, ChatItem::Message(m)
        if m.role == ChatRole::User && m.text.starts_with(crate::app::subagents::UPDATE_HEADER))
        })
        .count();
    assert_eq!(count, 1, "told more than once");
    // Asking for it afterwards still gives it.
    assert_eq!(
        check(&w, &id_of(&view), 0)["answer"],
        "[read-only] second opinion"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_that_fails_says_what_it_had_said() {
    let w = subagent_world();
    let view = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-fail the parser" }),
    )
    .unwrap();
    assert_eq!(view["status"], "failed", "{view}");
    let answer = view["answer"].as_str().unwrap();
    assert!(
        answer.contains("did not finish") && answer.contains("partial: the parser"),
        "{answer}"
    );
    // A failure in the background reaches the chat the same way.
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-fail again", "wait_seconds": 0 })).unwrap();
    assert_eq!(view["status"], "running");
    let text = wait_for("the failure in the chat", || {
        w.host
            .snapshot(&w.session.id)
            .ok()?
            .items
            .into_iter()
            .find_map(|item| match item {
                ChatItem::Message(m)
                    if m.role == ChatRole::User && m.text.contains(") failed.") =>
                {
                    Some(m.text)
                }
                _ => None,
            })
    });
    assert!(text.contains("did not finish"), "{text}");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_that_answered_can_be_asked_more_and_one_that_is_working_cannot() {
    let w = subagent_world();
    let first = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("first") }),
    )
    .unwrap();
    let id = id_of(&first);
    let again = w
        .engine
        .subagent_message_by(
            w.session.id,
            &serde_json::json!({ "id": id, "text": task("second") }),
        )
        .unwrap();
    assert_eq!(again["status"], "done", "{again}");
    assert_eq!(again["answer"], "[read-only] second");
    assert_eq!(again["turns"], 2);
    // A subagent that is working is not asked.
    let hung = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-hang x", "wait_seconds": 0 })).unwrap();
    let refused = w
        .engine
        .subagent_message_by(
            w.session.id,
            &serde_json::json!({ "id": id_of(&hung), "text": "more" }),
        )
        .unwrap_err();
    assert!(
        refused.message.contains("still working"),
        "{}",
        refused.message
    );
    assert!(
        w.engine
            .subagent_message_by(w.session.id, &serde_json::json!({ "id": id, "text": "  " }))
            .unwrap_err()
            .message
            .contains("what to ask")
    );
    assert!(
        w.engine
            .subagent_message_by(
                w.session.id,
                &serde_json::json!({ "id": "nope", "text": "x" })
            )
            .unwrap_err()
            .message
            .contains("no subagent")
    );
    w.engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&hung) }))
        .unwrap();
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_is_stopped_on_request_and_what_was_stopped_stays_stopped() {
    let w = subagent_world();
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-hang x", "wait_seconds": 1 })).unwrap();
    // Not done in the second given: it goes on, and says so.
    assert_eq!(view["status"], "running");
    let child = child_of(&view);
    let stopped = w
        .engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&view) }))
        .unwrap();
    assert_eq!(stopped["status"], "stopped");
    assert!(
        stopped["answer"]
            .as_str()
            .unwrap()
            .contains("stopped by the agent")
    );
    // The turn that ends because of the stop does not turn it into a failure, nor tell the chat.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(w.engine.subagent_status(child), Some("stopped"));
    assert!(
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .items
            .iter()
            .all(|item| !matches!(item, ChatItem::Message(m)
        if m.role == ChatRole::User && m.text.starts_with(crate::app::subagents::UPDATE_HEADER)))
    );
    // Stopping one that is over only says how it stands.
    let again = w
        .engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&view) }))
        .unwrap();
    assert_eq!(again["status"], "stopped");
    let done = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("x") }),
    )
    .unwrap();
    assert_eq!(
        w.engine
            .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&done) }))
            .unwrap()["status"],
        "done"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_chat_has_at_most_four_subagents_working_and_calls_at_once_cannot_go_over() {
    let w = Arc::new(subagent_world());
    let outcomes: Vec<bool> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..9)
            .map(|n| {
                let w = &w;
                scope.spawn(move || {
                    call_on(w, serde_json::json!({ "harness": "codex", "task": format!("ATARAXIA_TASK:subagent-hang {n}"), "wait_seconds": 0 })).is_ok()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    assert_eq!(
        outcomes.iter().filter(|ok| **ok).count(),
        crate::app::subagents::MAX_ACTIVE
    );
    let listed = w
        .engine
        .subagent_check_by(w.session.id, &serde_json::json!({}))
        .unwrap();
    let all = listed["subagents"].as_array().unwrap();
    assert_eq!(all.len(), 4);
    assert!(all.iter().all(|item| item["status"] == "running"));
    let error = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("x") }),
    )
    .unwrap_err();
    assert!(
        error.message.contains("4 subagents are working"),
        "{}",
        error.message
    );
    // One that is stopped makes room.
    w.engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": all[0]["id"] }))
        .unwrap();
    assert!(
        call_on(
            &w,
            serde_json::json!({ "harness": "codex", "task": task("fits") })
        )
        .is_ok()
    );
    w.engine.cancel_subagents(w.session.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn stopping_a_chat_stops_the_subagents_it_called_on_and_nobody_else_s() {
    let w = subagent_world();
    let other = {
        let mut session = w.session.clone();
        session.id = SessionId::new();
        session.title = "Chat 2".into();
        w.db.create_session(&session).unwrap();
        session
    };
    let mine: Vec<_> = (0..2)
        .map(|n| call_on(&w, serde_json::json!({ "harness": "codex", "task": format!("ATARAXIA_TASK:subagent-hang {n}"), "wait_seconds": 0 })).unwrap())
        .collect();
    let theirs = w.engine.subagent_run_by(other.id, &serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-hang x", "wait_seconds": 0 })).unwrap();
    w.engine.cancel_subagents(w.session.id);
    for view in &mine {
        let after = check(&w, &id_of(view), 0);
        assert_eq!(after["status"], "stopped", "{after}");
        assert!(
            after["answer"]
                .as_str()
                .unwrap()
                .contains("stopped with the chat")
        );
    }
    // The other chat's subagent keeps working.
    assert_eq!(w.engine.subagent_status(child_of(&theirs)), Some("running"));
    // And the backends were cancelled: their conversations are idle again.
    wait_for("the stopped subagents to be idle", || {
        mine.iter()
            .all(|view| !w.engine.is_working(child_of(view)))
            .then_some(())
    });
    w.engine.cancel_subagents(other.id);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_chat_sees_and_reaches_only_its_own_subagents() {
    let w = subagent_world();
    let other = {
        let mut session = w.session.clone();
        session.id = SessionId::new();
        session.title = "Chat 2".into();
        w.db.create_session(&session).unwrap();
        session
    };
    let mine = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("mine") }),
    )
    .unwrap();
    let theirs = w
        .engine
        .subagent_run_by(
            other.id,
            &serde_json::json!({ "harness": "codex", "task": task("theirs") }),
        )
        .unwrap();
    let listed = |chat: SessionId| {
        w.engine
            .subagent_check_by(chat, &serde_json::json!({}))
            .unwrap()["subagents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["answer"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(listed(w.session.id), vec!["[read-only] mine"]);
    assert_eq!(listed(other.id), vec!["[read-only] theirs"]);
    for call in [
        w.engine
            .subagent_check_by(w.session.id, &serde_json::json!({ "id": id_of(&theirs) })),
        w.engine.subagent_message_by(
            w.session.id,
            &serde_json::json!({ "id": id_of(&theirs), "text": "x" }),
        ),
        w.engine
            .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&theirs) })),
    ] {
        assert!(call.unwrap_err().message.contains("no subagent"));
    }
    assert!(
        w.engine
            .subagent_check_by(other.id, &serde_json::json!({ "id": id_of(&mine) }))
            .is_err()
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn checking_a_subagent_that_is_not_there_says_so_and_the_list_is_in_the_order_they_were_started() {
    let w = subagent_world();
    assert!(
        w.engine
            .subagent_check_by(w.session.id, &serde_json::json!({ "id": "not-an-id" }))
            .unwrap_err()
            .message
            .contains("no subagent")
    );
    for name in ["first", "second", "third"] {
        call_on(
            &w,
            serde_json::json!({ "harness": "codex", "task": task(name), "name": name }),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(5));
    }
    let names: Vec<String> = w
        .engine
        .subagent_check_by(w.session.id, &serde_json::json!({}))
        .unwrap()["subagents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, ["first", "second", "third"]);
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_wait_is_capped_and_the_longest_task_comes_back_whole() {
    assert_eq!(crate::app::subagents::MAX_ACTIVE, 4);
    let w = subagent_world();
    // A wait of a day is a wait of fifteen minutes at most: it is checked by a call that ends at once.
    let view = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("x"), "wait_seconds": 86_400 }),
    )
    .unwrap();
    assert_eq!(view["status"], "done");
    // The longest task there may be comes back whole: the answer is cut only past twenty thousand characters.
    let long = "y".repeat(7_900);
    let big = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task(&long) }),
    )
    .unwrap();
    assert_eq!(
        big["answer"].as_str().unwrap().chars().count(),
        "[read-only] ".len() + 7_900
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn every_subagent_that_nobody_waits_for_is_told_to_the_chat_once_and_every_one_waited_for_never() {
    let w = subagent_world();
    let updates = |w: &World| {
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .items
            .into_iter()
            .filter_map(|item| match item {
                ChatItem::Message(m)
                    if m.role == ChatRole::User
                        && m.text.starts_with(crate::app::subagents::UPDATE_HEADER) =>
                {
                    Some(m.text)
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    // Waited for: the answer is in the call and the chat is told nothing, however the end and the
    // wait fall against each other.
    for round in 0..3 {
        let answers: Vec<String> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..4)
                .map(|n| {
                    let w = &w;
                    scope.spawn(move || {
                        let view = call_on(w, serde_json::json!({ "harness": "codex", "task": task(&format!("waited {round} {n}")), "wait_seconds": 10 })).unwrap();
                        view["answer"].as_str().unwrap().to_string()
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        assert!(
            answers
                .iter()
                .all(|answer| answer.starts_with("[read-only] waited")),
            "{answers:?}"
        );
    }
    std::thread::sleep(Duration::from_millis(400));
    assert!(
        updates(&w).is_empty(),
        "told what it had been given in the call: {:?}",
        updates(&w)
    );
    // Not waited for: told once each.
    let mut expected = Vec::new();
    for round in 0..3 {
        for n in 0..4 {
            let label = format!("background {round} {n}");
            call_on(
                &w,
                serde_json::json!({ "harness": "codex", "task": task(&label), "wait_seconds": 0 }),
            )
            .unwrap();
            expected.push(label);
        }
        wait_for("the round to be told", || {
            (updates(&w).len() == (round + 1) * 4).then_some(())
        });
    }
    std::thread::sleep(Duration::from_millis(300));
    let told = updates(&w);
    assert_eq!(told.len(), 12, "{told:?}");
    for label in expected {
        assert_eq!(
            told.iter()
                .filter(|text| text.contains(&format!("Answer:\n[read-only] {label}")))
                .count(),
            1,
            "{label}"
        );
    }
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_stopped_subagent_can_be_asked_again_and_goes_on_in_the_same_conversation() {
    let w = subagent_world();
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-hang x", "wait_seconds": 0 })).unwrap();
    let id = id_of(&view);
    w.engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id }))
        .unwrap();
    wait_for("the stopped one to be idle", || {
        (!w.engine.is_working(child_of(&view))).then_some(())
    });
    let again = w
        .engine
        .subagent_message_by(
            w.session.id,
            &serde_json::json!({ "id": id, "text": task("try again") }),
        )
        .unwrap();
    assert_eq!(again["status"], "done", "{again}");
    assert_eq!(again["answer"], "[read-only] try again");
    assert_eq!(again["turns"], 2);
    assert_eq!(again["id"], id, "the same conversation");
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_follow_up_that_is_not_waited_for_is_told_to_the_chat_like_the_first_answer() {
    let w = subagent_world();
    let first = call_on(
        &w,
        serde_json::json!({ "harness": "codex", "task": task("first"), "name": "scout" }),
    )
    .unwrap();
    let again = w
        .engine
        .subagent_message_by(
            w.session.id,
            &serde_json::json!({ "id": id_of(&first), "text": task("second"), "wait_seconds": 0 }),
        )
        .unwrap();
    assert_eq!(again["status"], "running");
    let text = wait_for("the follow-up in the chat", || {
        w.host
            .snapshot(&w.session.id)
            .ok()?
            .items
            .into_iter()
            .find_map(|item| match item {
                ChatItem::Message(m)
                    if m.role == ChatRole::User
                        && m.text.contains("Answer:\n[read-only] second") =>
                {
                    Some(m.text)
                }
                _ => None,
            })
    });
    assert!(
        text.starts_with("[Subagent update] scout (Codex) finished."),
        "{text}"
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn the_subagents_of_a_chat_that_was_stopped_are_not_started_again_by_late_answers() {
    // A subagent that ends after its chat was stopped does not wake that chat with a message.
    let w = subagent_world();
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "ATARAXIA_TASK:subagent-slow late", "wait_seconds": 0 })).unwrap();
    w.engine.cancel_subagents(w.session.id);
    std::thread::sleep(Duration::from_millis(1_000));
    assert_eq!(w.engine.subagent_status(child_of(&view)), Some("stopped"));
    assert!(
        w.host
            .snapshot(&w.session.id)
            .unwrap()
            .items
            .iter()
            .all(|item| !matches!(item, ChatItem::Message(m)
        if m.role == ChatRole::User && m.text.starts_with(crate::app::subagents::UPDATE_HEADER)))
    );
    let _ = std::fs::remove_dir_all(&w.repo);
}

#[test]
fn a_subagent_that_waits_for_the_developers_permission_says_so_and_can_be_stopped() {
    let w = subagent_world();
    // No scripted task: the fake harness asks to read a file, as one that edits would.
    let view = call_on(&w, serde_json::json!({ "harness": "codex", "task": "tidy the parser", "mode": "edit", "wait_seconds": 1 })).unwrap();
    assert_eq!(view["status"], "running", "{view}");
    assert!(
        view["note"]
            .as_str()
            .unwrap()
            .contains("waiting for the developer to allow something"),
        "{view}"
    );
    // The developer sees the request on the subagent's own conversation.
    let child = child_of(&view);
    assert!(
        w.host
            .snapshot(&child)
            .unwrap()
            .pending_permission
            .is_some()
    );
    let stopped = w
        .engine
        .subagent_stop_by(w.session.id, &serde_json::json!({ "id": id_of(&view) }))
        .unwrap();
    assert_eq!(stopped["status"], "stopped");
    wait_for("the request to be gone", || {
        w.host
            .snapshot(&child)
            .ok()?
            .pending_permission
            .is_none()
            .then_some(())
    });
    let _ = std::fs::remove_dir_all(&w.repo);
}

// ---------------------------------------------------------------- the checklist

fn open_items(w: &World, items: serde_json::Value) {
    crate::app::checklist::write(w.db.as_ref(), w.session.id, &items).unwrap();
}

/// The messages of the chat the app sent the agent without showing them.
fn hidden_reminders(w: &World) -> Vec<String> {
    w.host
        .snapshot(&w.session.id)
        .map(|snapshot| snapshot.items)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|item| match item {
            ChatItem::Message(message) if message.role == ChatRole::Notice => Some(message.text),
            _ => None,
        })
        .collect()
}

/// Stops the turn the fake agent is parked in.
fn stop_turn(w: &World) {
    w.host.cancel(&w.session.id, None).unwrap();
    wait_for("the chat to go idle", || {
        (!w.engine.is_working(w.session.id)).then_some(())
    });
}

/// The chat as it was stored: the developer asked, and the agent answered with `text`.
fn answered(w: &World, text: &str) {
    let turn = Some(TurnId::new());
    let message = |role, text: &str| {
        ChatItem::Message(crate::domain::ChatMessage {
            developer_authored: role == ChatRole::User,
            id: uuid::Uuid::new_v4().to_string(),
            role,
            text: text.into(),
            turn_id: turn,
            images: Vec::new(),
        })
    };
    w.db.replace_chat_items(
        w.session.id,
        &[
            message(ChatRole::User, "do it"),
            message(ChatRole::Assistant, text),
        ],
    )
    .unwrap();
}

#[test]
fn an_agent_that_ends_its_turn_with_open_items_is_reminded_without_the_developer_seeing_it() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    // The developer spoke, and the agent answered.
    w.engine.turn_started(w.session.id);
    w.host.prompt(&w.session.id, "do the three things").unwrap();
    stop_turn(&w);
    w.engine.checklist_developer_spoke(w.session.id);
    open_items(
        &w,
        serde_json::json!([
            { "text": "first thing", "origin": "developer", "status": "in_progress" },
            { "text": "second thing" },
            { "text": "third thing", "status": "done" }
        ]),
    );

    w.engine.checklist_turn_finished(w.session.id, true);
    let reminders = hidden_reminders(&w);
    assert_eq!(reminders.len(), 1, "{reminders:?}");
    assert!(reminders[0].starts_with("[Checklist]"));
    assert!(reminders[0].contains("c1 (in_progress): first thing"));
    assert!(reminders[0].contains("c2 (pending): second thing"));
    assert!(
        !reminders[0].contains("third thing"),
        "a done item is not open"
    );

    // It went to the agent and not to the queue view or the developer's side of the chat.
    assert!(w.engine.queue(w.session.id).items.is_empty());
    let shown_as_user = w
        .host
        .snapshot(&w.session.id)
        .unwrap()
        .items
        .iter()
        .any(|item| matches!(item, ChatItem::Message(m) if m.role == ChatRole::User && m.text.starts_with("[Checklist]")));
    assert!(!shown_as_user);
}

#[test]
fn nothing_is_sent_when_nothing_is_open_or_the_agent_asked_something() {
    let w = world();
    w.host.start_session(&w.session).unwrap();

    w.engine.checklist_turn_finished(w.session.id, true);
    open_items(
        &w,
        serde_json::json!([
            { "text": "waits for the developer", "status": "blocked" },
            { "text": "finished", "status": "done" },
            { "text": "not needed", "status": "dropped" }
        ]),
    );
    w.engine.checklist_turn_finished(w.session.id, true);
    assert!(hidden_reminders(&w).is_empty(), "no item is open");

    open_items(&w, serde_json::json!([{ "text": "do it" }]));
    w.engine.checklist_developer_spoke(w.session.id);
    answered(&w, "Which of the two do you prefer?");
    w.engine.checklist_turn_finished(w.session.id, true);
    assert!(
        hidden_reminders(&w).is_empty(),
        "an agent that asked is waiting for the developer"
    );

    answered(&w, "I will use the first.");
    w.engine.checklist_turn_finished(w.session.id, true);
    assert_eq!(hidden_reminders(&w).len(), 1);
}

#[test]
fn a_turn_that_failed_on_its_own_does_not_silence_the_next_reminder() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    open_items(&w, serde_json::json!([{ "text": "do it" }]));

    // A usage limit ends the turn badly; the continuation after it is reminded as usual.
    w.engine.checklist_turn_finished(w.session.id, false);
    assert!(hidden_reminders(&w).is_empty());
    w.engine.checklist_turn_finished(w.session.id, true);
    assert_eq!(hidden_reminders(&w).len(), 1);
}

#[test]
fn a_turn_the_developer_stopped_is_not_followed_by_a_reminder_until_they_write_again() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    open_items(&w, serde_json::json!([{ "text": "do it" }]));

    w.engine.checklist_stopped(w.session.id);
    w.engine.checklist_turn_finished(w.session.id, false);
    w.engine.checklist_turn_finished(w.session.id, true);
    assert!(hidden_reminders(&w).is_empty());

    w.engine.checklist_developer_spoke(w.session.id);
    w.engine.checklist_turn_finished(w.session.id, true);
    assert_eq!(hidden_reminders(&w).len(), 1);
}

#[test]
fn a_chat_that_is_working_or_has_something_queued_is_not_reminded() {
    let w = world();
    w.host.start_session(&w.session).unwrap();
    open_items(&w, serde_json::json!([{ "text": "do it" }]));

    w.engine.turn_started(w.session.id);
    w.host.prompt(&w.session.id, "go").unwrap();
    assert!(w.engine.is_working(w.session.id));
    w.engine.checklist_turn_finished(w.session.id, true);
    assert!(hidden_reminders(&w).is_empty(), "it is working");

    // Something queued behind the running turn goes first.
    w.engine
        .enqueue(w.session.id, "and then this", Vec::new())
        .unwrap();
    stop_turn(&w);
    w.engine.checklist_developer_spoke(w.session.id);
    w.engine.checklist_turn_finished(w.session.id, true);
    assert!(hidden_reminders(&w).is_empty());
}

#[test]
fn deleting_a_chat_deletes_its_checklist() {
    let w = world();
    open_items(&w, serde_json::json!([{ "text": "do it" }]));
    assert_eq!(w.engine.checklist(w.session.id).len(), 1);
    w.db.delete_session(w.session.id).unwrap();
    assert!(w.engine.checklist(w.session.id).is_empty());
}

#[test]
fn plan_execute_lifecycle_isolates_virtual_pr_diffs_and_suppresses_changes() {
    let w = world();
    let run = w.engine.plan_execute_start(w.session.id).unwrap();
    assert_eq!(run.phase, crate::domain::PlanPhase::Idle);

    // First prompt preface briefs the agent on planning rules, once per phase.
    let plan_preface = w.engine.plan_execute_preface(w.session.id);
    assert!(
        plan_preface
            .as_deref()
            .is_some_and(|p| p.contains("Phase: Plan"))
    );
    assert!(w.engine.plan_execute_preface(w.session.id).is_none());

    // Agent writes a two-step plan.
    let written = w
        .engine
        .plan_execute_write_plan(
            w.session.id,
            &serde_json::json!({
                "title": "Add greeting module",
                "overview": "Introduces greeting helpers and wiring.",
                "functional_behaviors": ["Formats greetings by name"],
                "non_functional_behaviors": ["Zero allocations on empty input"],
                "attention_points": ["Keep existing public signature"],
                "steps": [
                    {
                        "id": "s1",
                        "title": "Add greeter file",
                        "objective": "Create greeter.txt",
                        "files_planned": ["greeter.txt"],
                        "behavior_before": "No greeter file exists.",
                        "behavior_after": "greeter.txt exports hello."
                    },
                    {
                        "id": "s2",
                        "title": "Add wiring file",
                        "objective": "Create wiring.txt",
                        "files_planned": ["wiring.txt"],
                        "depends_on": ["s1"]
                    }
                ]
            }),
        )
        .unwrap();
    assert_eq!(written.phase, crate::domain::PlanPhase::Refining);
    assert_eq!(written.plan.as_ref().unwrap().version, 1);

    // Developer approves plan -> Executing, and changes cards are suppressed during execution.
    let approved = w
        .engine
        .plan_execute_approve(w.session.id, Some(&written.id))
        .unwrap();
    assert_eq!(approved.phase, crate::domain::PlanPhase::Executing);
    assert!(w.engine.plan_execute_suppresses_changes(w.session.id, "t1"));

    // Step 1 edits greeter.txt and records its isolated Virtual PR snapshot.
    w.engine
        .plan_execute_step_start(
            w.session.id,
            &serde_json::json!({ "step_id": "s1", "subagent": "codex" }),
        )
        .unwrap();
    std::fs::write(w.repo.join("greeter.txt"), "hello world\n").unwrap();
    let after_s1 = w
        .engine
        .plan_execute_step_complete(
            w.session.id,
            &serde_json::json!({ "step_id": "s1", "summary": "Created greeter.txt" }),
        )
        .unwrap();
    assert_eq!(
        after_s1.steps[0].status,
        crate::domain::PlanStepStatus::Done
    );
    assert_eq!(after_s1.steps[0].repositories.len(), 1);
    let s1_repo = &after_s1.steps[0].repositories[0];
    assert_eq!(s1_repo.files.len(), 1);
    assert_eq!(s1_repo.files[0].path, "greeter.txt");

    // Step 2 edits wiring.txt AND touches an unrelated file, filtering via `files` for parallel isolation.
    w.engine
        .plan_execute_step_start(w.session.id, &serde_json::json!({ "step_id": "s2" }))
        .unwrap();
    std::fs::write(w.repo.join("wiring.txt"), "wire greeter\n").unwrap();
    std::fs::write(w.repo.join("other.txt"), "parallel edit\n").unwrap();
    let after_s2 = w
        .engine
        .plan_execute_step_complete(
            w.session.id,
            &serde_json::json!({
                "step_id": "s2",
                "summary": "Created wiring.txt",
                "files": ["wiring.txt"]
            }),
        )
        .unwrap();
    let s2_repo = &after_s2.steps[1].repositories[0];
    assert_eq!(s2_repo.files.len(), 1);
    assert_eq!(s2_repo.files[0].path, "wiring.txt");

    // Reading isolated diffs works for recorded files and rejects unrecorded ones.
    let diff1 = w
        .engine
        .plan_execute_diff(
            w.session.id,
            &after_s2.id,
            "s1",
            s1_repo.worktree_id,
            &s1_repo.base_rev,
            &s1_repo.head_rev,
            "greeter.txt",
        )
        .unwrap();
    assert!(diff1.contains("+hello world"));
    assert!(
        w.engine
            .plan_execute_diff(
                w.session.id,
                &after_s2.id,
                "s2",
                s2_repo.worktree_id,
                &s2_repo.base_rev,
                &s2_repo.head_rev,
                "other.txt",
            )
            .is_err()
    );

    // Integrate -> Finish -> Reviewing -> End, and delete_session removes stored runs.
    let integrating = w
        .engine
        .plan_execute_integrate(w.session.id, &serde_json::json!({ "summary": "Merging" }))
        .unwrap();
    assert_eq!(integrating.phase, crate::domain::PlanPhase::Integrating);
    let finished = w
        .engine
        .plan_execute_finish(
            w.session.id,
            &serde_json::json!({ "summary": "All tests pass" }),
        )
        .unwrap();
    assert_eq!(finished.phase, crate::domain::PlanPhase::Reviewing);
    assert_eq!(
        finished.integration_summary.as_deref(),
        Some("All tests pass")
    );

    let ended = w.engine.plan_execute_end(w.session.id).unwrap().unwrap();
    assert_eq!(ended.phase, crate::domain::PlanPhase::Ended);
    assert!(
        w.engine
            .plan_execute_active(w.session.id)
            .unwrap()
            .is_none()
    );
    assert_eq!(w.engine.plan_execute_runs(w.session.id).unwrap().len(), 1);

    w.db.delete_session(w.session.id).unwrap();
    assert!(w.engine.plan_execute_runs(w.session.id).unwrap().is_empty());
}

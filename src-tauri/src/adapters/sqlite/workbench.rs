//! The workbench's runs, members and entries, as the [`Database`](crate::ports::Database) asks for
//! them.

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use crate::domain::ids::{CrewId, SessionId, WorkspaceId};
use crate::domain::{
    Anchor, Crew, EntryKind, EntryState, Error, ErrorCode, Result, Role, WorkbenchEntry,
    WorkbenchMember,
};

/// How many entries of a run are read back: the board is for the run in hand, not an archive.
const KEPT: i64 = 3_000;

fn io(error: rusqlite::Error) -> Error {
    Error::new(ErrorCode::Io, error.to_string())
}

fn bad(column: usize, what: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        column,
        rusqlite::types::Type::Text,
        format!("not a valid {what}").into(),
    )
}

fn uuid(column: usize, text: &str, what: &str) -> rusqlite::Result<Uuid> {
    Uuid::parse_str(text).map_err(|_| bad(column, what))
}

// ---------------------------------------------------------------- runs

const CREW_COLUMNS: &str = "id, workspace_id, manager_session_id, goal, created_at, closed_at";

fn map_crew(row: &rusqlite::Row<'_>) -> rusqlite::Result<Crew> {
    let id: String = row.get(0)?;
    let workspace: String = row.get(1)?;
    let manager: String = row.get(2)?;
    Ok(Crew {
        id: CrewId(uuid(0, &id, "run id")?),
        workspace_id: WorkspaceId(uuid(1, &workspace, "workspace id")?),
        manager: SessionId(uuid(2, &manager, "session id")?),
        goal: row.get(3)?,
        created_at: row.get(4)?,
        closed_at: row.get(5)?,
    })
}

pub(super) fn crew(conn: &Connection, id: CrewId) -> Result<Option<Crew>> {
    conn.query_row(
        &format!("SELECT {CREW_COLUMNS} FROM workbench_crews WHERE id = ?1"),
        params![id.0.to_string()],
        map_crew,
    )
    .optional()
    .map_err(io)
}

/// The runs of a workspace, the newest first.
pub(super) fn crews(conn: &Connection, workspace: WorkspaceId) -> Result<Vec<Crew>> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {CREW_COLUMNS} FROM workbench_crews
             WHERE workspace_id = ?1 ORDER BY created_at DESC, rowid DESC"
        ))
        .map_err(io)?;
    let rows = statement
        .query_map(params![workspace.0.to_string()], map_crew)
        .map_err(io)?;
    super::collect_rows(rows)
}

pub(super) fn crew_put(conn: &Connection, crew: &Crew) -> Result<()> {
    conn.execute(
        "INSERT INTO workbench_crews (id, workspace_id, manager_session_id, goal, created_at, closed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET goal = excluded.goal, closed_at = excluded.closed_at",
        params![
            crew.id.0.to_string(),
            crew.workspace_id.0.to_string(),
            crew.manager.0.to_string(),
            crew.goal,
            crew.created_at,
            crew.closed_at,
        ],
    )
    .map_err(io)?;
    Ok(())
}

// ---------------------------------------------------------------- members

const MEMBER_COLUMNS: &str =
    "session_id, crew_id, role, joined_at, base_json, cursor, seen_at, briefed, branch, worktree";

fn map_member(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkbenchMember> {
    let session: String = row.get(0)?;
    let crew: String = row.get(1)?;
    let role: String = row.get(2)?;
    let base: String = row.get(4)?;
    Ok(WorkbenchMember {
        session_id: SessionId(uuid(0, &session, "session id")?),
        crew_id: CrewId(uuid(1, &crew, "run id")?),
        role: Role::parse(&role).ok_or_else(|| bad(2, "role"))?,
        joined_at: row.get(3)?,
        base: serde_json::from_str::<BTreeMap<String, String>>(&base).unwrap_or_default(),
        cursor: row.get(5)?,
        seen_at: row.get(6)?,
        briefed: row.get::<_, i64>(7)? != 0,
        branch: row.get(8)?,
        worktree: row.get(9)?,
    })
}

pub(super) fn member(conn: &Connection, session: SessionId) -> Result<Option<WorkbenchMember>> {
    conn.query_row(
        &format!("SELECT {MEMBER_COLUMNS} FROM workbench_members WHERE session_id = ?1"),
        params![session.0.to_string()],
        map_member,
    )
    .optional()
    .map_err(io)
}

/// The chats of a run, in the order they joined.
pub(super) fn members(conn: &Connection, crew: CrewId) -> Result<Vec<WorkbenchMember>> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {MEMBER_COLUMNS} FROM workbench_members
             WHERE crew_id = ?1 ORDER BY joined_at, rowid"
        ))
        .map_err(io)?;
    let rows = statement
        .query_map(params![crew.0.to_string()], map_member)
        .map_err(io)?;
    super::collect_rows(rows)
}

pub(super) fn member_put(conn: &Connection, member: &WorkbenchMember) -> Result<()> {
    let base = serde_json::to_string(&member.base)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    conn.execute(
        "INSERT INTO workbench_members
            (session_id, crew_id, role, joined_at, base_json, cursor, seen_at, briefed, branch, worktree)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(session_id) DO UPDATE SET
            crew_id = excluded.crew_id, role = excluded.role, joined_at = excluded.joined_at,
            base_json = excluded.base_json, cursor = excluded.cursor, seen_at = excluded.seen_at,
            briefed = excluded.briefed, branch = excluded.branch, worktree = excluded.worktree",
        params![
            member.session_id.0.to_string(),
            member.crew_id.0.to_string(),
            member.role.as_str(),
            member.joined_at,
            base,
            member.cursor,
            member.seen_at,
            i64::from(member.briefed),
            member.branch,
            member.worktree,
        ],
    )
    .map_err(io)?;
    Ok(())
}

pub(super) fn member_remove(conn: &Connection, session: SessionId) -> Result<bool> {
    let removed = conn
        .execute(
            "DELETE FROM workbench_members WHERE session_id = ?1",
            params![session.0.to_string()],
        )
        .map_err(io)?;
    Ok(removed > 0)
}

pub(super) fn member_progress(
    conn: &Connection,
    session: SessionId,
    cursor: i64,
    seen_at: &str,
    briefed: bool,
) -> Result<()> {
    // The cursor only moves forward: a slow reader must not hand an agent the same news twice.
    conn.execute(
        "UPDATE workbench_members
         SET cursor = MAX(cursor, ?2), seen_at = ?3, briefed = MAX(briefed, ?4)
         WHERE session_id = ?1",
        params![session.0.to_string(), cursor, seen_at, i64::from(briefed)],
    )
    .map_err(io)?;
    Ok(())
}

// ---------------------------------------------------------------- entries

const ENTRY_COLUMNS: &str = "seq, id, crew_id, author_session_id, author_label, kind, state, topic, text, why, paths_json, anchor_json, to_target, reply_to, created_at, updated_at";

fn map_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkbenchEntry> {
    let crew: String = row.get(2)?;
    let author: Option<String> = row.get(3)?;
    let kind: String = row.get(5)?;
    let state: String = row.get(6)?;
    let paths: String = row.get(10)?;
    let anchor: Option<String> = row.get(11)?;
    Ok(WorkbenchEntry {
        seq: row.get(0)?,
        id: row.get(1)?,
        crew_id: CrewId(uuid(2, &crew, "run id")?),
        author: author
            .map(|id| uuid(3, &id, "session id").map(SessionId))
            .transpose()?,
        author_label: row.get(4)?,
        kind: EntryKind::parse(&kind).ok_or_else(|| bad(5, "entry kind"))?,
        state: EntryState::parse(&state).ok_or_else(|| bad(6, "entry state"))?,
        topic: row.get(7)?,
        text: row.get(8)?,
        why: row.get(9)?,
        paths: serde_json::from_str(&paths).unwrap_or_default(),
        anchor: anchor.and_then(|json| serde_json::from_str::<Anchor>(&json).ok()),
        to: row.get(12)?,
        reply_to: row.get(13)?,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

pub(super) fn entry_add(conn: &Connection, entry: &WorkbenchEntry) -> Result<WorkbenchEntry> {
    let paths = serde_json::to_string(&entry.paths)
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    let anchor = entry
        .anchor
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| Error::new(ErrorCode::Io, error.to_string()))?;
    conn.execute(
        "INSERT INTO workbench_entries
            (id, crew_id, author_session_id, author_label, kind, state, topic, text, why,
             paths_json, anchor_json, to_target, reply_to, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            entry.id,
            entry.crew_id.0.to_string(),
            entry.author.map(|id| id.0.to_string()),
            entry.author_label,
            entry.kind.as_str(),
            entry.state.as_str(),
            entry.topic,
            entry.text,
            entry.why,
            paths,
            anchor,
            entry.to,
            entry.reply_to,
            entry.created_at,
            entry.updated_at,
        ],
    )
    .map_err(io)?;
    let mut stored = entry.clone();
    stored.seq = conn.last_insert_rowid();
    Ok(stored)
}

pub(super) fn entry(conn: &Connection, id: &str) -> Result<Option<WorkbenchEntry>> {
    conn.query_row(
        &format!("SELECT {ENTRY_COLUMNS} FROM workbench_entries WHERE id = ?1"),
        params![id],
        map_entry,
    )
    .optional()
    .map_err(io)
}

/// The entries of a run, oldest first (the newest few thousand).
pub(super) fn entries(conn: &Connection, crew: CrewId) -> Result<Vec<WorkbenchEntry>> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {ENTRY_COLUMNS} FROM (
                SELECT {ENTRY_COLUMNS} FROM workbench_entries
                WHERE crew_id = ?1 ORDER BY seq DESC LIMIT ?2
             ) ORDER BY seq"
        ))
        .map_err(io)?;
    let rows = statement
        .query_map(params![crew.0.to_string(), KEPT], map_entry)
        .map_err(io)?;
    super::collect_rows(rows)
}

/// Removes a run's entries but the ones in `keep`.
pub(super) fn entries_remove(conn: &Connection, crew: CrewId, keep: &[String]) -> Result<usize> {
    let mut statement = conn
        .prepare("SELECT id FROM workbench_entries WHERE crew_id = ?1")
        .map_err(io)?;
    let ids: Vec<String> = statement
        .query_map(params![crew.0.to_string()], |row| row.get(0))
        .map_err(io)?
        .collect::<rusqlite::Result<_>>()
        .map_err(io)?;
    let mut removed = 0;
    for id in ids.iter().filter(|id| !keep.contains(id)) {
        removed += conn
            .execute("DELETE FROM workbench_entries WHERE id = ?1", params![id])
            .map_err(io)?;
    }
    Ok(removed)
}

pub(super) fn entry_update(conn: &Connection, entry: &WorkbenchEntry) -> Result<()> {
    let changed = conn
        .execute(
            "UPDATE workbench_entries SET state = ?2, to_target = ?3, updated_at = ?4 WHERE id = ?1",
            params![entry.id, entry.state.as_str(), entry.to, entry.updated_at],
        )
        .map_err(io)?;
    if changed == 0 {
        return Err(Error::new(ErrorCode::NotFound, "that entry is gone"));
    }
    Ok(())
}

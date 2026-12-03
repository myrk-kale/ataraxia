//! The contextual documents (journal and user), as the [`Store`](crate::ports::Store) asks for
//! them: versions that are only ever added, the highest being the document.

use rusqlite::{Connection, OptionalExtension, params};

use crate::domain::ids::WorkspaceId;
use crate::domain::{
    ContextDoc, ContextKind, ContextWrite, Error, ErrorCode, MemoryAuthor, Result,
};

fn io(error: rusqlite::Error) -> Error {
    Error::new(ErrorCode::Io, error.to_string())
}

/// The `scope` column: the workspace id, or empty for the developer's own document.
fn scope(workspace: Option<WorkspaceId>) -> String {
    workspace.map(|id| id.0.to_string()).unwrap_or_default()
}

const COLUMNS: &str = "version, body, updated_at, updated_by";

fn map_doc(
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> impl Fn(&rusqlite::Row<'_>) -> rusqlite::Result<ContextDoc> {
    move |row| {
        let by: String = row.get(3)?;
        Ok(ContextDoc {
            kind,
            workspace_id: workspace,
            version: row.get(0)?,
            body: row.get(1)?,
            updated_at: row.get(2)?,
            updated_by: MemoryAuthor::parse(&by).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    3,
                    rusqlite::types::Type::Text,
                    "not a valid author".into(),
                )
            })?,
        })
    }
}

pub(super) fn head(
    conn: &Connection,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> Result<Option<ContextDoc>> {
    conn.query_row(
        &format!(
            "SELECT {COLUMNS} FROM memory_context WHERE kind = ?1 AND scope = ?2
             ORDER BY version DESC LIMIT 1"
        ),
        params![kind.as_str(), scope(workspace)],
        map_doc(kind, workspace),
    )
    .optional()
    .map_err(io)
}

pub(super) fn versions(
    conn: &Connection,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
) -> Result<Vec<ContextDoc>> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {COLUMNS} FROM memory_context WHERE kind = ?1 AND scope = ?2
             ORDER BY version DESC"
        ))
        .map_err(io)?;
    let rows = statement
        .query_map(
            params![kind.as_str(), scope(workspace)],
            map_doc(kind, workspace),
        )
        .map_err(io)?;
    super::collect_rows(rows)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn write(
    conn: &Connection,
    kind: ContextKind,
    workspace: Option<WorkspaceId>,
    base_version: i64,
    body: &str,
    by: MemoryAuthor,
    now: &str,
    keep: usize,
) -> Result<ContextWrite> {
    let tx = conn.unchecked_transaction().map_err(io)?;
    let current = head(&tx, kind, workspace)?;
    let current_version = current.as_ref().map_or(0, |doc| doc.version);
    if current_version != base_version {
        return Ok(ContextWrite::Stale(
            current.unwrap_or_else(|| ContextDoc::empty(kind, workspace)),
        ));
    }
    let version = current_version + 1;
    tx.execute(
        "INSERT INTO memory_context (kind, scope, version, body, updated_at, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            kind.as_str(),
            scope(workspace),
            version,
            body,
            now,
            by.as_str()
        ],
    )
    .map_err(io)?;
    tx.execute(
        "DELETE FROM memory_context WHERE kind = ?1 AND scope = ?2 AND version <= ?3",
        params![
            kind.as_str(),
            scope(workspace),
            version - i64::try_from(keep).unwrap_or(i64::MAX)
        ],
    )
    .map_err(io)?;
    tx.commit().map_err(io)?;
    Ok(ContextWrite::Written(ContextDoc {
        kind,
        workspace_id: workspace,
        body: body.to_string(),
        version,
        updated_at: now.to_string(),
        updated_by: by,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::sqlite::migrations::migrate;
    use uuid::Uuid;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn put(conn: &Connection, base: i64, body: &str, keep: usize) -> ContextWrite {
        write(
            conn,
            ContextKind::User,
            None,
            base,
            body,
            MemoryAuthor::Agent,
            "t",
            keep,
        )
        .unwrap()
    }

    #[test]
    fn a_document_nobody_wrote_has_no_head_and_the_first_write_is_version_one() {
        let conn = db();
        assert_eq!(head(&conn, ContextKind::User, None).unwrap(), None);
        let ContextWrite::Written(doc) = put(&conn, 0, "likes terse answers", 20) else {
            panic!("the first write goes in");
        };
        assert_eq!(doc.version, 1);
        assert_eq!(
            head(&conn, ContextKind::User, None).unwrap().unwrap().body,
            "likes terse answers"
        );
    }

    #[test]
    fn a_write_from_an_old_version_is_refused_with_the_current_text() {
        let conn = db();
        put(&conn, 0, "one", 20);
        put(&conn, 1, "two", 20);
        let ContextWrite::Stale(current) = put(&conn, 1, "overwrites", 20) else {
            panic!("a stale write is refused");
        };
        assert_eq!((current.version, current.body.as_str()), (2, "two"));
        assert_eq!(versions(&conn, ContextKind::User, None).unwrap().len(), 2);
        // Writing to a document nobody wrote, claiming it had a version, is stale too.
        let ContextWrite::Stale(empty) = write(
            &conn,
            ContextKind::Journal,
            Some(WorkspaceId(Uuid::new_v4())),
            3,
            "x",
            MemoryAuthor::Agent,
            "t",
            20,
        )
        .unwrap() else {
            panic!("stale");
        };
        assert_eq!(empty.version, 0);
    }

    #[test]
    fn only_the_latest_versions_are_kept_and_the_newest_is_the_document() {
        let conn = db();
        for n in 0..5 {
            put(&conn, n, &format!("v{}", n + 1), 3);
        }
        let kept = versions(&conn, ContextKind::User, None).unwrap();
        assert_eq!(
            kept.iter().map(|doc| doc.version).collect::<Vec<_>>(),
            vec![5, 4, 3]
        );
        assert_eq!(
            head(&conn, ContextKind::User, None).unwrap().unwrap().body,
            "v5"
        );
    }
}

-- Multitask: the workbench, redesigned. A run (a crew) is the chat where the developer typed
-- /multitask, the manager, and the workers it creates, each in a worktree of its own. What they post
-- to one another is kept by run: a new run starts on an empty board, and an old one can still be
-- read. The first design (one board per workspace, chats put on it by hand) was a day old and had
-- not met a real agent, so it is dropped, not migrated.
DROP TABLE IF EXISTS workbench_entries;
DROP TABLE IF EXISTS workbench_members;

CREATE TABLE workbench_crews (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    manager_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    -- What the developer asked for when they started it; empty when they only typed the command.
    goal TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    -- Set when the developer ends the run: its chats are no longer on the board.
    closed_at TEXT
);
CREATE INDEX idx_workbench_crews_workspace ON workbench_crews(workspace_id, created_at);
CREATE INDEX idx_workbench_crews_manager ON workbench_crews(manager_session_id);

CREATE TABLE workbench_members (
    session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
    crew_id TEXT NOT NULL REFERENCES workbench_crews(id) ON DELETE CASCADE,
    -- 'manager' or 'worker'.
    role TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    -- Repository id to the commit its worktree was at when the chat joined: what the agent changed
    -- is measured from there.
    base_json TEXT NOT NULL DEFAULT '{}',
    -- The newest entry its agent was handed, so it is only told what it has not seen.
    cursor INTEGER NOT NULL DEFAULT 0,
    seen_at TEXT,
    -- Whether its agent has been told how the run works.
    briefed INTEGER NOT NULL DEFAULT 0,
    -- A worker's branch and the folder of its worktree, as made for it.
    branch TEXT,
    worktree TEXT
);
CREATE INDEX idx_workbench_members_crew ON workbench_members(crew_id);

CREATE TABLE workbench_entries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    crew_id TEXT NOT NULL REFERENCES workbench_crews(id) ON DELETE CASCADE,
    -- NULL is the app itself (a worker started, a run ended).
    author_session_id TEXT,
    -- What the author was called when it posted, so the history reads right after a chat is renamed
    -- or deleted.
    author_label TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active',
    topic TEXT,
    text TEXT NOT NULL,
    why TEXT,
    paths_json TEXT NOT NULL DEFAULT '[]',
    anchor_json TEXT,
    -- The id of the agent it is for; NULL is everyone.
    to_target TEXT,
    reply_to TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_workbench_entries_crew ON workbench_entries(crew_id, seq);

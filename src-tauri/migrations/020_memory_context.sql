-- Contextual memory: two documents that are always in the context of the agent, as against the
-- notes of the graph, which are only read on demand. The Journal is the agent's trajectory in a
-- workspace; User is what is known about the developer, and the only one that is global.
--
-- Every write replaces the whole document and gets the next version, and the old versions are kept
-- (the latest few) so a rewrite that lost something can be seen and restored. The document is the
-- row with the highest version. `scope` is the workspace id, or '' for the developer's own.
CREATE TABLE memory_context (
    kind TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- 'agent' or 'developer'.
    updated_by TEXT NOT NULL,
    PRIMARY KEY (kind, scope, version)
);

-- A workspace's journal goes with the workspace.
CREATE TRIGGER memory_context_of_deleted_workspace AFTER DELETE ON workspaces BEGIN
    DELETE FROM memory_context WHERE scope = old.id;
END;

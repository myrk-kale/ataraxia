# The developer's tasks

Ataraxia has a task list that belongs to the developer. They jot a task down with a title, and may
add notes and mark it ready for development. Every task has a number that never changes and is never
reused. The developer names it in the chat as `#12`, `task 12` or just `12` after the word task.

This is the same for every agent (Claude, Codex, OpenCode, Cursor, Antigravity), through the
`task_get` and `task_list` tools of the `ataraxia` MCP server.

## When to read a task

- The developer names a task by its number: call `task_get` with `number` (e.g. `{"number": 12}`),
  read its title and notes, and treat them as what they are asking for. Do not guess from the
  number alone.
- They ask what is ready, what is left, or what to do next: call `task_list` with
  `{"status": "ready"}`, and say what you found.

## Shape

A task is `{"number", "title", "notes", "status", "created_at", "updated_at"}`. `status` is:

- `draft`: a title jotted down. It may be vague. If the developer asks you to develop a draft, say
  what is unclear before you start, and ask only what you cannot decide yourself.
- `ready`: the developer said it is clear enough to be developed.
- `done`: finished. Do not work on it again unless asked.

A task that does not exist returns an error: tell the developer the number is unknown. Tasks are
read-only for you; the developer is the one who creates them and changes their status.

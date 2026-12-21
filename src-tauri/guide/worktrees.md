# Git worktrees, with `git parhel`

Agents **never** work in the main worktree. Every change starts in an isolated worktree created
with `git parhel` inside `<repo>/.ataraxia/worktrees/` (inside the sandbox), and temporary or test
files live inside `<worktree>/.ataraxia/tmp` (`TMPDIR`).

Use Ataraxia's MCP tools first:
- `worktree_list`: list repositories, active worktree/branch of this chat, and available worktrees/branches.
- `worktree_create`: create a new worktree with `git parhel` on a new branch and switch this chat to it.
- `worktree_switch`: switch this chat to another non-main worktree or branch (isolated per chat: never conflicts with other chats).

Whenever you create a worktree manually, use `git parhel add`, not `git worktree add`. Ataraxia
carries parhel inside the app: `git parhel` works in every chat and terminal of the app, and there
is nothing to install. If git says `parhel` is not a git command, run `git-parhel` by the path your
first message gives.

`git parhel add` does what `git worktree add` does, then copies the source worktree's ignored and
untracked files (`node_modules`, `target`, `.venv`, `.env`, caches) into the new one with the
filesystem's copy-on-write cloning. That takes seconds and almost no disk until a file changes, and
the copy can build and test at once, with no install. A copy is a working environment, not a sandbox:
it keeps the same credentials, talks to the same services and shares the same `.git`.

## Make one

```sh
git status --short                    # must be clean (see below)
git parhel doctor                     # read-only: leftovers of an interrupted run
git parhel add <repo>/.ataraxia/worktrees/<task> --new-branch <branch>
```

- Put it next to the project, on the same volume. A start commit can come last; `--branch <existing>`
  and `--detach <ref>` are the other forms.
- Read the whole output. A warning lists binary files that still name the source path, or nested
  repositories that were detached. Tell the developer.
- Before it, look at what the copy inherits (`git status --ignored --short | head -50`, `ls -a .env*`).
  If an env file points at a database, queue or API that is not local and disposable, the copy uses
  the same one: tell the developer, propose `printf '.env\n.env.*\n' >> .parhelignore` (it only keeps
  files out of the copy), and give the copy its own settings before running anything that writes.
- Run everything from inside the new worktree. Give a dev server in each copy its own port.

## When it fails

parhel rolls back what it did, so nothing is left to clean. Read the code in `error[...]`:

| Code | What to do |
|---|---|
| `dirty-source` | The checkout has uncommitted changes. Ask the developer: commit, stash, or bring them along (`--allow-dirty`). Never decide that yourself. |
| `dest-exists` | Pick another path. Never remove the one that is there. |
| `operation-in-progress` | A merge, rebase or cherry-pick is open in the source: ask the developer. |
| `source-changed` | Something wrote to the source during the copy (a build, an install). Wait for it and retry. |
| `submodules-present` | Ask the developer; `--submodules=reinit` is what makes it work. |
| `not-cow`, `cross-volume` | Stop. Copy-on-write is not available there. On Linux the developer runs `sudo git parhel setup` once (only they can); on macOS the repository must be on an APFS volume. Tell them and wait. |
| `store-unavailable`, `store-no-space` | Stop. Show them `git parhel doctor`; the fix is theirs. |
| `git-failed` | Git's own message follows, such as a branch that exists already. |
| `rollback-failed` | `git parhel doctor`, show the developer, then `git parhel doctor --fix`. |

`--copy` (every file copied in full) and `--fallback` (a plain worktree, nothing installed) are a last
resort: offer them only after telling the developer about `sudo git parhel setup`, and use one only if
they choose it.

## Finish one

```sh
git -C <worktree> status --short            # commit or push what matters
git -C <worktree> status --ignored --short  # ignored files are not protected
git worktree remove <worktree>
```

`git worktree remove` deletes ignored files (a local database, an edited `.env`, reports) without a
word. If the listing shows something the developer made there, ask before removing. A worktree that
lives in the Linux store is locked: `git worktree unlock <path>`, `git worktree remove <path>`, then
`git parhel doctor --fix` to drop the leftover link. Delete the branch only if it was made for the
task and is merged or pushed, with `git branch -d`.

If a run was interrupted (the machine slept, the app closed), `git parhel doctor` reports it and
`git parhel doctor --fix` undoes or completes it. Never delete `.parhel-staging-*` folders, edit
`.git/worktrees`, or run `git worktree prune` or `git gc` to clean up after parhel.

## Never

- Run `git parhel setup`, or anything with `sudo`: they change the system, and only the developer
  runs them.
- Add `--allow-dirty`, `--copy`, `--fallback` or `--force` to a git command without the developer
  saying so.
- Run a migration, seed, `DROP`, queue purge or deploy from a copy before you know which database or
  service its configuration points at.

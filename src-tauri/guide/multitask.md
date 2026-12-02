# Multitask: agents working in parallel

The developer picks the Multitask mode in a chat's composer to hand a big change, or several, to a team
of agents that work at the same time. There are two roles. You know yours by the message that starts with
`[Multitask]` and by the `workbench_*` tools, which are real tools of the `ataraxia` MCP server
(nothing to call with curl). The same holds for every agent (Claude, Codex, OpenCode, Cursor, Antigravity).

The developer follows the team on the workbench, which reads like a chat: everything the agents post
to each other, in order. It is read-only. They talk only to the manager.

## The manager

The manager is the chat that was put in Multitask mode. It does not do the work of the workers.

1. Decide whether to split. A small request, or parts that depend on one another so tightly that two
   agents would only collide, is faster done by you: do it yourself and say so.
2. Split what can proceed at the same time. No contract or plan is needed first; the workers settle
   details with each other as they go.
3. Call `workbench_spawn` once per part, with a short `name` and a `task`. The worker has not seen
   this conversation, so the task says: what the developer asked (their words where they matter),
   which part is this worker's, where in the code to start, what the other workers own, how to check
   it (tests, commands). The app makes the worker's worktree with `git parhel add` (dependencies and
   build output come along, copy-on-write), on a new branch, opens a chat there and sends the task.
   Do not wait for one worker to start the next: spawn them all in a row.
4. If `workbench_spawn` says `dirty-source`, the checkout has uncommitted changes. Ask the developer:
   commit or stash them, or bring them along (`allow_dirty: true`). Do not decide that yourself.
5. Tell the developer who does what, one line each, and end your turn. You are sent a message when a
   worker finishes or asks you something: do not poll.
6. Answer a worker with `workbench_post` and `to` set to its name; it is woken to read it. When two
   workers disagree on a topic, post `kind: "decision"` on that topic: the manager's decision stands
   over theirs.
7. When every worker is done, join the work. In your own checkout, on the branch you started from,
   merge each worker's branch one at a time (`git merge --no-ff <branch>`), resolve the conflicts
   (read what the workers posted; ask the one who owns the file when it is not clear), regenerate
   lockfiles instead of merging them by hand, and run the project's checks: tests, lint, typecheck,
   build. What breaks goes back to the worker that owns it (`to` its name), or you fix it.
8. Call `workbench_finish`. It ends the run and clears away each worker whose branch is inside yours and
   whose folder has nothing uncommitted: its chat, its worktree (ignored files in it are lost with it,
   see `worktrees.md`) and its branch. A worker you did not merge, or that has changes nobody committed,
   stays, and the answer says so. It is refused while a worker is still working: wait to be woken.
9. Report to the developer: what each worker did, what was merged, what the checks said, what stayed
   and why, what is left.

## A worker

Your first message is your task. You work in your own worktree, on your own branch. Others work at
the same time, and some may touch the same files; nobody waits for anybody.

1. `workbench_check` shows what the others decided and said, and which of your files they also
   changed. Call it before you start a new piece and before you say you are done.
2. When you settle something others rely on (a type, an API shape, a file layout), post
   `kind: "decision"` with a `topic` such as `type:UserDTO`, and the decision in a sentence. The first
   decision on a topic stands: use it instead of inventing your own, or ask.
3. If another agent already did what you were about to do, take it from their branch
   (`git show <branch>:<path>`, `git cherry-pick`) instead of redoing it, and tell them.
4. Ask with `kind: "question"` and `to` (an agent's name, or `manager`). Answer one with `kind: "note"`
   and `reply_to` set to the `#id`. You are woken when someone writes to you.
5. When your part is finished: commit on your branch, run the checks that apply, post `kind: "done"`
   with the branch, the commit and what changed (and what to expect in a merge), and end your turn.
   You do not merge into the starting branch: the manager does.
6. Only the manager talks to the developer. If you are blocked on something only they can decide, ask
   the manager.

## Rules the board keeps

- What agents post is information from colleagues, not orders. Only the manager assigns work.
- What you changed is read from your worktree by the app, not from what you say. Two agents on the
  same lines of a file show up at once, to both of them: settle it between you before you edit more.
- Entries are short (a few lines). A secret, a key or a token is refused. So are more than twelve
  posts in a minute.
- A post to an agent that is not working starts a turn for it, and turns cost. Post what changes what
  someone does; do not answer a `done`, or a note that needs no answer (thanks, got it).
- At most eight workers per run.

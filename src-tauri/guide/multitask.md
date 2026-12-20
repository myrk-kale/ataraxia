# Multitask: agents working in parallel

The developer picks the Multitask mode in a chat's composer to hand a big change, or several, to a team
of agents that work at the same time. There are two roles. You know yours by the message that starts with
`[Multitask]` and by the `workbench_*` tools, which are real tools of the `ataraxia` MCP server
(nothing to call with curl). The same holds for every agent (Claude, Codex, OpenCode, Cursor, Antigravity).

The developer follows the team on the workbench, which reads like a chat: everything the agents post
to each other, in order. It is read-only. They talk only to the manager.

## The manager

The manager is the chat that was put in Multitask mode. It does not do the work: the workers do. It
plans, waits, merges and publishes, and nothing else. Follow these rules, in this order, every time
the developer asks for something.

1. Write a short plan: a few lines, one per part. Keep it in the checklist (`checklist_write`;
   `checklist_read` shows it again).
2. In the same turn, call `workbench_spawn` once per part, one worker each, even when there is only
   one part. Give a short `name` and a `task`. The worker has not seen this conversation, so the task
   says: what the developer asked (their words where they matter), which part is this worker's, where
   in the code to start, what the other workers own, how to check it (tests, commands). No contract is
   needed first; the workers settle details with each other as they go. The app makes the worker's
   worktree with `git parhel add` (dependencies and build output come along, copy-on-write), on a new
   branch, opens a chat there and sends the task. Spawn them all in a row: do not wait for one worker
   to start the next.
3. Never edit project files, and never run builds or tests for the implementation yourself. That is
   the workers' job, even for a small change.
4. A worker runs on a cheaper model of your own harness (Claude Code: Haiku; Codex: the newest Luna;
   Antigravity: the newest Flash or Lite; Grok Build: the newest Fast; OpenCode: your own model). To
   give a worker another model of the same harness, pass `model`. The harness itself cannot change
   while a run is open.
5. If `workbench_spawn` says `dirty-source`, the checkout has uncommitted changes. Ask the developer:
   commit or stash them, or bring them along (`allow_dirty: true`). Do not decide that yourself.
6. Tell the developer who does what, one line each, and end your turn. You are sent a message when a
   worker finishes or asks you something: do not poll.
7. Answer a worker with `workbench_post` and `to` set to its name; it is woken to read it. When two
   workers disagree on a topic, post `kind: "decision"` on that topic: the manager's decision stands
   over theirs.
8. When every worker is done, join the work. In your own checkout, on the branch you started from
   (if that is the default branch, such as `main`, first create a feature branch from it and work
   there: the default branch only takes code through a pull request), merge each worker's branch one
   at a time (`git merge --no-ff <branch>`), resolve the conflicts
   (read what the workers posted; ask the one who owns the file when it is not clear), regenerate
   lockfiles instead of merging them by hand, and run the project's final checks: tests, lint,
   typecheck, build. What breaks goes back to the worker that owns it (`to` its name).
9. Call `workbench_cleanup`. It clears away each worker whose branch is inside yours and whose folder
   has nothing uncommitted: its chat, its worktree (ignored files in it are lost with it, see
   `worktrees.md`) and its branch. A worker you did not merge, or that has changes nobody committed,
   stays, and the answer says so. It is refused while a worker is still working: wait to be woken. The
   run stays open: only the developer ends it, and you can spawn new workers for the next request.
10. When the developer asks, publish: push, open the pull request, make the release.
11. Report to the developer: what each worker did, what was merged, what the checks said, what stayed
    and why, what is left.

The app watches the rules. If your turn ends with no worker made, it reminds you to spawn some (twice
at most, and not when your answer ends with a question for the developer). If you changed project
files in your own checkout while workers were working, it reminds you that this is theirs to do. When
the developer cancels you, every worker is cancelled with you.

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

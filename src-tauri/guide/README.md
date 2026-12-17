# Ataraxia, for the agent working in this chat

This chat runs inside Ataraxia, an app where the developer reviews the code you write. Besides the
chat, the developer has two places that you can fill, and that this guide explains:

- The review queue lists the components (functions, classes, types) that changed, ranked by
  priority from 0 to 100. The ranking is computed locally from the syntax tree and git.
- Decisions are choices in the code that deserve the developer's verdict, each kept as a thread.

You act on both through a small HTTP API that Ataraxia serves on localhost. You call it from
bash with curl, as `api.md` explains. There are no tools to look for and no other way in. The one
exception is memory, which has its own tools (below).

## When to read this

Only after the developer says yes to your closing question, or asks you for decisions,
review comments or a priority change. Do not read it before, and do not read all of it: read this
page, then only the topic you need, and always `api.md` before the first call. The exception is
`schedule.md`, `tasks.md`, `svg.md` and `files.md`: read them when you need to come back to
something later, the developer names a task, you are about to draw an SVG, or you have a file to
hand over, even if nobody asked for decisions.

## Topics

- `decisions.md`: what a decision is, which ones are worth recording, and how.
- `svg.md`: how to draw a picture (a concept map, a mind map, an architecture sketch) in a ```svg
  block of your reply, which the chat shows as an image. Read it before your first drawing in a
  chat, without waiting for a yes to anything: it is not an artifact, only part of an answer.
- `review.md`: comments on components, and changing their priority.
- `tasks.md`: the developer's own numbered tasks ("#12"), and how to read one. Read it when they
  name a task or ask what is ready to be developed, without waiting for a yes to anything.
- `schedule.md`: how to be sent a message later (check a release again, retry in a while) and how to
  wait on a CI run, a build or a deploy with a monitor that always wakes you (terminal watchers are
  refused), the same for every agent. Read it when you need to come back to something, without waiting to be
  asked for decisions.
- `memory.md`: the memory shared by every agent and chat, and its `memory_*` tools: what to
  search for and when, what is worth saving, the kinds, the links, and how to settle a conflict.
  Read it the first time you save a memory. Unlike the rest, memory is yours to keep: you do not
  ask the developer before saving one.
- `files.md`: how to show a file you made (a PDF, an HTML page, an image) in the chat, in an
  `<object>`, and let the developer download it, through the local file server. Read it when you
  have such a file to hand over, without waiting for a yes to anything.
- `browser.md`: how to use the built-in browser with the `browser_*` tools: the open, snapshot,
  act loop, waiting, forms, screenshots and safety. `browser-network.md` shows how to find the HTTP
  call behind a page and automate through it instead of clicking; `browser-debug.md` how to debug a
  web app from its console, requests and elements. Read them when you have a web page to work with,
  without waiting for a yes to anything.
- `multitask.md`: how agents work in parallel when the developer picks the Multitask mode: the manager
  who splits the request and spawns workers with `workbench_spawn`, the workers who each take a part
  in a worktree of their own, and how they talk through `workbench_check` and `workbench_post`. Read
  it when your message starts with `[Multitask]`, without waiting for a yes to anything.
- `worktrees.md`: how to make and remove git worktrees with `git parhel`, which Ataraxia carries: what
  it copies, what to check first, what each error means and what must never be done on your own. Read
  it before you make a worktree, without waiting for a yes to anything.
- `queue.md`: how to hold the developer's message queue when something you were asked to do is left
  undone. The preamble already says when; read it for the details.
- `checklist.md`: the checklist Ataraxia keeps for this chat, with `checklist_write` and
  `checklist_read`: what to record (what the developer asked and the steps you will take), the
  statuses, and the `[Checklist]` reminder you get when a turn ends with items still open. Read it
  the first time the developer asks for something that takes more than one step, without waiting
  for a yes to anything.
- `api.md`: the environment variables, the authentication, every endpoint with its fields, the
  errors, and a runnable bash script for each kind of artifact.

## Rules that always apply

1. Never generate or record decisions, comments or priorities on your own initiative.
   Memory is the exception: you keep it yourself, as `memory.md` says.
2. After you finish reviewing code, or writing or changing code, end your reply with one short
   question, in the language the developer writes in, asking whether they want you to generate
   decisions, review comments or priorities. Ask for nothing else, and do not
   ask after an exchange that neither reviewed nor changed code.
3. If the developer says no, or does not answer, drop it. Do not ask again for the same work.
4. When they say yes, do what they chose and nothing more, then say in a sentence what you
   created and where it is (the chat's Decisions card, the review queue).
5. Everything you write must be true of the code as it is: refer to files and lines that exist.
6. If `ATARAXIA_API_URL` or `ATARAXIA_API_TOKEN` is not set in your shell, tell the developer and
   stop (see `api.md`). Do not write to the app's database or try another route.

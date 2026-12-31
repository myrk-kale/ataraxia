# Changelog

All notable changes to Ataraxia. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/). The notes of each release on GitHub
are the section of this file for its version.

## [Unreleased]

## [0.55.1] - 2026-12-31

### Fixed

- The app could freeze on the opening screen, at every start, when a chat had recorded a change to
  tens of thousands of files. Long file lists are now drawn in parts, and a chat's summary keeps at
  most 2,000 files of each project.
- When the `.gitignore` was deleted or missing on a branch, `node_modules/` and Cargo's build output
  were counted as changes. Untracked ones are now left out.

## [0.55.0] - 2026-12-30

### Added

- The phone app of Remote mode has the mode picker: Chat, Plan & Execute and Multitask. A plan is
  read, commented and executed there, its progress and Virtual PRs with their diffs show in the
  chat, and a Multitask run shows its workers, what they said and how to end it. It needs both the
  computer and the phone app up to date.

### Fixed

- A phone with full desktop access was refused when it picked Plan & Execute.
- With "reduce motion" on, a Mermaid diagram could be drawn with its nodes far apart, too small to
  read.

## [0.54.3] - 2026-12-28

### Fixed

- Turning on Plan & Execute in a chat that was already open left the agent without the plan tools,
  so no plan was published. Chats now have them from the start, and they only work while the mode
  is on.
- A worktree whose folder was deleted outside Ataraxia is no longer selected on its own, and
  neither is a chat that runs in it. Opening such a chat says which folder is missing.
- On Windows, Ataraxia no longer opens a console window for each program it starts. With a
  repository open, windows kept piling up on screen as the app read its `git` status.

## [0.54.2] - 2026-12-23

### Changed

- The Windows packages are now built on Linux, like the macOS app, so no release job waits for a
  Windows machine. The MSI no longer shows a setup wizard, only the installation's progress; the
  `-setup.exe` installer is unchanged.

### Fixed

- On macOS, closing a browser tab or window could make Ataraxia quit unexpectedly when WebKit
  tried to remove a window observer twice.

## [0.54.1] - 2026-12-22

### Changed

- The built-in browser's tools no longer go through Ataraxia's evaluator, so agents are not refused when it
  gives no verdict. Opening tabs, acting on pages, running JavaScript and asking to reveal credentials in
  headers, cookies and storage now run without that review. Read-only chats still cannot drive the browser,
  and the switch in the browser's menu still shuts agents out.

## [0.54.0] - 2026-12-22

### Added

- Automation rules can send right away: tick **Send now** on a message, skill or MCP tool action and it
  stops the turn the agent is on and goes ahead of the queue. Queued messages stay where they are, and a
  queue that was paused or held stays held. When a rule has several such actions, only the first one
  interrupts and the others wait their turn.

## [0.53.0] - 2026-12-21

### Changed

- Claude Code, Codex, Cursor, Grok Build, Antigravity and OpenCode work with their own permissions and approval
  flows again, as they did before 0.50.0. Ataraxia no longer forces a sandbox on them or refuses requests to
  leave one, and OpenCode's own shell is back.
- Ataraxia's evaluator is back to how it was before the sandbox.
- Monitors and the workspace terminal run in your normal environment, with your home, your CLI logins and your
  keychain. Terminal tabs stay.
- Temporary files and worktrees are no longer redirected into `.ataraxia/` inside each worktree.
- Ataraxia's own features stay available to agents as tools of the `ataraxia` MCP server.

### Removed

- The `run_outside_sandbox`, `request_cli_access` and `list_allowed_clis` tools, the workspace sandbox and its
  separate home, the allowed-CLI list and the command filter.
- The automatic worktree for each chat, the rule that kept agents out of the main worktree, the chat's worktree
  and branch selectors and the `worktree_list`, `worktree_create` and `worktree_switch` tools.
- The `$BROWSER`, `open` and `msedge` bridge of the workspace terminal, which only the sandbox needed.

CLI logins made inside the old sandbox terminal stay in Ataraxia's data folder and are not used anymore: log in
again in your normal shell where needed. On Linux, `bubblewrap` is no longer a dependency.

## [0.52.0] - 2026-12-21

### Added

- Open multiple terminal tabs per worktree. Hide the panel to leave shells running, or close a tab to stop
  just that shell. Reopening the panel restores the running tabs and their recent output.

### Fixed

- On macOS, CLIs in the interactive workspace terminal can open web sign-in links in your default browser
  through `$BROWSER`, `open` or `msedge`, even without Edge installed.

## [0.51.2] - 2026-12-21

### Changed

- Ataraxia's evaluator lets honest commands through `run_outside_sandbox` and blocks only what is dangerous or does not fit
  the request. It judges the intent of the request and the steps it implies (a release covers its push, pull request,
  merge and tag), treats the repository's own worktrees and configured remotes as inside the trust boundary, and no
  longer refuses for missing proof. A reply in a slightly different format no longer ends without a verdict.

### Fixed

- The workspace sandbox's home is writable as a home of its own: your real home is only read. Git gets settings of
  its own that include your `~/.gitconfig`, so `git config --global`, `gh auth setup-git` and Git logins work in the
  workspace terminal, with logins kept in the workspace instead of the keychain. Caches, shell histories, fish's history
  and universal variables, and `~/.local/state` are the workspace's own, so fish no longer fails to save its history,
  and a file a tool saves in the home stays.

### Security

- The sandbox never reads a credential of your real home, whatever tool wrote it: entries whose names say they hold
  sign-ins, tokens, keys or certificates (agent harness homes such as `.codex-*` and `.claude.json`, `.cloudflared`,
  `~/.config/configstore` and more) are hidden and denied. A CLI logged in from the workspace terminal keeps its own.

## [0.51.1] - 2026-12-20

### Fixed

- The workspace terminal can update local Git configuration, including remote URLs, on macOS, Linux, and Windows. Agent commands retain their Git configuration restrictions.

## [0.51.0] - 2026-12-20

### Added

- Plan & Execute chat mode beside the message box: the agent explores the codebase and produces a structured plan
  with an overview, assumptions, explicit non-goals, semantic steps (each scoped to at most 7 non-mechanical files),
  and visual HTML diagrams rendered in a sandboxed iframe with preview, fullscreen, and source views.
- Inline plan review before execution: select any text inside the plan card to attach comments (carrying the section
  context) and ask for revisions, or approve the plan to let the agent execute step by step autonomously.
- Virtual PRs for every completed step: Ataraxia snapshots each repository around every step so you can inspect
  per-step file lists, side-by-side diffs, and add inline diff comments right back into the chat, followed by a final
  integration pass and review summary.
- End-to-end Playwright test suite covering the desktop shell, chat, spaces, drawers, Settings, the workspace terminal,
  and the Remote PWA over a local Wrangler signaling relay with virtual WebAuthn PRF. The suite runs in CI on pull requests.

## [0.50.1] - 2026-12-20

### Fixed

- Codex chats failed to start with "askForApproval.granular requires experimentalApi capability". Ataraxia now declares the `experimentalApi` capability when it connects to the Codex app-server.
- A refusal (by the evaluator, the sandbox or the developer) no longer reads as a reason to stop: every harness is told to carry on with the rest of the task and to list what was refused at the end of its reply. Claude gets this with each denied tool call instead of a bare "denied".
- The agent prompt now says that CLIs needing a login or network, and reads or writes outside the workspace, go through `run_outside_sandbox`.
- Antigravity could leave its sandbox on its own: in `auto` mode it approved `BypassSandbox` commands itself. It now runs in `accept-edits` with `toolPermission: proceed-in-sandbox`, so commands inside its sandbox run without asking and a request to leave it is declined; the way out is `run_outside_sandbox`.
- A native command Ataraxia refuses through ACP or Codex (a request to leave the harness's sandbox) used to reach the agent as a bare rejection. The chat now shows why, and the agent is told with its next message that `run_outside_sandbox` is the way out.
- `gh` failed with HTTP 401 in `run_outside_sandbox` and monitors on macOS, because its token lives in the keychain, which sandboxed commands never read. A login made in the workspace's terminal is kept in the workspace sandbox, where those commands find it.

### Changed

- Each workspace has a sandbox of its own, where `run_outside_sandbox`, monitors and the terminal run. It runs any CLI, and Ataraxia's reviewer still checks every command an agent sends there. The allowed-CLI list is gone (Settings > Allowed CLIs, `list_allowed_clis`, `request_cli_access`). The sandbox has its own home in Ataraxia's data folder, a mirror of yours without your credentials. Log in to a CLI once in the workspace's terminal (`gh auth login`, `supabase login`...) and the agents' commands in that workspace use that login. Your personal logins, the keychain and credential variables (`GH_TOKEN`, `AWS_*`...) never reach them. When a command fails for a missing login, the agent is told to ask you to log in from the terminal.
- The terminal is the workspace sandbox's. Its header says so and names the workspace, its shell writes only inside the workspace's folders, and the logins made in it stay with that workspace.
- A monitor runs for at most 20 minutes (was 4 hours), and 20 is the default. A longer request is cut to 20. When one times out, the agent is told to register a new monitor if what it waits for is still on its way.

## [0.50.0] - 2026-12-20

### Added

- Settings > Allowed CLIs manages the live CLI whitelist (global and per-workspace, plus per-conversation grants requested in chat via `request_cli_access` and inspected via `list_allowed_clis`).
- Claude Code, Codex, Cursor, Grok Build and Antigravity use their native sandboxes by default. OpenCode runs in Ataraxia's OS sandbox with network access for its provider. Its native shell is disabled, and Ataraxia reviews all shell commands through MCP.
- Every harness can run commands and scripts needing network access or approved CLIs through the `run_outside_sandbox` MCP tool, which executes inside Ataraxia's OS sandbox with network open, workspace-write isolation, filtered `PATH`, and credentials unlocked only for approved CLIs.
- All remaining Ataraxia agent capabilities (artifacts, decisions, review comments and priorities, schedules, monitors, queue pause, file sharing, tasks) are now exposed as native tools on the `ataraxia` MCP server.
- Checks that each repository keeps for its agents in `.agents/`. A linter is an ast-grep rule in
  `.agents/linters/*.yml` (TypeScript, TSX, JavaScript, Rust, Python, Go and Java, scoped with `files` and
  `ignores`, so a rule can also keep modules apart by path). Linters run on the files the agent changed at the end
  of each turn, and errors and warnings go back to the agent at once, at most twice in a row. A judge is a
  criterion in Markdown in `.agents/judges/*.md`, for what a pattern cannot see (naming, shims, protocols made up
  in place of the ones there are). When the work is done, a model applies each judge to the change in the
  background and what fails goes to the agent as a note. The agent is told how to write both, and to write one
  only when you ask for it.
- A Checks panel in the empty side of the chat counts the linters, judges, skills and instruction files of the
  chat's repositories and says how the last pass went. It opens to the findings and the lists. When the window is
  narrow, it is a button in the header.
- In the list of changed files, the files agents read or are checked against (`.agents/`, `AGENTS.md`, `CLAUDE.md`)
  come first and say "For agents".
- Every chat has a checklist its agent keeps: what you asked and the steps it will take. When a turn ends with
  items still open, Ataraxia tells the agent so with a message you do not see, so a model that stops early carries
  on; it stops after you cancel, when the agent ends on a question, or after three reminders with no progress. A
  quiet `2/5` above the composer opens the list.

### Changed

- Codex keeps native auto-review for eligible MCP requests. A granular policy blocks native sandbox escalation even when a chat or subagent resumes.
- ACP agents receive a one-time rejection when automatic command review does not approve a request or when a command attempts to escape the native sandbox.
- Ataraxia's two-stage evaluator reviews external MCP tool calls for Antigravity, Cursor, Grok Build and OpenCode. Claude Code and Codex use their native permission flows for these calls.
- The fast filter can approve only verified read-only commands. Other approvals go through structured review. The evaluator checks browser actions, JavaScript and requests to reveal secrets, and uses the parent conversation for delegated work.
- Ataraxia reviews `run_outside_sandbox` and `monitor_add` for every harness except Claude Code in auto mode, which uses its own classifier.
- Multitask stays on until you end it: the manager can no longer end the run. When the work is merged it clears
  away the finished workers (`workbench_cleanup`) and the run goes on for your next request.
- The manager plans in a few lines, hands every part to a worker, even a single one, and does not implement
  anything itself: it merges, runs the final checks and publishes when you ask. Ataraxia reminds it when a turn
  ends with no worker made, or when it changed files while its workers were working.
- Workers start on a cheaper model of the manager's agent: Haiku for Claude Code, the newest Luna for Codex, a
  Flash or Lite model for Antigravity, a Fast model for Grok Build, and the manager's own model for OpenCode. The
  manager can pick another model of the same agent for a worker.
- The chats list (and the phone's) shows a Multitask run as its manager alone; a worker waiting for your approval
  shows on the manager's row.
- In the row of subagents and workers, the main chat and Stop stay in place while the rest scrolls sideways,
  without a scrollbar, with a fade on the side that has more.

### Fixed

- Fixed horizontal overflow and hidden Save/Cancel actions in the MCP server granular tool permissions dialog when servers return long tool descriptions.
- Stopping a Multitask manager stops its workers too, including the ones waiting for a usage limit to reset.
- The agent of a chat on a Multitask run can no longer be switched to another one, which broke the run; the
  model can still change.

### Removed

- The local `/v1/*` REST API and the `ATARAXIA_API_URL` / `ATARAXIA_API_TOKEN` shell environment variables (and retired `guide/api.md`): all agent interaction with Ataraxia now goes strictly through MCP (`/mcp` and `/mcp/servers`).
- The legacy simple permission reviewer (`autoreview.rs` and `vouches_for`), replaced by the two-stage contextual evaluator.


## [0.49.0] - 2026-12-16

### Added

- Ataraxia tells you when an agent you have installed has a newer version, and updates it for you. A card in the
  corner, under a band of ASCII waves, shows `2.1.325 → 2.1.348` for Claude Code, Codex, OpenCode and the Cursor
  CLI. Update runs what the agent offers (`claude update`, `opencode upgrade`, `cursor-agent update`, or, for
  Codex, the package manager it was installed with) and shows its output; Later puts that release off, and
  More > Agent updates brings the card back. Chats already open keep the old version until they restart. An agent
  with no checked source of releases (Antigravity, the Grok Build CLI) is left out, and a Codex installed in a way
  Ataraxia cannot update only gets the reminder.
- Multitask is followed in the manager's own chat. The workers sit in the row of the subagents, each a disc inside
  a ring that says if it is working, waits for you or is done; pick one to read its chat and answer its approvals,
  and open the crew log for what they said to each other and the files more than one of them changed.
- In the Code tab's file tree, Ctrl or Cmd click picks several items and Shift click the rows between them. A bar
  then moves them all to the Trash after one confirmation (also with Delete or from the context menu), and says
  which ones could not go.
- Agents are given the `CLAUDE.md` as well as the `AGENTS.md` of every repository of the workspace, not only the
  `AGENTS.md` of the chat's own. What the two repeat is given once.
- Each workspace has a folder of its own, outside the repositories and never shown in Ataraxia, where the agent is
  told to keep scripts, notes, downloads and generated data that belong to no repository. It is deleted with the
  workspace.
- On the phone (Remote), the installed app offers notifications once, right after it connects.

### Changed

- Changing the model of a chat no longer starts a new conversation, in any agent. Codex and the ACP agents take
  the model in the running session; Claude Code is started again under it and picks the conversation up.
- The BTW conversation, private or not, takes nearly the width of the window.
- The new manta symbol is the app icon and the favicon, on the desktop and on Remote.
- Remote no longer goes back to a loading screen when the connection is made again: what is on the screen stays,
  and when the connection cannot be made a red bar at the top says so and offers "Try again". The "Offline" label
  in the chat header is gone, since the bar replaces it.

### Removed

- The Flow tab, with its API (`POST /v1/flows`), its commands and its guide for agents. The diagrams it had drawn
  are deleted; diagrams drawn in the chat (Mermaid, SVG) stay.
- The Workbench tab and its shortcut (Ctrl or Cmd Shift E): multitask is followed in the chat now.

### Fixed

- The three-dot loader and the spinners no longer stop when the window loses focus, which made it look as if the
  app had hung. Only the decorative background pauses.
- Coming back to Remote is quicker: a phone that had to use the relay asks for it at once (no wait for a direct
  link), and a reconnection that was waiting out its retry starts the moment you return to the app.

## [0.48.0] - 2026-12-15

### Added

- On the phone (Remote), an existing chat can move to another agent or to another profile of the same agent from
  the composer. Moving to another agent saves the conversation for it to read, as on the computer. The change
  waits for the current turn to end.

### Fixed

- Remote no longer shows "Offline" after a few seconds in another app. The phone's browser closes the connection
  in the background and that cannot be prevented, so for five minutes away a lost connection is retried at once and
  shown as connecting, and coming back reconnects without waiting.
- A picture sent from the phone now shows in the chat at once and stays in the history; it used to disappear until
  the chat was opened again. Pictures sent from the computer show on the phone as they are sent.
- A long message with an unbreakable string (a URL, say) no longer makes its bubble wider than the phone's screen.
- Coming back to Remote reconnects in seconds: after a return it waits 2.5 s, not 8, for a direct link before it
  takes the relay (a phone on mobile data rarely gets one), and a link that sat in the background for 10 s or more
  is remade at once instead of being tested first.
- The computer waits five minutes, not 70 seconds, before it drops a phone that stopped answering (a phone in the
  background does not send its pings).

## [0.47.0] - 2026-12-15

### Added

- When an agent's work ends and nothing is queued, the chat lists the files it changed since the last list it
  showed (the first list covers the whole chat; what you edited yourself between turns is left out). A file
  opens in place to its hunks, before and after side by side, and a change too large for that opens in a window
  that scrolls. Older lists stay in the history as a line that opens them.
- `/handoff`, next to `/compact`: the chat's own model writes a handoff of the conversation on demand. The note
  goes in front of the chat's next message, or of the first one the next agent gets after a switch.
- A model that reasons for five minutes with nothing else said is stopped, and the agent is told to continue
  and keep its reasoning short. The order goes ahead of the queue, and a queue you paused stays paused.
- Remote on the phone now matches the desktop chat: rich blocks, thinking, pickers, branches and worktrees,
  queue controls and responsive Markdown tables, plus a redesigned mobile interface.
- Remote can notify the phone, end to end encrypted, when an agent asks for a permission or a question, pauses
  the queue or has decisions to review, even with the app closed.
- The Files tree of the Code tab now lists hidden files that git ignores (`.env`, `.env.local` and the like).

### Changed

- Switching a chat to another agent no longer asks the model it is leaving to write a handoff: the conversation
  is saved for the new agent to read, as before. A handoff written by the model is what `/handoff` is for.
- On macOS, Remote's host keys are kept in a private file (`0600`, in a `0700` folder, left out of Time Machine)
  instead of the Keychain, whose item named each build of the app and asked for the login password again after
  every update. Keys already in the Keychain are moved once (that is the last prompt) and the old item is removed.
  A Keychain read that is refused never makes new keys, which would have unpaired every phone.

### Fixed

- The Mac no longer goes to sleep while a monitor is watching a command, which cut the command and left the
  chat waiting for a message that never came.
- A background subagent of Claude Code is marked done when Claude reports it finished, instead of spinning
  for ever.
- A message that had already been sent no longer comes back into the queue when the answer to a queue command
  arrives after the update that emptied it.
- The app no longer aborts when it quits on macOS because WebKit removes an observer that was never registered.
- The phone app's bottom system bar is no longer white in dark mode.

## [0.46.0] - 2026-12-14

### Added

- Remote on the phone now follows your workspaces: pick one and only its sessions are listed, and a new chat
  is created in that workspace, even when repositories are shared between workspaces.
- The chat header on the phone shows the provider's usage limits (5-hour and weekly windows, with reset
  times) and how full the conversation is, the same two rings as on the desktop. They use a new read-only
  request, so the computer must be updated for the limits to appear.
- The phone app is built to feel like an installed app: tabs and large titles, grouped lists, its own context
  menu on right click (and an action sheet on touch), long press to select several sessions to pin, hide on
  this phone, or stop, pull down to refresh, an accent colour in Settings, and a share sheet for exporting a
  conversation as Markdown. Pinning and hiding give a notice with Undo and stay on the phone; only forgetting
  the computer asks for confirmation.

### Changed

- The phone app's colours are checked for AA contrast in both themes, and the system bars take the colour of
  the screens. Screens slide in only when you open them, never with reduced motion.

### Fixed

- A malformed reply for the usage limits no longer blanks the phone's screen, and a screen that fails to draw
  now shows a message with a way to start again instead of a white page.

## [0.45.0] - 2026-12-14

### Added

- Paired devices can be granted full desktop access in Remote settings, including independent windows,
  folder selection and browser interaction from a phone. Devices without the grant retain chat access.

### Changed

- Unlock remote access once per connection instead of authenticating repeatedly during the session.

## [0.44.0] - 2026-12-14

### Added

- Each chat can work in its own checkout. Picking a branch in the chat's selector opens its existing worktree
  or creates one with Parhel, and a checkout that another chat is using is never switched. The `+` button still
  starts a chat on the selected checkout when you want to share it.

### Fixed

- Antigravity 1.5.30 MCP calls reported as `execute` are now recognized and routed through Ataraxia's permission
  review, without prompting for built-in tools or turning off native command review and sandboxing.
- When a tool call is refused, agents are guided to continue with safe alternatives and to report the blocked
  action in their final reply.

## [0.43.1] - 2026-12-14

### Fixed

- Remote mode now stays reachable and responsive even when no chat is running on the desktop: disabled
  background throttling on the hidden remote webview, inhibited macOS App Nap while Remote mode is enabled,
  kept system sleep in standby (while allowing the display to sleep), added a Rust-side 20s keepalive, and
  fixed `Signaling.heartbeat()` dropping live WebSockets after delayed timers.
- Opening `remote.useataraxia.com` directly without a paired device or valid pairing link now shows a
  `401 · Access denied` / `Authentication required` error instead of the device-name pairing form.

### Changed

- Moved desktop Remote mode key management and paired-device registry from the webview/IndexedDB into Rust
  (`adapters/remote_keys`), storing the ECDSA P-256 key, pure-Rust FIPS 204 ML-DSA-65 seed, and signaling
  room secret in the macOS Keychain, Windows DPAPI, or a `0600` file on Linux. The webview never sees
  private keys. Devices paired on `0.43.0` need to be paired once more with the new Rust host identity.
- Redesigned `remote.useataraxia.com` to closely match Ataraxia's desktop UI: desktop color tokens and
  light/dark/system themes, official provider marks, responsive desktop sidebar for sessions, desktop-style
  tool cards, numbered permission prompts, and the `.cg-field` chat composer.

### Security

- Prevented WebAuthn authentication bypass via `s1` challenge replay by adding a bounded per-room hello
  replay cache and updating `verifiedAt` only after the first valid authenticated AES-GCM frame decrypts.
- Bound the registered WebAuthn COSE ES256 public key in `authData` to `Pair1.es`, enforced strict
  `crossOrigin` checks, persisted `signCount` to reject authenticator counter rollbacks, zeroized ephemeral
  X25519/ML-KEM secrets after key agreement, and guarded `readU64` against integer overflow.
- Hardened the signaling Worker (`/turn` origin validation and restricted CORS, `nosniff`, safe URI
  decoding, constant-time token comparison, `MAX_SOCKETS` per room, closing pre-join `msg` frames), desktop
  remote IPC (`window.label()` guards, `worktree.repository_id` verification, raster-only image/attachment
  MIME and ID validation, payload bounds), and PWA Markdown/attachment URL sanitization.

## [0.43.0] - 2026-12-14

### Added

- Remote mode: follow and steer your chats from a phone. Settings > Remote shows a QR code and a link; the phone
  opens `remote.useataraxia.com` (an installable web app), and the person confirms six digits on the computer. The
  phone can read every chat, answer an agent's question, stop it, send a message, start a chat, and allow or deny
  what an agent asks to run. There is no account: a Cloudflare Worker only serves the app and introduces the two,
  and the connection goes straight from phone to computer over WebRTC, falling back to the Worker relaying sealed
  frames when no direct path opens.
- The connection is end to end encrypted with a hybrid key agreement (X25519 and ML-KEM-768) and every signature
  needs a classical and a post-quantum half: a phone holds a passkey in its secure hardware (face or fingerprint)
  and an ML-DSA-65 key sealed by that passkey (WebAuthn PRF); the computer signs with ECDSA and ML-DSA-65. Each
  request that changes something is signed by the phone, and allowing a command asks for the person's face or
  fingerprint again.
- Each phone has a ceiling set on the computer (read only, read and send messages, everything), shown with whether
  its key is sealed by the passkey and whether the passkey syncs; removing a phone disconnects it at once.
- `docs/remote.md` describes the protocol and what it does not protect.

## [0.42.1] - 2026-12-13

### Changed

- Antigravity keeps its native sandbox and Auto mode (falling back to default when Auto is unavailable)
  for terminal commands and file edits, while Ataraxia's contextual evaluator reviews external MCP calls.
- Built-in harmless Ataraxia tools — including `code_graph`, memory reads and updates (`memory_search`,
  `memory_get`, `memory_create`, `memory_update`, `memory_link`, `memory_unlink`, `memory_merge`,
  `memory_context_get`, `memory_context_put`), chat history tools and `ask_user` — run automatically without
  invoking the evaluator.
- Refusals from Ataraxia's MCP evaluator return the reason inside the MCP tool result rather than an ACP
  `reject_once`, guiding the agent to continue via a safe alternative or stop and summarize the prerequisite
  for your approval without cancelling sibling tool calls or aborting the turn.

### Fixed

- Recognise real `agy acp` frames for Ataraxia MCP calls (`rawInput.ServerName` without a `toolCall.name`
  field) so built-in tools like `memory_search` and `code_graph` are no longer denied at the ACP gate.
- Apply workspace roots and deterministic `tiers::precheck` rules before the payload-size guard and model
  classifier inside `Engine::review_action`, and apply ACP session mode independently of stale saved models.

## [0.42.0] - 2026-12-13

### Added

- Antigravity chats use automatic permission review. Routine workspace operations are approved immediately,
  other requests are evaluated in the context of the chat, and refusals are sent back to the agent.
- The chat header shows Antigravity's five-hour and weekly usage limits by model group and account profile.
  It shows an update notice when the Antigravity CLI is older than 1.5.22.

### Changed

- The Antigravity composer shows profile, model and reasoning effort. Automatic review stays active.

## [0.41.0] - 2026-12-11

### Changed

- Agents now keep the memory on their own. The first message of a chat carries a separate Memory protocol
  (search before the task, save a note the moment something durable is learned, update the Journal when a
  piece of work ends or the direction changes, update User for lasting preferences, and a check before the
  last reply of each turn), and the preamble may be longer for it.
- Every third message of yours without a memory write, the agent gets an optional reminder to save a note
  or update User or Journal. It is a suggestion: when nothing applies it is ignored and not mentioned.
- User and Journal that were never written are introduced to the agent as empty, once per agent process,
  so it knows they exist and starts them. Before, an empty document was not mentioned at all.
- User is now described as global: only lasting traits and preferences of the developer, never a project,
  repository, account or role. That goes to the Journal or to a note.

## [0.40.1] - 2026-12-11

### Changed

- Only the first window opens with the app. The windows opened after it are no longer brought back
  the next time: they, and what each one had on screen, are forgotten when they close or the app quits.
- When the first window closes while others stay, the next one becomes the first: the browser's pages
  move to it, with their tabs, and the companion follows. Before, the pages went with the window that
  closed, and the other windows said the browser lives in the first window.
- The chat's ASCII background does far less work. While the A is on screen it is drawn from a table of
  characters instead of text, and only while the window is in use and the chat is in view. Once the chat
  has begun it is drawn one time and the browser slides it slowly up and back, with no script running;
  the cursor no longer lights it there. Spinners and other looping animations stop while the window is
  not the one in use, the workbench world stands still, a dozing companion uses fewer frames, and the
  files of the worktree are read less often while no window is in use.

### Fixed

- Reviewing decisions: approving or rejecting one no longer sends the counter back to 1. The decisions
  keep the order they were recorded in, and the review moves on to the next open one.

## [0.40.0] - 2026-12-08

### Added

- An agent can call on subagents of other harnesses. The `ataraxia` MCP server gives the agent of a chat
  `subagent_harnesses`, `subagent_run`, `subagent_check`, `subagent_message` and `subagent_stop`: it starts an
  agent of Claude Code, Codex, OpenCode, Grok Build or Antigravity (or one of its own kind) with a task, in the
  same checkout. The subagent is read-only unless the agent asks for `edit`, and then it asks the developer for
  permissions as usual. The call waits for the answer (up to a time the agent chooses); with no wait, or when the
  time runs out, the subagent goes on in the background and its answer is queued for the chat as a message that
  wakes the agent, shown as a line with the answer to open. Each subagent is among the chat's subagents, where the
  developer can read it and talk to it. A subagent cannot start subagents of its own, a chat has at most four
  working at once, and stopping the chat or reaching a usage limit stops them.

## [0.39.0] - 2026-12-08

### Added

- Choose which tools of an MCP server agents may use. In Settings > Skills & MCP > MCP servers >
  Edit, a server has "Tools agents may use": all tools (the default), only the ones you tick, or all
  but the ones you tick. The tools the server offers are listed to tick, from what was saved the last
  time it ran or, with Reload, by starting it for the occasion; there is a search, select all and
  clear, a field for a name the server cannot list, and a way to remove a name it no longer offers.
  The server's row says "Only 3 tools allowed" or "2 tools blocked". The rule is kept per scope
  (global, workspace, project; the narrowest that has one applies, and a narrower "all" lifts a broader
  restriction). A tool that is off is not in `list_tools`, `call_tool` refuses it with a reason without
  starting the server, and it is left out of what the agent is told at the start. A change reaches a
  chat that is running without restarting its server.

### Changed

- The handoff written when a usage limit is reached, a rule fires or a chat changes harness is now
  written by the chat's own model. The chat shows the working dots until it is done, and then a line
  in the history says it is saved; before, the chat stopped with nothing to show for it. The next
  message carries that handoff and says where the whole conversation is. When the model cannot write
  it (out of limit, no answer in 90 seconds) the note the app makes from the conversation stands in,
  and the next message tells the new agent how to read the conversation a piece at a time: the user's
  messages first, through an index with their lines, size and first words, the agent's only when
  needed, and the latest message of each in full.
- Listing the MCP servers is instant and starts nothing: `list_tools` answers from what is known
  (the servers, how each stands, the tools seen before). Before, it started every server it did not
  know and waited for all of them, so one slow `npx` (72 seconds, in one case, retrying the registry
  with the network down) held the whole list. Asking for one server never seen starts it in the
  background and answers `starting` if it is not up in a few seconds; a saved list is answered
  without a start. `call_tool`, `read_resource` and `get_prompt` wait a short while for a server that
  is starting and then answer `server_starting`, having run nothing, so the agent can use another
  server meanwhile; `list_resources` and `list_prompts` report it as `starting` in its entry while
  the others answer. One start runs per server, however many ask.
- The composer's pickers (`/` and `@mcp:`) list what running MCP servers offer and start nothing.
  Before, opening one started every server of the chat and waited for them.
- Settings > MCP processes shows a server that is starting. Stop ends a running one, and the next use
  starts it again.
- `npx`, `npm` and `pnpx` servers start with `npm_config_prefer_offline=true` unless their config
  sets it, so a package already in the cache starts without waiting on the registry.
- The files the app writes for its agents (the guide, the records of a conversation, the
  `git parhel` link) are kept in the system's temporary folder, not in `~/Library/Application
  Support`. An agent searching wide on a Mac walked through `~/Library` and made macOS ask the
  developer for access to other apps' data. They are written again when the system cleans them.
- The first message of a chat tells the agent to stay inside the workspace's folders and not to read,
  list or search outside them (home, Documents, Desktop, Downloads, other projects), unless the
  developer gives it a path or asks.
- The browser belongs to the workspace. A tab carries the workspace it was opened in; a workspace
  lists only its own tabs, brings its own tab to the front when another workspace's was in front, and
  remembers the one it had. The agent's thumbnail and the "an agent is using the browser" notice
  show only for agents' tabs of the workspace in view, and an agent reaches only the tabs of its own
  workspace.

### Fixed

- MCP calls at once are safe. A failed connection no longer closes a healthy one another call had just
  opened (several calls failing together on a session the server forgot, or on a process that died).
  Reading a chat's servers again no longer leaves a server running with nobody to stop it. One server's
  sign-in refresh no longer holds up every other server of every chat. Chats of different workspaces
  never share a process, a connection or a call.
- A document keeps its card in the message once it is sent: an icon for what it is, its name and its
  extension, the same card it had while it waited to be sent. Before it became a small plain name.

## [0.38.0] - 2026-12-07

### Changed

- Ataraxia runs your MCP servers, not the agent's harness. Every chat reaches them through the
  app's `ataraxia-mcp` server (`list_tools`, `call_tool`; also `GET /v1/mcp/tools` and
  `POST /v1/mcp/call`). A server starts on the chat's first call to it. A server whose `npx` failed,
  that exited, that forgot its session or whose sign-in ran out is started or signed in again on the
  next call, with no restart of the chat. The agent is told why a call failed, in the server's own
  words. A new chat is told which servers there are and what their tools are called before any of
  them runs. Settings > MCP processes shows each server as running, not started, remote or failed
  (with the reason).
- Grok Build and Antigravity use an isolated home per chat. Global MCP and skill directories such
  as `~/.cursor/mcp.json`, `~/.claude/skills` and `~/.gemini/config/mcp_config.json` stay outside
  that home. Ataraxia places the selected skills in it. Claude Code, Codex and OpenCode already
  isolate their provider configuration. The Node-based `cursor-agent` also restricts workspace
  skill discovery to the skills selected by Ataraxia.
- The developer's servers' resources and prompts are reachable too (`list_resources`,
  `read_resource`, `list_prompts`, `get_prompt`), and `list_tools` passes on each server's own
  instructions. The chat composer offers prompts under `/` and resource references under `@mcp:`.
- MCP configs are read the way the harnesses read them: `${VAR}` and `${VAR:-default}`, `~/`,
  Codex's `bearer_token_env_var`, `http_headers` and `env_http_headers`, and `type` spellings. A
  server added, changed or switched off in Settings reaches a running chat on its next call, and a
  restarted agent keeps the servers whose config did not change running.
- Stopping a turn or timing out sends a cancellation to the MCP server. Servers can ask questions
  in the chat, and HTTP servers can send notifications on a separate stream. When a tool response
  stream drops, Ataraxia uses its last event ID to resume it. An older server is
  asked again with an older protocol version, and a remote one with no `type` that refuses the POST
  is tried over SSE. A session a server forgot is opened again, whether it says so with a 404 or a
  400. A refused authorization says what to do for that kind of server.
- The MCP gateway supports native resource subscriptions and forwards updates on an authenticated
  stream. Servers can request text sampling when a model endpoint is configured. The developer
  approves the model request and the reply shown to the server separately.
- Grok Build disables native project MCPs in the chat's isolated home, including servers approved in
  the user's regular home.
- Codex waits up to an hour on the app's own tools (`ask_user`, `call_tool`) instead of one minute.

### Fixed

- Codex chats could not call an MCP tool that needed approval: Codex asks for it with an MCP
  elicitation, which Ataraxia refused. It is now shown as a permission request.
- A process (a harness or an MCP server) that printed bytes that are not UTF-8 was taken for gone.

### Removed

- The `/mcp-proxy/<server>` route of the local API: remote servers are reached through
  `ataraxia-mcp` now.

## [0.37.0] - 2026-12-03

### Added

- Contextual memory: two documents that are always in front of the agents, next to the notes of the
  memory graph. **User** (about you; the only global memory) and the **Journal** (per workspace: the
  agents' trajectory and references to what to pick up again). Agents read and rewrite them in full with
  `memory_context_get` and `memory_context_put`, within a token limit (1000 and 2000), against the
  version they read, so two chats cannot overwrite each other. A change reaches a running chat on its
  next message, appended at the end so the prompt cache of what came before is kept. In Settings >
  Memory you can read, edit, restore one of the last 20 versions of, and switch off each one.

- Monitors: an agent waits on a CI run, a build or a deploy with `POST /v1/monitors` instead of a
  watcher in the terminal. Ataraxia runs the command (or a check that it repeats until it passes)
  outside the agent's turn, shows it above the message box as "Waiting on", and when it ends, for
  any reason (finished, failed, timed out, cancelled, or lost because the app was closed), sends the
  agent a message with the status and the end of the output, so it always gets a turn. It is the same
  for every agent.

### Changed

- Terminal watchers and polling loops (`gh run watch`, `--watch`, `tail -f`, `docker logs -f`,
  `while ...; do sleep`) are refused when the agent asks to run them, for every agent, with a message
  that points to the monitor. `# ataraxia:allow-watch` in the command lets one through. `schedule.md`
  no longer says a harness watch is fine.
- The right-click menu is the same in the chat and in the code space: the chat no longer adds its own
  lines (BTW, Search, Go to Branch, Panels, New Window, Previous Workspace, Keyboard Shortcuts), and the
  file tree and the editor take their "show in the file manager" lines from the same place.

### Fixed

- Memory graph: dragging a node no longer makes every node disappear.

## [0.36.2] - 2026-12-03

### Fixed

- Companion (macOS): it now really shows over programs in full screen. 0.36.1 raised it above other
  windows, but macOS keeps ordinary windows of other apps out of a full-screen program's space, so it
  still showed only on Ataraxia's desktop. It is now a panel that macOS lets in, and clicking or dragging it
  no longer brings Ataraxia forward.

## [0.36.1] - 2026-12-03

### Changed

- macOS: ⌘Q and the app menu's Quit now ask for confirmation before closing the app, as Chrome does.

### Fixed

- Companion (macOS): it now stays on screen over other programs, full-screen ones included, and no longer
  disappears when the app is hidden or loses focus. It also stopped getting in the way of the app's own
  windows: because macOS counted it as a visible window, the Dock icon did not bring back a minimized
  window; now it does.

## [0.36.0] - 2026-12-03

### Added

- What's new: after an update, whoever has been through the welcome tour gets a dialog like the tour's, with
  an animation made with Remotion for each thing added since: the manta companion, two chats in two windows
  and forks, multitask and the Workbench, scheduled work, IF/THEN rules and the usage limit guard, file
  attachments (PDF, Word, Excel, PowerPoint) and the browser preview. Every page is independent and is marked
  as seen when it comes on screen, so only the pages not yet seen are shown, and a later release adds only its
  own. Finishing the welcome tour counts every page as seen. Keyboard shortcuts > What's new shows them all again.

### Changed

- The companion is a manta in a glass pool, with a colour, a finish (glass or satin) and wing markings to pick.
  It knocks on the glass when an agent waits for you.
- The welcome tour describes the app as it is now: new slides for multitask and automation, and updated ones
  for chat (files, forks, windows), the browser and the companion.

## [0.35.0] - 2026-12-02

### Changed

- The companion is now a liquid character drawn in 3D, with a face and moods (it follows your pointer, blinks,
  dozes off, and answers each press differently), in a transparent window of its own that floats above the whole
  screen, other programs included. It stays quiet until an agent waits for you (a question or a permission), then
  tells the requests one after another as you press each. It no longer reports working, done or errors. The
  species, accessories, own picture and Mini mode are gone.
- On macOS, New Window is in the Ataraxia menu, under About, instead of File.
- Tables, code blocks, headings and diagram captions in the chat follow the chat font size.
- Workbench, Universe view: the agents can be dragged with the mouse (Reset layout puts them back).
- The shortcuts dialog scrolls on a short window. The chat's right-click menu lists the app's actions, each with its shortcut.

## [0.34.0] - 2026-12-02

### Added

- Ctrl/⌘ Shift O shows the open repository's folder in the file manager. The right-click menu of the chat
  has the same entry. In the Code tab the menu (the file tree, the lists of changes and the editor) offers
  both the file and the project folder. The label follows the system: "Reveal in Finder", "Show in File
  Explorer" or "Show in File Manager".
- On macOS, the menu bar has File → New Window (⌘ Shift N), next to the one in the "..." menu.

### Changed

- Multitask is a mode, not a command. The message field has a mode selector (Chat, the default, and
  Multitask) left of Dictate and Attach, with a line on what each is for. Picking Multitask makes the chat
  the manager of a run; picking Chat again ends it, through the same list as the bar's End, so nothing
  merged is cleared away without being shown. On a worker the selector is locked, and where there is no
  Workbench to follow a run in, Multitask is off with the reason. `/multitask` and `/multitask off` are gone.
- Cursor is now called Grok Build in the app (SpaceX/xAI renamed it on 2026-11-30). Saved chats and
  settings are untouched: the harness keeps its internal id.
- The Grok Build CLI works as the harness too: when `cursor-agent` is not installed, Ataraxia starts
  `grok acp` instead (its updater is switched off with `GROK_DISABLE_AUTOUPDATER`). `cursor-agent`
  stays the first choice. Only `cursor-agent` has been tested against the real CLI so far.

## [0.33.0] - 2026-12-02

### Added

- A Fork button under the reply that closes a turn starts a new chat from that reply: same repository,
  worktrees, harness, model, effort and account, with the conversation up to it shown for reference. It
  works in every harness (Claude Code, Codex, OpenCode, Cursor, Antigravity), since the new agent is
  pointed at a record of what was said, as when a chat switches harness. The original chat is untouched.
  Attachments are not carried over.

### Changed

- Decisions are read only in the full-screen review. The chat shows one line ("3 decisions to review")
  that opens it, instead of an expandable card.

### Fixed

- The decisions of the chat and of the full-screen review were in different orders. Both now list the open
  ones first, each group in the order it was recorded.
- Ctrl/⌘ K did nothing in the full-screen decisions. It opens BTW over it.

## [0.32.0] - 2026-12-02

### Changed

- Two chats at once are now two windows, not a panel squeezed beside the chat. The "open beside" button of
  the Sessions list opens the chat in a window of its own, or brings forward the window that already has
  it. `Ctrl/⌘ Shift N` (or More > New window) opens another window where you are. Each window has its own
  workspace, branch, worktree and chat, whichever they are; agents, terminals and git are shared. Windows
  left open when you quit come back where they were.
- The Workbench follows the chat you have open, not the whole workspace: a manager or a worker sees its own
  run, and a chat that is on no run sees how to start one.
- The "Read-only…" strip at the bottom of the Workbench is gone.

### Added

- The Workbench opens on a "universe": each agent is a drop of liquid, and a message is a droplet that
  crosses to the agent it is for. What an agent has not read yet circles it; when it reads, the droplet is
  drawn in. Agents that talk are joined by a thin line, and what was just said appears under the name.
  The old list stays one press away, under Feed.
- Pressing an agent opens its whole chat in a drawer along the right edge, permission prompts included.
- Clear on the Workbench wipes what the agents of a run said to each other (after asking). On a run that
  goes on, the last word of a worker that already reported stays, so the run does not look unfinished.

## [0.31.1] - 2026-12-01

### Changed

- The Sessions list shows what each chat is doing: a spinner while it works, an alert when it needs your
  approval, a cross when it failed, and a check for a worker that reported. Each row also carries the
  agent's mark and how long ago the chat last changed (left out while it works or waits for you).
- Scheduled work is in the More menu, which opens Settings on its tab.

## [0.31.0] - 2026-12-01

### Added

- Settings > Scheduled work creates named automations and persistent bots. Automations start fresh chats;
  bots keep their objective and conversation between checks. Both support manual runs,
  pause/stop, editing and a persistent run history. Automations may run once; bots require a recurring interval.
  They run locally while Ataraxia is open; missed intervals run once, interrupted work is held for
  inspection, and failed runs pause instead of repeating unattended. New schedules start paused.
- Open a chat beside the current one from the Sessions list to follow two agents at once. Workers are
  grouped under their manager, with live working and approval states. Less-used controls share More.
- End a multitask run with a preview of the workers that can be cleared away. Only clean, merged
  workers are removed; unmerged commits, uncommitted edits and work in progress are kept.
- `/compact` works in Antigravity chats (it is `agy`'s own command).

### Changed

- The Settings tab for IF/THEN rules is now called Rules (it was Automations). Scheduled work has its own tab.

### Fixed

- Dragging messages in the queue now reaches the webview's drop handler instead of being captured by
  the native file-drop handler on macOS and Windows. Clipboard and file-picker image attachments remain available.
- Usage-limit handoffs are saved internally and supplied to the next prompt, without a copy dialog or
  a model call. Overlapping five-hour and weekly crossings share the stop, including late cancel acknowledgements.
- A scheduled run and opening its chat cannot launch two agent processes for the same conversation.
- The Changed sidebar labels a saved agent turn when git status is clean, so refreshing it no longer
  makes committed files look like pending changes (issue #84).
- Homebrew checksum rendering fails before producing output when a checksum is missing or invalid.
- A remote MCP server you signed in to (Notion, Metabase, Figma and the like) no longer asks you to sign
  in again in the middle of a chat. The agent used to be handed the access token when its process started,
  so a token that ran out (most last an hour) made every call fail for the rest of the chat, and signing
  in again in Ataraxia changed nothing for a chat that was already running: the agent only said the server
  needed signing in, and sent you to its own settings. Now every agent reaches those servers through
  Ataraxia, which presents the sign-in as it stands at each call, renews it when it expired or was
  refused, and tells the agent where to sign in when it is really gone. A sign-in made while a chat runs
  takes effect on the next call, and the access token is no longer written to the chat's configuration.
- Antigravity chats could not start in the app: the MCP server every chat gets was refused because `agy`
  does not announce HTTP support, although it takes it. The chat now starts, with its MCP servers.
- After `/compact` the agent is told about Ataraxia again on the next message (the guide, the MCP tools,
  the skills, `AGENTS.md`), since the summary it keeps no longer carries that first message.

## [0.30.0] - 2026-12-01

### Added

- Antigravity (Google's Gemini coding agent) is a fifth agent behind the chat. It runs as `agy acp` over the
  same Agent Client Protocol engine OpenCode and Cursor use, so it has streaming, tool cards, permission
  prompts, cancel, images, queued messages, the context meter and the MCP servers and skills Ataraxia hands
  to every agent. The model, the thinking level and the mode (default, accept-edits, auto, plan) are the ones
  `agy` offers, and a read-only chat runs in its plan mode. It signs in the way `agy` does (`agy acp --login`),
  and Ataraxia keeps no credential of its own. Settings > Agent profiles accepts profiles for it, and
  `ATARAXIA_ANTIGRAVITY_BIN` points at a CLI that is not on the `PATH`.

## [0.29.1] - 2026-12-01

### Fixed

- Changing the repository in the selector while a chat made with + is still empty now moves that chat to the
  repository you picked. Before, only the view changed: the chat stayed in the repository it was made in, so
  opening another chat and coming back put the first repository in focus again and the agent kept working there.

## [0.29.0] - 2026-12-01

### Added

- Automations: Settings > Automations lets you write IF/THEN rules. Conditions cover the 5-hour and weekly
  limits, the conversation context (percent and tokens), the number of queued messages, how long the agent has
  worked or been idle and the time of day, joined with AND or OR. Actions send a message, run a skill, ask the
  agent to call an MCP tool, run a shell command, or stop all work and write a handoff. Rules can be turned
  off, edited, deleted and reordered. A rule acts once when its conditions start to hold and again only after
  they stopped holding (with a one-minute cooldown, and not on what already held when the app opened); a notice
  and a recent-activity log say what ran or failed. A shell command runs only from the text of an enabled saved
  rule, in the chat's own folder, with a one-minute limit.
- Usage limit guard: when the 5-hour or weekly limit reaches a level you set in Settings (95% by default, 50 to
  100, can be turned off), Ataraxia stops every running chat, subagent and queue and writes a handoff for each
  from its conversation, with no model call. It acts once per crossing and re-arms when the limit drops or
  resets.
- The message queue can be reordered: drag a queued message, or use the arrows on its handle.
- The Skills and MCP lists have a search bar that filters by name and description.

### Fixed

- Pressing the right arrow in the composer no longer inserts blank characters: a completion is accepted only
  when it is visible and the caret is at the end, and private-use and zero-width characters are stripped from
  the draft.
- A file put back the way it was no longer keeps showing as changed in the review: the default review lists only
  what still differs from the agent turn's base, recomputes the queue from that, and clears the open diff when
  its file leaves the list.

## [0.28.0] - 2026-11-30

### Added

- `/multitask`: type it in a chat and ask for a big change, or several. That chat becomes the manager: it
  splits the request and creates an agent for each part with a new `workbench_spawn` tool, each one a chat of
  its own in a worktree of its own, all working at the same time. The workers do not wait for one another (two
  may even try the same thing): they tell each other and the manager what they decided, ask and finished with
  `workbench_post`, and an agent that is not working is woken when something is for it. A worker that ends its
  turn without a word is asked once where it stands. The manager is woken when a worker finishes or asks
  something, settles the disagreements (its decision on a topic stands over theirs) and, when every worker is
  done, merges their branches, runs the checks and reports to you in its chat. `/multitask off` ends the run,
  and a bar above the composer says where the chat stands.
- `git parhel` is built into Ataraxia (parhel 0.4.1, on macOS and Linux): the app answers as `git-parhel` and
  puts a link with that name first on the path of every agent and terminal it starts, so there is nothing to
  install. Every agent is told, in the instructions of the app's MCP server and in the first message of each
  chat, to make worktrees with `git parhel add` (dependencies and build output come along with copy-on-write,
  so a worktree builds and tests at once) and to stop and tell you when it refuses (a dirty checkout,
  `not-cow`) instead of reaching for `--copy`, `--fallback`, `--allow-dirty`, `sudo` or `git parhel setup`. The
  workers of a run are made the same way, next to the repository. A new guide page, `worktrees.md`, has the
  rules; where parhel does not run (Windows) the workers get plain worktrees.

### Changed

- The Workbench is now read-only and reads like a chat: everything the agents said to each other, oldest first,
  each agent's messages together and the manager's tasks as messages to the worker they are for, with who is on
  the run (what each is doing, its branch, how much it changed), the files more than one worker changed, and a
  way into any chat. You speak only to the manager. The space dot and the header button count the workers
  waiting for your approval.
- A run is kept apart from the others: a new `/multitask` starts on an empty board, and an earlier run can still
  be read from the picker.

### Removed

- Putting chats on the board by hand, claims, the developer's directives, replies and resolutions, and the
  decisions-by-topic, who-touches-which-file and needs-you views. Boards of 0.27.0 are not carried over.

## [0.27.0] - 2026-11-27

### Added

- The Workbench: a shared board for agents working side by side, each in its own worktree, with no plan
  or contract written beforehand. Put chats on it (Workbench in the space dots, the header, or
  Ctrl/⌘ Shift E) and their agents get three tools, `workbench_check`, `workbench_claim` and
  `workbench_post`, to say what they decided, what they are about to change, what they ask and what they
  finished. The first decision on a topic stands; a different one by another agent is only a proposal
  for you to settle. Every message sent to an agent on the board starts with what the others did since
  it last looked, so it needs no habit of checking.
- What each agent changed is read from its own worktree, so who touches which file is true whether or
  not anybody reports it, and two agents on the same lines show up at once, to them and to you.
- The screen to follow them: one card per agent (working, what it said it is doing, what it holds, how
  much it changed, whether it has read the latest posts), what needs you kept apart from the stream
  (a question put to you, two agents who disagree, the same lines, an approval), a timeline, the
  decisions by topic (copyable as Markdown) and a table of who touches which file. You can answer,
  adopt a proposal, release a claim, and tell every agent, one agent or a topic what you want: what you
  write wins. The space dot and the header button show how many things wait for you.

## [0.26.0] - 2026-11-27

### Added

- Cursor chats can ask you questions in the app, and so can any agent that has no way to ask: the local
  API has a questions call (`/v1/questions`) and an `ask_user` MCP tool, and the answer comes back in the
  same turn.
- Cursor has its own review of permission requests. Cursor's ACP server ignores `--auto-review`, so
  Ataraxia does it: clearly safe requests (reads and edits inside the chat's repositories, read-only and
  check commands such as `git status`, `cargo test`, `pnpm run typecheck`) are allowed without asking;
  secrets, `git push`, `reset --hard`, `sudo`, `curl | sh` and the like always reach you; whatever is left
  in doubt goes to a read-only helper chat of the same harness, started with the Cursor chat and kept
  running while it lives, which can only vouch for a request (if it takes over 45 seconds you are asked).
  Set `ATARAXIA_CURSOR_AUTO_REVIEW=off` to be asked for everything.
- Permission prompts have a third answer: refuse and say what to do instead. Cursor's "Always allow" is
  offered when Cursor has a rule to remember.

### Fixed

- A very long command in a permission prompt no longer pushes the buttons away: it folds.
- A tool card whose name is a whole command (Cursor names a call by what it runs) no longer spills out of
  its box; long words in an opened card wrap instead of stretching it.

## [0.25.0] - 2026-11-26

### Added

- Office attachments: Excel XLSX/XLSM/XLS, OpenDocument ODS, CSV and TSV spreadsheets; PowerPoint
  PPTX and OpenDocument ODP presentations; ODT/TXT documents and JSON/XML exports. Workbooks get
  one UTF-8 CSV per sheet, an index of sheet names and positions, and formula files when readable.
  Presentations get one text file per slide in presentation order. Originals are preserved.
  Spreadsheet values are saved results, not recalculated; macros and external links are never run.
  CSV/TSV imports handle UTF-8, UTF-16 and Windows-1252, including semicolon-separated exports.
  The existing five-file and 20 MB document limits apply; workbooks are limited to 200 sheets and
  one million cells, presentations to 200 slides, and expanded Office archives to 64 MB.

## [0.24.0] - 2026-11-26

### Added

- Chat attachments accept HTML, PDF, Markdown and DOCX alongside images. The harness receives a folder
  with the original file's location and readable files: PDFs split into individual pages, DOCX text
  split at explicit page breaks (not Word's visual pagination), and HTML/Markdown kept as text.
  A message takes up to five files; images keep their 5 MB limit, documents take up to 20 MB and
  PDF/DOCX documents up to 200 pages or explicit sections. Invalid documents are refused before sending.

### Changed

- Changing the model of a Cursor chat now happens in the running session in about a second and a half,
  and the conversation goes on with the new model, as in Cursor's own app. Before, the agent restarted and
  began a new conversation, which took about five seconds. The other harnesses still begin a new
  conversation when the model changes.
- The model, effort and agent pickers show the new choice as soon as it is picked, and stay locked
  until it is applied.

### Fixed

- The effort picker of Cursor chats works with every model. Cursor names the levels differently for
  each model and gives some Claude models a separate thinking switch. The picker used to show that
  switch as "False/True" in place of the levels, and an effort such as "high" never reached the model.
  It now lists "No thinking" and the levels, and picking a level turns thinking on. "Default" goes back
  to the model's own level.
- A read-only Cursor or OpenCode session (BTW, decisions, analysis) stays in its read-only mode when its
  settings change or when it was saved with an agent that writes.

## [0.23.1] - 2026-11-26

### Changed

- Cursor chats open right away instead of waiting out the agent's slow first handshake. The session is
  opened in the background; the first message, the model and mode pickers, and setting changes wait for it
  to be ready. A session that fails to open reports why and is started again on the next message.

### Fixed

- Signing in to a remote MCP server that issues an OAuth client secret but reports its authentication
  method as "none" (such as Figma) no longer fails the token exchange with HTTP 400. The secret is now
  sent whenever the server hands one out.

## [0.23.0] - 2026-11-26

### Added

- A compact, draggable picture-in-picture preview in the chat shows live captures of the latest tab
  opened by an agent. It appears when the tab is created, stays between tool calls, and can be dismissed
  or opened in the full Browser. When the latest tab closes, the preview follows the previous open tab.
- Browsing history is saved per workspace, with the 500 most recent pages, search by title or address,
  reopening in a new tab, and clearing with confirmation. Agent tabs keep the workspace of their chat,
  including while another workspace is selected; history survives app restarts.

### Changed

- Development builds show the welcome tour on every start; release builds keep the existing saved choice.

### Fixed

- Hidden menus, dialogs and descendants of closed popovers no longer leave the built-in browser paused.

## [0.22.0] - 2026-11-26

### Changed

- The welcome tour shows a looping animation on each slide, made with Remotion, instead of screenshots and
  drawings. The scenes use the interface's colours, so they follow the theme, and are a still picture when the
  system asks for less motion.
- The companion is off until you turn it on (`/pet` or Settings > Companion); a saved choice is kept.

### Fixed

- The built-in browser no longer stays on "Paused while something is open over it": the closed usage and context
  popovers of the chat were counted as something open over the page.

## [0.21.0] - 2026-11-26

### Added

- Questions from the agent can be passed over with Skip (the others are still sent) and taken back with Back,
  which keeps what was answered. Skipping every question declines the request, as before.
- The message queue has Pause and Resume. A paused queue sends nothing by itself, also after a `/compact`;
  by default it carries on when the compaction ends.
- Agents can put a file of the chat (inside its own folders, never a secret or anything in `.git`) on a local
  file server with `POST /v1/shares`. The chat shows it in an `<object>` from a fenced `object` block, with
  Open and Download buttons; the app's CSP allows `object-src` and `frame-src` for `http://127.0.0.1:*` only,
  and served pages are sandboxed without scripts. The guide has a new `files.md`.
- A built-in browser (Browser space, `Ctrl/Cmd+Shift+L`): tabs, address bar, developer tools (console and
  network, kept across navigations) and the system's inspector. Agents drive it through eight `browser_*` MCP
  tools: they read a page as text with refs, act with a visible virtual mouse, take screenshots, read the
  page's HTTP calls (to automate through them instead of clicking) and debug web apps. Agent tabs use their own
  cookie store, a tab of yours is shared only when you say so, and a switch turns agents off. The guide gains
  `browser.md`, `browser-network.md` and `browser-debug.md`.
- A welcome tour opens in the middle of the screen, over everything dimmed, the first time the app starts
  after this version, for new and long-time users alike. Ten short slides, with screenshots and drawings,
  say what each part is for and the problem it solves: the flow of a session, chat, the review queue,
  decisions, flow diagrams, BTW, the browser, memory and tasks, themes and shortcuts. It goes with the arrow
  keys, can be skipped at any slide, and can be replayed from the keyboard shortcuts dialog.
- A companion (the pet): a small animated character that floats over the app, in any space, and shows what
  your agents are doing across every chat: working, needs you, done, or stopped with an error (the most pressing
  one wins), in a speech bubble that opens that chat. Drag it anywhere and it stays there; click it for its menu,
  move it with the arrow keys, or send it back to its corner with Esc. Settings > Companion picks five species
  drawn in code (drop, cat, bunny, robot, ghost), a colour, an accessory, a name and a size, or your own
  picture, and previews each state; Mini keeps only the status. `/pet` in a chat shows or hides it. It is still
  with reduced motion. The idea comes from the pets in OpenAI's Codex app.


### Changed
- Prioritizing the review queue with a subagent is now a labelled button at the top of the queue, with what it
  does written under it, instead of a small icon next to the refresh button. While it runs it says what it is
  doing, how long it has been going, that you can keep reviewing, and has a Cancel that leaves the queue as it
  was. A failure is written where the button is, not only in a toast, and a second triage cannot start on the
  same queue.
- The agent profile is chosen per chat, in a Profile picker next to the provider, instead of once for the whole
  agent. The settings only add, edit and delete profiles. Chats that ran under the profile in use keep it.
- A BTW update makes the main agent only say it understood; it acts once the developer asks for it.

## [0.20.2] - 2026-11-25

### Fixed

- MCP OAuth registration retries with Codex client metadata and the requested scope when the server
  refuses Ataraxia with HTTP 401 or 403. The local OAuth redirect now uses `/callback` for compatibility
  with servers that restrict callback paths. If both registration attempts are refused, the error still
  explains the server's restriction.
- The Homebrew cask no longer makes `brew` print two deprecation warnings every time it reads the tap (the
  string form of `depends_on macos:`, and `postflight`). It now uses `depends_on :macos` and
  `postflight_steps`, which need Homebrew 5.1.14 or newer; `brew update` brings that.

## [0.20.1] - 2026-11-25

### Changed

- When an agent turns a request down, the error now says why. Cursor answers a bare "Internal error" and keeps
  the cause in a separate field, which used to be dropped; it is shown now (for example
  `Internal error: Failed to initialize session services`), and a request the agent finds invalid names the
  fields it did not accept.
- Signing in to an MCP server whose authorization server refuses to register Ataraxia (HTTP 401 or 403) says
  so: some servers, such as Figma's remote one, only accept the apps on their own approved list, and nothing in
  Ataraxia can change that.

### Fixed

- Cursor refused to open a chat that had a remote MCP server without headers (a plain URL, such as Notion's):
  the whole session was rejected as "Invalid params". Remote MCP servers are now always passed with their list
  of headers, empty when there are none.
- A message sent to a chat whose agent had failed to start was answered with "agent session not started" for
  good. It now starts the agent again, and when that fails too it says why. The same goes for a chat whose
  agent could not be restarted after its model was changed.
- The animated background of the chat no longer depends on the web view calling for animation frames. It
  draws the picture at once, keeps it moving on a timer when frames stop while the window is in view, asks for
  a frame again when the window comes back after a sleep, and follows the "Reduce motion" setting while the
  app is open.

## [0.20.0] - 2026-11-24

### Added


- Ataraxia updates itself. A few seconds after it opens, and every six hours, it looks for a newer release;
  when there is one, a card offers it with what is new, and "Update and restart" downloads it, checks its
  signature, installs it and opens the app again. "Later" leaves it for the next time the app opens. It works
  for the macOS app, the Windows installer and the Linux AppImage; a `.deb`, a `.rpm`, the Homebrew
  formula or `cargo install` are left to the way they were installed. Releases are signed for this, so only one made by this project is ever installed. A
  version released before this one has to be updated by hand once.

### Fixed

- Expanded SVG drawings now use the available window space instead of appearing smaller than in the chat.

## [0.19.0] - 2026-11-23

### Added


- Cursor is a fourth chat agent, next to Claude Code, Codex and OpenCode. It runs as `cursor-agent acp`:
  streaming, tool cards, permission requests for shell commands, plans, questions the agent puts to
  you, and the models, reasoning efforts and modes (agent, plan, ask) Cursor reports. A chat that only
  investigates runs in Cursor's plan mode. Install the CLI from cursor.com/cli and sign in with
  `cursor-agent login`; `ATARAXIA_CURSOR_BIN` points at a CLI that is not on the `PATH`. Cursor does
  not ask before editing files in the workspace (only for shell commands), and it keeps the chosen model
  for the whole account, so picking one in a chat also changes the default of `cursor-agent` in a terminal.

## [0.18.0] - 2026-11-23

### Added


- Any folder can be opened, not only git repositories. A folder that is not a repository gets one
  (`git init`) when git is available; when it is not, or the folder cannot take it, the folder opens
  as a project without version control. A folder inside a repository still opens that repository, and
  a home folder or a disk root is never turned into one.

### Changed

- The folder pickers and the empty chat now say "folder" instead of "git repository".

### Fixed

- A repository with no commit yet no longer fails when its changes are compared: the empty tree is
  its starting point.

## [0.17.0] - 2026-11-23

### Added


- Settings > Power chooses what stays on while there is work in progress: the computer and the
  screen (the default), the computer only, or nothing. The choice is saved and applies within a
  few seconds, without a restart.

### Fixed

- The screen no longer turns off and locks while agents have work pending: the default now keeps
  the display on as well as the system.
- Local MCP servers whose whole command line was typed in the Command field (`npx some-server
  --flag`) now start in every harness. The line is split into the program and its arguments when
  saved and when read, so servers saved that way work without being edited.
- Text typed in a chat made with + and left before its first message is no longer lost. That chat
  is still discarded, and the text comes back in the next chat made with +.

## [0.16.0] - 2026-11-22

### Added


- Every agent can explore the chat's worktrees with `code_graph`, a read-only Tree-sitter tool on
  the Ataraxia MCP server. It finds declarations, calls and imports with file and line locations,
  including local edits and new files. Agents start with the graph and can still use grep for text
  searches and gaps in coverage.

### Fixed

- The switch in Settings > Sound now mutes effects and cancels pending sounds. The app retries
  playback if its audio context stalls after an interruption.
- macOS uses a native assertion to prevent idle sleep while agents have work pending, on battery
  and AC power. Direct subagent replies keep the assertion active even when the parent chat is idle.

## [0.15.0] - 2026-11-21

### Added


- A chat in a workspace knows about the workspace's other conversations and can look into them,
  read-only, through three new tools of the `ataraxia` MCP server: `chats_list`, `chats_search`
  (a grep, regular expressions optional, filterable by who said it) and `chats_read` (a window at
  a time, never a whole chat). Every message says whether the developer (`user`) or an assistant
  (`agent`) wrote it. The first message of a chat lists the latest other conversations.
- New chats are named once their first exchange is over: the chat's own harness is asked for a title
  of a few words, in the language you wrote in, and the chat is renamed to it. Chats that already
  exist, and chats created with a title, keep theirs.
- `@` in the message field also offers the workspace's other conversations by title. Choosing one
  writes `@"chat:Title"`, and the agent reads that conversation piece by piece.
- The file tree in Code can create files and folders, rename, move and send to the Trash (right-click a
  file or folder, or use the buttons for the project root), and has a refresh button. Empty folders
  and files that are in the working tree but not yet in git show up in the tree too.
- Settings > Voice: "Stop when I go quiet" and "Wait before stopping". Turn the first off and dictation
  works like a voice recorder: it still writes as you speak, but only ends when you press the
  microphone button again. The second sets how long the quiet lasts (0.5 to 5 s) before it stops.

### Changed

- Enter while dictating stops the recording and writes the rest of what was said, instead of sending
  the message; it does nothing until that text has landed in the field.
- Dictation now waits 1.5 s of quiet before stopping by itself (it was 0.75 s, which cut people off
  between sentences).

## [0.14.2] - 2026-11-19

### Changed

- Tab in the message field takes the whole suggestion, like the Right arrow, instead of one word.

### Fixed

- The machine stays awake while an agent waits on a command or watch it left running in the
  background (the "Waiting on" chips). Only a working agent, a schedule, a queue or a usage-limit
  wait held it before, so it could sleep with the chat idle.
- Control with the backtick opens the terminal on a Mac keyboard that reports the key as a dead key
  or as another character. It now goes by the physical key, which is the apostrophe on a Brazilian
  keyboard.

## [0.14.1] - 2026-11-19

### Changed

- Buttons and fields now follow the size and weight their classes ask for. A global `font: inherit`
  rule outside any layer was overriding Tailwind, so every button looked a size and weight off.
- Deleting a skill or an MCP server asks in an app dialog instead of the system `confirm`.
- Settings, Keyboard shortcuts and the Memory graph have a close button.
- The Voice "Save" button sits next to the command field it saves, as a secondary button.
- The shortcuts dialog is wider, filter chips use the app radius, and the "+ New" buttons in Memory
  match the controls beside them.

### Fixed

- The Decisions card in the chat is as wide as the other blocks of a reply.
- Boxed selects keep their chevron at the edge, and segmented tabs fit their own text.
- Code > Components says what to do when there are changed files but nothing to rank, and the empty
  MCP servers list says where to add one.

## [0.14.0] - 2026-11-18

### Added


- Agent memory: Claude Code, Codex and OpenCode now share one memory that outlives any chat. Every
  chat gets an `ataraxia` MCP server with `memory_search`, `memory_get`, `memory_create`,
  `memory_update`, `memory_delete`, `memory_link`, `memory_unlink` and `memory_merge`. The agent is
  told to search before a task and to save what is worth keeping (a preference, a decision and its
  reason, a verified cause, a workflow) without asking. When memories disagree it asks you which is
  right and settles it. A memory has a kind (semantic, episodic, procedural, working), a scope
  (global, or one workspace) and a source (you said it, the agent verified it, the agent inferred
  it); only your own words can go to the global scope. A memory that looks like a password or a key
  is refused. It is on by default and can be switched off in Settings > Memory.
- The memory is a graph: memories link to each other as relates to, part of, depends on, caused by,
  supports, contradicts, supersedes or example of. The graph opens from a new icon in the header
  (`Ctrl/Cmd+Shift+G`), with filters, search, draggable nodes, conflicts in amber, and a panel to
  read, edit, link and delete a memory. Settings > Memory lists the same memories, and what an
  agent writes shows up as it happens. Deleting a workspace deletes the memories of that workspace.
- SVG in the chat: a fenced `svg` block in a reply is drawn as a picture, in the colours of the
  current theme. The agent is taught to use it for concept maps, mind maps and sketches that explain
  better than words. It is shown as an image, so nothing in it can run or load, and it has Expand,
  Code and Copy buttons.
- Dictation writes as you speak: each phrase lands in the field when you pause, what you are still
  saying shows live, and the recording ends by itself after about 0.75 s of silence. A new recording
  indicator shows the sound, the time and how close the pause is to ending it.

### Changed

- Dictation is several times faster on Apple silicon (the speech engine now uses the GPU) and
  uses the small Whisper model (190 MB) by default. The large-v3-turbo model stays available in
  Settings > Voice.
- A diagram asked for with no kind is a Mermaid diagram; a Flow diagram only when you say Flow.
- The search palette is redone: filter chips instead of select boxes, an icon per result type, the
  searched words highlighted, and arrow keys that move a highlight while you keep typing.

## [0.13.0] - 2026-11-18

### Added


- Global search opens with `Ctrl/Cmd+B` or the search button. Search conversations, artifacts,
  review comments and tasks, with filters for type, workspace and repository. The local SQLite
  full-text index covers existing history and stays current as items change.
- Private BTW: `Ctrl/Cmd+Shift+K` opens a BTW whose replies never reach the main chat. Its accent border
  and a "Private" note tell it apart.
- Review triage: in Code, Components, "Triage with a subagent" reorders the queue and leaves out what needs
  no review (formatting, renames, generated code). What it left out can be shown, and the triage undone.
  Your own priorities are never overwritten.
- Tasks open as a side panel, from a new icon in the header or `Ctrl/Cmd+T`.

### Changed

- Compare with now lives in Code, above the review list. Its default is "last commit" (what is pending in
  the working tree), the commits of the current branch are listed with their message, and there is no
  empty choice any more.
- Decisions are an artifact of the chat instead of a tab: a card above the message field opens a
  full-screen review with Approve and Reject (a rejection needs a comment). When all are reviewed, the
  main agent is told that everything was approved, or what was rejected and why. Decision threads are gone.
- BTW may edit files and run commands by default, and always runs on the worktree and branch on screen.
- The + button makes a chat that only stays once its first message is sent, and a new chat keeps the
  model and effort of the chat you were in.
- The terminal toggles with Control+backtick on every platform, the Mac included.
- Go to branch accepts branch links from Azure DevOps, GitHub, GitLab and Bitbucket, and HTTP(S) or
  SSH clone URLs with `#branch` appended.
- Picking a slash skill inserts its name in the message field. Send it as-is or add instructions.

### Fixed

- Codex can call Ataraxia's local API: its `workspace-write` sandbox cut every connection, localhost
  included, so pausing the queue, scheduling or recording decisions failed. Writing chats now run with
  network access; read-only helpers stay closed.
- A watch or background command Claude left running (`Monitor`, a background `Bash`) shows next to the
  subagents as "Waiting on: ..." until it ends, and the agent's own turn after it is shown as before.
- Subagents closed in a chat stay closed after visiting another space or chat.
- Claude Code no longer offers its own wakeup and cron tools, which never fired inside Ataraxia: the agent
  promised to come back and never did. Ataraxia's schedule is the way to come back later.
- Remote MCP servers registered in Settings (a `url` with no `type`, such as Notion) reach Claude Code: it
  silently dropped them before. OpenCode now gets them through its own config, where it can sign in to
  them, and Codex keeps MCP sign-ins it stores in a file.

## [0.12.1] - 2026-11-18

### Changed

- Dictation no longer depends on a Whisper you install yourself. Whisper is built into Ataraxia and runs on
  your computer; the first time you press the microphone it asks before downloading the model (about
  574 MB, once, with progress, cancellable and resumable) and then listens. Settings > Voice shows the
  state, downloads the model, sets the language (detected by default) and can still use a command of your
  own instead. The external `whisper-cli`, `mlx_whisper` and `whisper` lookups are gone.

## [0.12.0] - 2026-11-18

### Added


- Tasks, a screen of your own list. Type a title and press Enter and the task exists; click its card to
  add notes, mark it ready for development, tick it done or delete it. Every task has a number that is
  never reused: say `#12` in a chat and the agent fetches task 12 from Ataraxia's API (`GET /v1/tasks/12`,
  or `GET /v1/tasks?status=ready`), which every agent is told about and the guide explains.
- Go to a branch from a link: `Ctrl/Cmd+Shift+B` takes a pasted Azure DevOps link (or a GitHub or GitLab
  one), a branch name, a ref or a `git checkout` line, finds the branch here or on the remote, fetching
  when it must, and switches to it, in the repository of the workspace the link names.
- `Ctrl/Cmd+Enter` sends a message at once instead of queueing it: the agent stops and the message goes
  first. A Send now button sits beside Queue while the agent works.
- Dictation: a microphone button (and `Ctrl/Cmd+Shift+M`) records, turns what you said into text on this
  computer with a Whisper engine (`whisper-cli`, `mlx_whisper` or `whisper`, always the turbo model, or a
  command of your own in Settings > Voice) and writes it into the message field. Nothing is sent anywhere.
- Files named in the chat are links: `src/app.ts`, `app.ts:12`, `app.ts:12-20`, `app.ts#L12`, an absolute
  path inside a repository or a markdown link to one open in Code, in the right repository, with the
  lines marked.
- Notebooks: a `.ipynb` file opens as a notebook, with markdown rendered, code coloured and outputs
  (text, errors, images) shown under each cell. A button switches to the JSON, which is what is saved.
- BTW can edit files when you ask it to: the pencil in the bar, `Ctrl/Cmd+Enter`, or "Allow edits" in a
  read-only conversation. What it changes is recorded as a checkpoint of the chat, so it reaches the
  review queue.
- Agents are told to write a TLDR last: two to four lines, right before the closing question, saying what
  changed, why and what to check first.

### Changed

- Chats are listed by workspace, not by repository: the sessions list groups them under their workspace,
  the one on screen first, and choosing one from another workspace moves there. Each chat names the
  repository and branch it runs in.

### Fixed

- Streaming tokens no longer fight your scroll. Any move up, however slight, lets go of the stream at
  once, and being back at the bottom takes hold again.
- A BTW could never edit a file: it was always started read-only, with no way to say otherwise.

## [0.11.0] - 2026-11-17

### Added


- The code editor understands the tools of the repository. Linters and checkers it uses (ruff, mypy,
  flake8, eslint, biome) run when a file is opened and saved, and what they find is underlined with
  its message. Language servers it has installed (pyright, typescript-language-server,
  rust-analyzer, gopls) give completions as in VS Code, with their kinds, details, snippets and
  automatic imports, plus definitions and their own diagnostics. Nothing runs until you allow it,
  once per repository.
- Cmd or Ctrl+click on a name in the editor goes to where it is declared, by language server when
  there is one and by the syntax analyzer otherwise.
- Settings > Skills & MCP manages skills and MCP servers at three scopes: global, workspace and
  project. Each scope turns an item on, off or leaves it to the broader one, the narrowest wins, and
  each can define skills and MCP servers of its own, which workspaces could not before. Agents read
  it when a session starts.
- The branch selector lists the branches of the remote and fetches them, and "New branch…" opens a
  dialog to create one from another branch, a remote branch, a tag or a commit.
- An agent that left something undone can hold your message queue with a new API call, which every
  agent is told about. The queue waits when that turn ends, shows why, and goes on when you send a
  message or press Send now.
- What you type in a chat and do not send is kept per chat, across workspaces, tabs and restarts.

### Changed

- Tab in the message field brings the next word of the suggestion, or does nothing without one,
  instead of leaving the field. The Right arrow still takes all of it.
- Without a comparison picked, Code shows what is pending in the working tree against `HEAD`, and
  falls back to the agent's last turn when nothing is pending.

### Fixed

- Selected text in the editor was nearly invisible, above all on added, removed and reviewed lines.

## [0.10.0] - 2026-11-17

### Added


- Keep the system from sleeping while an agent is working, a message is queued, a schedule is
  waiting to fire or a usage-limit wait is pending, in any workspace.
- Autocomplete in the chat composer now suggests whole phrases and names from the code (found by
  the syntax analyzer), using packaged dictionaries for English, Portuguese (Brazil and Portugal),
  Spanish, French, German and Italian. A language model learns from the messages you send, in
  general and per chat, and keeps what it learned on disk across restarts. Choose the languages,
  turn parts off or forget what it learned in Settings > Autocomplete.

### Changed

- Word suggestions come from the app instead of a fixed list in the window.

### Fixed

- Answering a question with several steps no longer ends in "no pending permission": the prompt
  goes away once the answer is taken, and an answer is sent only once.

## [0.9.0] - 2026-11-17

### Added


- Stream reasoning and context usage from supported coding agents, with a copy action for each
  interaction and a confirmation when conversation compaction finishes.
- Suggest words locally in the chat composer, including words typed in the conversation.
- Resume work after a reported usage limit while the app is open, ahead of queued messages.
- Switch between the last two workspaces with `/workspace` or Alt+W.

### Changed

- Show account limits and conversation context as adjacent circular meters.
- Move to the next pending decision after a verdict and make rejection with a comment explicit.
- Load selected Claude Code skills through a native plugin while keeping resources isolated.

### Fixed

- Keep the animated chat background stationary as the queue grows and restore the last open chat
  when returning to a workspace.
- Preserve process exit details when an agent exits while a request is pending.
- Exclude the local pnpm cache from version control.

## [0.8.0] - 2026-11-16

### Added


- The chat's `/` picker now offers the active provider's commands, Ataraxia skills and configured
  MCP servers in one list.
- BTW conversations stay available as subagents for follow-up messages. Their chips can be hidden
  from the chat view without deleting the conversation.

### Changed

- Each completed BTW interaction adds a short summary of its latest question and answer to the
  main chat queue. The main agent treats it as a parallel update, not a new request to act.
- The workspace checks Git status on every refresh so externally changed files appear sooner.

### Fixed

- Provider slash commands can receive arguments without being checked against `/compact` rules.
- Codex sends configured HTTP MCP headers using its `http_headers` setting.
- The built-in terminal inherits the enriched `PATH` used to find agent CLIs.

## [0.7.0] - 2026-11-16

### Added


- One `/` command catalog and `@` file picker across Claude Code, Codex and OpenCode. File mentions
  expand `*`, `**` and `?` globs; the commands are `/help`, `/new`, `/compact` and `/stop`.
- Portable user and repository `AGENTS.md`, skills and MCP servers supplied by Ataraxia to every
  harness. Repository MCP servers require explicit trust before a session can use them.
- A chat settings view for listing active MCP processes and safely stopping one.

### Changed

- Provider settings and resources are isolated per harness while the provider account remains
  available for authentication.

### Fixed

- Claude's native `/compact` remains available while provider skills are isolated. OpenCode now
  honors the configured working directory of a local MCP server, and deleting chats removes their
  generated MCP and provider credential files.

## [0.6.0] - 2026-11-16

### Added


- Flowcharts with `subgraph ... end` are drawn as text too, with a titled frame round the nodes of
  each subgraph; subgraphs can be nested up to three deep. Each is laid out on its own and placed as
  one block, so frames never overlap. A `direction` inside a subgraph is honoured when no link joins
  it to the outside (as in Mermaid) and ignored otherwise. Still handed to the library: a link to a
  whole subgraph, an empty subgraph, more than 16 subgraphs, and the other things the text drawing
  never covered (`A & B`, two-way links, styled nodes, other kinds of diagram).
- Scheduled messages, the same for every agent. An agent that has to check something later (a
  release still building, a retry in ten minutes) asks Ataraxia through the local API and gets a
  message back at that time, on Claude Code, Codex and OpenCode alike. Schedules are kept per chat,
  so they survive a restart, a change of agent or a dead process. A "Scheduled" strip above the
  message field lists them with their next time and lets you cancel each one; the message they send
  shows as a "Scheduled" line in the transcript. Claude Code's own cron, wakeups and `/loop` are
  turned off in its place.

### Fixed

- Larger flowcharts in the chat are drawn as text like the small ones, not as the Mermaid library's
  small SVG. A chain deeper than 14 steps was piled up sideways on the last row and made the drawing
  too wide, and labels were cut at 40 characters. A chain can now be 40 steps deep, a long label is
  cut at spaces into several lines of its box, and the chart may hold 60 nodes and 100 links. Charts
  that were already drawn as text look the same.
- What Claude Code does on its own is no longer dropped. A wakeup it set, or the end of a command it
  left running in the background, started a turn that never reached the screen or the saved
  conversation; it now shows as a turn of its own.

## [0.5.1] - 2026-11-15

### Fixed

- An agent that starts fresh under an earlier transcript now knows the conversation continues. The
  notice "Earlier messages are shown for reference; the agent starts fresh" shows when the app was
  restarted and the harness could not pick the conversation up, when its process died, or when the
  model changed; in those cases the new agent began with no context at all, because the record of the
  conversation was only written when you switched harness or account. Now the agent's first message
  tells it that the chat continues an earlier conversation, and where it is saved, and asks it to
  read only the parts it needs: the end first, or a search for the words of your message. It is told
  once, with the first message after the restart.

## [0.5.0] - 2026-11-15

### Added


- A chat picks its conversation up again. Reopening a chat under the same model now goes on with
  what the agent already knows, so the "agent starts fresh" notice no longer shows. Claude Code
  resumes its session, Codex its thread and OpenCode its session; when the harness no longer has it,
  a new one begins and the notice shows. Changing the model, even back to an earlier one, begins a
  new conversation and keeps the old messages as reference; effort and agent never do.
- New chats start with the model and effort last chosen for their harness.
- `/` and `@` in the message field, the same for every harness. `/` runs an action of the agent,
  a command or a skill, and only counts at the very start of the message (Claude Code and OpenCode
  list their commands, Codex its skills and custom prompts). `@` points at something for the agent
  to look at: a file or folder of the chat's repositories (those of the other repositories of a
  workspace by absolute path, which is how the agent reaches them) or one of the harness's agents.
  The list opens above the field; the arrows, Enter or Tab and Esc work it, and choosing a folder
  goes on inside it. A message that starts with a command goes out as typed, so Ataraxia's own
  introduction waits for the next message.
- Taking a message out of the queue with its X puts the words back in the message field when the
  field is empty, so you can edit it or send it again. With something typed there, the message is
  only removed. Pictures are not brought back.

- Right-click opens the app's menu instead of the webview's (Reload, Inspect…). In a text field it
  offers Undo, Redo, Cut, Copy, Paste and Select All; on selected text, Copy; on a web link, Open
  Link and Copy Link Address; on a picture, Copy Image; in the terminal, Copy (what is selected
  there) and Paste. Elsewhere nothing opens. The code editor keeps its own menu, and in development
  Shift + right-click still opens the webview's, for the inspector.

### Fixed

- Changing the model no longer shows "claude exited": the old process being stopped was reported as
  a failure of the new one.
- The agent's questions (Claude Code's AskUserQuestion) are shown and answered. Before, the dialog
  only said "Allow AskUserQuestion" and answering ended in an error. Questions, and permissions to
  run something, now take the place of the message field instead of a dialog, as in Claude Code:
  numbered options you can pick with the arrows, Enter or a number key, several ticked at once when
  the question allows it, and a line to answer in your own words. Esc skips (declines) it, and the
  field comes back, with what you had typed, once it is settled.
- The animated background no longer rises when the message field grows with what is typed in it
  (the field keeps its cap).

## [0.4.0] - 2026-11-14

### Added


- Message queue. While the agent works, Enter (or the Queue button) puts what you type in a queue
  above the composer instead of refusing it, and the messages go out one after another as each turn
  ends well. "Send now" on a queued message stops the running turn and sends that message next, ahead
  of the rest. A turn you stopped or that failed pauses the queue; the queue keeps going while you
  look at another chat.

- Pictures in the chat. Paste an image into the message field or choose files with the paperclip
  (PNG, JPEG, GIF or WebP, 5 per message, 5 MB each; other files are refused with a reason for now).
  They show as thumbnails before sending and in the message after. Claude Code gets them as images,
  Codex as local images, and OpenCode gets the file's path. Queued messages keep their pictures.
- The opening animation follows the time of day: sunrise over a snowy peak in the morning, a bright
  island in the afternoon, the savanna at sunset in the evening and the sea under the moon at night.
  It reads this computer's clock and needs nothing from the network.
- Agent profiles, for people with more than one account on an agent. Settings > Agent profiles keeps,
  for Claude Code, Codex and OpenCode, any number of profiles besides the default: a name, a colour
  and the command that starts it, written as in a terminal (for example
  `CLAUDE_CONFIG_DIR=~/.claude-work claude`; leave the program out to use the usual one). One
  profile per agent is in use, and the form says what a command would run before it is saved. The
  profile in use shows as a soft blur of its colour behind the agent's mark in the composer, with
  its name on hover. A chat that is already open switches to the new profile at its next message
  (a turn in progress is never interrupted), and the new agent is told where the conversation so
  far is kept. The limits meter follows the account: each profile has its own numbers, and the
  details name the profile.
- Provider limits in the composer. Next to the agent's name, a small meter shows the five-hour and
  weekly limits of the provider the chat runs on (Claude Code and Codex), as a bar and a number each.
  Click it for when each window resets, the plan, and how long ago the provider reported. The last
  known numbers are kept, so they show at start-up; a window that has since reset shows 0%; from 75%
  the number turns amber and from 90% red, always with an icon. Providers that report no limits
  show no meter.
- A Copy button on tables (as cells, and as an HTML table), code blocks and diagrams.
- Mermaid flowcharts are drawn as animated text on the graphics card (WebGL2), in the app's colours
  and the code font, instead of by the Mermaid library: the drawing is about 22 KB of code against
  about 2 MB, appears in a third of the time, and costs nothing while it is paused or out of view.
  The animation (data flow by default, repeating) can be paused with a click on the diagram, and
  each diagram has its own choice of animation (draw in, data flow, step by step, node pulse,
  typing, state changes, matrix glitch, or none). A diagram opens full screen, where it can be
  zoomed (wheel, pinch, buttons or + and -) and dragged, and is drawn again at each zoom so it stays
  sharp. It has one Copy button, which copies the Mermaid source, and a description for screen
  readers. Settings > Appearance > Diagrams has the default animation, Repeat, and the style of the
  lines (square, all rounded, double, heavy or plain ASCII). Links go round the boxes and keep off
  each other unless they share an end. Other kinds of diagram, subgraphs and anything the text
  drawing cannot show faithfully, and a machine without WebGL2, still get the Mermaid library,
  loaded only then.
- The agent is told to ask which kind of diagram the developer wants, a Flow diagram or a Mermaid
  one, when a request for a diagram does not say, instead of choosing.
- Agent profiles, for people with more than one account on an agent. Settings > Agent profiles keeps,
  for Claude Code, Codex and OpenCode, any number of profiles besides the default: a name, a colour
  and the command that starts it, written as in a terminal (for example
  `CLAUDE_CONFIG_DIR=~/.claude-work claude`; leave the program out to use the usual one). One
  profile per agent is in use, and the form says what a command would run before it is saved. The
  profile in use shows as a soft blur of its colour behind the agent's mark in the composer, with
  its name on hover. A chat that is already open switches to the new profile at its next message
  (a turn in progress is never interrupted), and the new agent is told where the conversation so
  far is kept. The limits meter follows the account: each profile has its own numbers, and the
  details name the profile.
- Provider limits in the composer. Next to the agent's name, a small meter shows the five-hour and
  weekly limits of the provider the chat runs on (Claude Code and Codex), as a bar and a number each.
  Click it for when each window resets, the plan, and how long ago the provider reported. The last
  known numbers are kept, so they show at start-up; a window that has since reset shows 0%; from 75%
  the number turns amber and from 90% red, always with an icon. Providers that report no limits
  show no meter.
- A Copy button on tables (as cells, and as an HTML table), code blocks and diagrams.
- Mermaid flowcharts are drawn as animated text on the graphics card (WebGL2), in the app's colours
  and the code font, instead of by the Mermaid library: the drawing is about 22 KB of code against
  about 2 MB, appears in a third of the time, and at rest costs the page nothing. One animation
  plays once as a diagram comes into view (draw in, data flow, step by step, node pulse, typing,
  state changes or matrix glitch, chosen in Settings > Appearance > Diagrams, which also has Keep
  animating and the style of the lines: square, all rounded, double, heavy or plain ASCII), then it
  rests. A diagram has Replay, Copy text (the drawing itself, as text) and Copy source, and a
  description for screen readers. Links go round the boxes and keep off each other unless they
  share an end. Other kinds of diagram, subgraphs and anything the text drawing cannot show
  faithfully, and a machine without WebGL2, still get the Mermaid library, loaded only then.
- Selecting text in the Code editor shows a small bar next to it: Ask, Comment and Copy. Ask opens
  BTW with the selection attached; the bar names the selection, its file and lines, and the agent is
  told the user has that text selected, in that file, so "this" means it.
- Chats can be deleted from the Sessions list, with a second click to confirm. Their messages,
  pictures, checkpoints, decisions and diagrams go; the code does not.

### Changed

- A long chat no longer gets heavy. Only the messages and tool calls on screen (and a few either
  side) are in the page; the rest are blank space of the right height, so the memory and the work
  of a chat stay those of one screen however long it runs. While a reply streams in, only that
  reply is redrawn instead of the whole conversation, a tool call's input and output are only in
  the page while it is open (and it stays open when you scroll back), pictures are kept in a
  bounded cache, and a diagram that scrolls back into view is not drawn again. In a test chat of
  2,000 messages and tool calls the page held 453 elements instead of 14,945.
- A message you send is in its bubble at once and the loader starts at once, without waiting for
  the app: the app first marks where the working tree stands (a snapshot of git in each
  repository), which could leave the window looking frozen for a moment. The app's own report of
  the message then takes the place of the one shown, without drawing it again, pictures included.
  If the app refuses the message it is taken back out and its text and pictures go back in the
  field, ahead of anything typed meanwhile. A message sent to the queue is listed at once too.
- The loader while the agent works is three dots that rise and settle in a wave, in the colour of
  the text, and still when the system asks for reduced motion.
- Shift with Up or Down changes space wherever focus is, the message field, the editor and the
  terminal included.

### Fixed

- Streamed text could show every word twice (`VouVou usar usar a a skill skill`) when an event
  reached the window twice. Every agent event now carries a number and the chat applies each
  number once, so a repeated delivery changes nothing. The stored conversation was never affected.

- What the agent writes through the local API (a diagram, a decision, a message on a decision, a
  linked commit, a comment or a priority) now shows up in the open tab at once. It was saved, but the
  window was never told, so a Flow or Decisions tab that was already open stayed as it was until the
  chat was reopened. A diagram that is new is also the one the Flow tab shows.
- The agent can record a decision or a diagram in a chat that has not changed any code. Before, the
  local API refused ("nothing has changed in this chat yet"), though neither is about a diff.

## [0.3.0] - 2026-11-13

### Added


- The empty chat shows the A of ATARAXIA as slow, animated ASCII art behind the title. When the chat
  begins the A rises away and the drifting field of characters stays behind the conversation. It is
  faint behind the words, follows the cursor with a soft light, stops while the window is hidden and
  is a still picture with reduced motion.
- Settings, Appearance, "Animated background" turns all of it off.

### Changed

- On macOS the header is the window's title bar: the system bar is gone, the window buttons sit over
  the app's own header, and its empty parts move the window (a double click zooms it). Windows and
  Linux keep their native bar.
- The header no longer carries the A logo, and the opening fades into the interface instead of
  landing the first A there.

## [0.2.0] - 2026-11-13

### Added


- Workspaces: a named set of repositories. The agent of every chat in a workspace can read and change
  all of them, while the app still looks at one repository at a time. The workspace selector replaces
  the repository selector in the header, a repository selector appears from two members on (in the
  header and at the top of Code), and "New workspace…" and "Edit this workspace…" manage them. A
  repository on its own is a workspace of one and looks as before.
- A turn that changes several repositories leaves a checkpoint in each, reviewed on its own, and the
  repository selector says what the agent changed in every one and how much is unreviewed.
- Files named to the API as `<repository>/<path>` open in the right repository, and the guide explains
  the convention.

### Changed

- Chats belong to the workspace, not to a repository, so changing repository inside a workspace keeps
  the chat open. Existing repositories and chats move into a workspace of one each.
- The comparison picked in "Compare with…" is remembered per chat and repository.

## [0.1.1] - 2026-11-13

### Added


- macOS: a Homebrew cask (`brew install --cask myrk-kale/tap/ataraxia`) that puts `Ataraxia.app` in
  Applications. The release now carries the app as `….app.tar.gz`; the formula still installs the bare
  binary for the command line.

### Changed

- Agents now act on Ataraxia through a local HTTP API instead of an MCP server. While the app runs it
  serves the API on `127.0.0.1`, each agent process of a chat gets `ATARAXIA_API_URL`,
  `ATARAXIA_API_TOKEN` and `ATARAXIA_SESSION_ID`, and the guide each agent reads on demand (now with an
  `api.md` page in place of `tools.md`) explains how to call it from bash with curl. The token belongs
  to one chat, and is read-only in hidden investigation sessions.
- The release smoke test and the Homebrew formula test run `ataraxia --version` instead of starting the
  MCP server.
- The terminal shortcut is now `` Ctrl/Cmd+` `` only; `Ctrl/Cmd+J` no longer opens it. The terminal takes
  keyboard focus when it opens, and focus goes back to where it was when it closes.

### Removed

- The MCP server (`ataraxia mcp`) and the MCP server screen in Settings.

### Fixed

- The Files tree, the Changed list and the open file now follow the repository by themselves: a
  `git rm`, `checkout`, `stash` or `pull` in a terminal, or a file made, renamed or deleted by another
  program, shows up within a few seconds. A file that disappears while open is marked removed, keeps
  its text, and never loses unsaved edits.
- Code no longer shows a diff nobody asked for. With no comparison chosen it shows only what the agent
  changed in its last turn (the old comparison and the automatic working tree against `HEAD` are
  gone), and otherwise says why there is nothing to show and to pick a branch or a commit in
  "Compare with…".
- The label above the Changed list (`feat/x against develop`) is cut with an ellipsis instead of
  spilling over the editor, keeps the refresh button in place and shows the full text on hover.

## [0.1.0] - 2026-11-13

First release.

### Added


- **Chat** with Claude Code, Codex and OpenCode through one agent host: streaming, tool cards,
  permissions, cancel, a persisted transcript, subagent conversations, and switching the agent
  mid-chat (the conversation is written to a file and the new agent is told where it is).
- **Code review** built on the syntax tree and git: a flat list of the components that changed,
  ranked by how much they need a look, with the reason shown when one is opened; the changed files
  and the project tree; a Monaco editor with its own theme, line wrapping (`Alt+Z`) and the previous
  version of a file (`Alt+V`).
- **Decisions** kept as threads, **Flow** diagrams whose nodes point at real files, and **BTW**, a side
  conversation that works in every space, knows what is open, and is a subagent of the chat.
- An MCP server (`ataraxia mcp`) so agents can read and write these artifacts, and a short context
  given to the chat's agent: it never generates them unasked, offers them after a review, and reads
  its guide only once asked.
- **Eleven themes**, each with a light and a dark variant, import of any VS Code colour theme, and
  typeface and size for the interface, chat, code and terminal.
- A few light sounds (changing space, choosing a model, an approval chime), off in Settings > Sound.
- A real PTY terminal, and the opening animation.
- Releases built by the pipeline: macOS (a universal binary, installed with Homebrew), Linux (`x86_64`
  and `aarch64`: `.deb`, `.rpm`, `.AppImage` and a tarball), Windows (`.exe` installer and `.msi`), a
  Homebrew tap for macOS and Linux, and the `ataraxia-ide` crate.

[Unreleased]: https://github.com/myrk-kale/ataraxia/compare/v0.16.0...HEAD
[0.16.0]: https://github.com/myrk-kale/ataraxia/compare/v0.15.0...v0.16.0
[0.11.0]: https://github.com/myrk-kale/ataraxia/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/myrk-kale/ataraxia/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/myrk-kale/ataraxia/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/myrk-kale/ataraxia/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/myrk-kale/ataraxia/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/myrk-kale/ataraxia/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/myrk-kale/ataraxia/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/myrk-kale/ataraxia/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/myrk-kale/ataraxia/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/myrk-kale/ataraxia/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/myrk-kale/ataraxia/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/myrk-kale/ataraxia/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/myrk-kale/ataraxia/releases/tag/v0.1.0

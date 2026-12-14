# Ataraxia

Review what your coding agents wrote, one component at a time.

Ataraxia is a desktop app where you chat with Claude Code, Codex, OpenCode, Grok Build (formerly Cursor) or Antigravity, and then read the result
ranked by what needs your eyes first. It puts the chat, the code review, the decisions behind the change,
a diagram of how it fits together and a built-in browser in one window, and you move between them from the
keyboard. When a change is big, it hands the parts to agents that work in parallel, and the agents keep a shared
memory of what they learn about you and your code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/code-dark.png">
  <img alt="The Code space: a list of changed components ranked High, Medium and Low, and the open component with the reasons for its rank above the code" src="docs/images/code-light.png" width="900">
</picture>

<sub>Every screenshot here is the app in its preview mode, with sample data.</sub>

- **A review queue, ranked on your machine.** The functions, methods and types that changed, High to Low, each
  with the reasons for its rank. No model involved.
- **Five agents behind one chat.** Claude Code, Codex, OpenCode, Grok Build (formerly Cursor) and Antigravity (Gemini), with queued messages, attachments,
  usage meters and subagents you can open.
- **Multitask mode.** A manager chat splits a big change among agents that work at the same time, each in its own
  worktree.
- **Subagents of other harnesses.** An agent can call on an agent of another harness (Claude Code, Codex, OpenCode,
  Grok Build, Antigravity) or of its own kind: it gives a task, the subagent works in the same checkout (read-only
  unless it is asked to edit, and then with the usual permissions), and its answer comes back in the call or, when the
  agent went on with something else, as a message that wakes it. The developer sees each one among the chat's subagents
  and can talk to it; stopping the chat stops them.
- **Decisions and Flow.** The choices that deserve your verdict, kept as cards you approve or reject, and
  diagrams whose nodes point at files that exist.
- **Memory.** One graph of notes shared by every chat, for Claude Code, Codex and OpenCode, that you can read,
  edit and delete.
- **Rules.** IF/THEN rules over your usage limits, the conversation and the clock, and a guard that stops
  every agent before a limit runs out.
- **Scheduled work.** Automations that start a fresh chat on a schedule, and persistent bots that keep one
  objective and one conversation between checks.
- **A browser the agent can drive** while you watch, with the console and network of the page.
- **Your chats from your phone.** Scan a QR code in Settings and a phone follows and steers every chat, with no
  account, end to end encrypted with keys built to resist quantum computers.
- **Local by default.** The ranking runs on your computer, and the conversations live in a local database.

## Quickstart

1. Install it.

   ```bash
   brew install --cask myrk-kale/tap/ataraxia   # macOS: the app, in Applications
   brew install myrk-kale/tap/ataraxia          # Linux (and the command line on macOS)
   ```

   On Windows, run the `-setup.exe` from the [latest release](https://github.com/myrk-kale/ataraxia/releases/latest).
   On Linux you can also use the `.deb`, `.rpm` or `.AppImage` there. [All the ways to install](#install).

2. Have a coding agent installed: Claude Code, Codex, OpenCode, Grok Build (its `cursor-agent` or `grok` CLI) or Antigravity. Ataraxia finds it on your `PATH`.

3. Run `ataraxia`, open a repository from the header, and ask the agent for a change. When its turn ends,
   open Code: the files it touched are there, with the components that changed at the top of the list.

To run it from the source instead:

```bash
git clone https://github.com/myrk-kale/ataraxia.git && cd ataraxia
pnpm install && pnpm tauri dev
```

You need Node 22, pnpm, Rust and your system's Tauri libraries; [the list per system is below](#run-it-from-the-source-code).

## Read the components that matter first

A long diff reads in file order, so a rename sits next to a change in how tokens are checked. Ataraxia
lists the functions, methods, classes and types that changed, and ranks each one High, Medium or Low.

The rank comes from the syntax tree and from git: how many other files use the component, whether its
signature changed, how much of it changed, whether it touches something sensitive such as a token or a
database, and whether any test file mentions it. Open a component and the reasons are written above the
code, each with the points it added, for example "the declaration of a public function changed (+25)".
Nothing is sent to a model to work this out; it runs on your machine.

From there you mark a component approved or ask for changes, comment on a line, edit the file in the
built-in editor, and press `Alt+V` to see the file as it was before the agent touched it. The ranking
understands Rust, TypeScript, JavaScript, Python, Go and Java. Any other file appears as one component.

## Ask a question without leaving what you are reading

`Ctrl/Cmd+K` opens a bar from any screen. Ask about the component, file, decision or diagram you have
open, and a read-only session answers on the model you choose, which starts as the one your chat is on.
It only reads, until you say otherwise: the pencil in the bar (or `Ctrl/Cmd+Enter` instead of `Enter`)
lets that one question edit files, and a read-only conversation has an "Allow edits" button. What it
changes counts as the chat's work and reaches the review queue. It also appears among the chat's
subagents, and when it finishes the main agent is told what you asked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/btw-dark.png">
  <img alt="The BTW bar over the Code space, with a question typed and the model that will answer it" src="docs/images/btw-light.png" width="900">
</picture>

## Keep the choices that deserve a verdict

Some changes carry a choice a reviewer should accept or reject on purpose: how tokens are stored, what an
endpoint now returns. When the agent records them, they appear in the chat at the turn that produced them, as
a row you open in place or full screen. Each decision says what was chosen and why, what it was weighed
against, and the lines of code it touches, one click from the file. You approve it or reject it, and a
rejection always needs a comment, which is what the agent is sent. When the last open decision has its verdict,
the chat is told in one message. A decision can be reopened, and its next verdict is reported again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/decisions-dark.png">
  <img alt="A decision card: the agent explains why tokens are stored as a SHA-256 hash, what it was weighed against, the code it touches, and the Reject and Approve buttons" src="docs/images/decisions-light.png" width="900">
</picture>

Decisions are never generated behind your back. After a review or a piece of work, the agent asks whether
you want them, and writes them only if you say yes. Approving a decision is separate from approving the code.

## See how it fits together

Flow draws a diagram of how a request or an action moves through the code. Each node points at a file that
exists, and a node that cannot be tied to the code is marked, so a diagram cannot quietly invent a module.
When the code moves on, the diagram says it is out of date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/flow-dark.png">
  <img alt="A flow diagram from POST /documents to object storage, with a node selected and its description open" src="docs/images/flow-light.png" width="900">
</picture>

## Let the agent see all your repositories

A feature that crosses an API and its client lives in two repositories. A workspace groups them: the agent
of a chat in it can read and change every one, so it can follow a request from the web app into the service.
You still look at one repository at a time, with its own branch, comparison, files and terminal, and a count
tells you when the agent left unreviewed changes in one you are not looking at. A repository on its own is a
workspace of one, so nothing changes until you make a second one.

## Hand a big change to agents that work in parallel

Pick **Multitask** in the mode selector of the message field (the control left of the dictate and attach buttons)
and ask for a big change, or several. That chat becomes the manager: it splits
the request and creates an agent for each part, every one a chat of its own in a worktree of its own. The
worktrees are made with [parhel](https://github.com/myrk-kale/parhel), which is built into Ataraxia, so the
dependencies and build output of your project come along with copy-on-write: a worker builds and tests at
once, and nothing is installed. The agents work at the same time, even on the same files, and tell each other
what they decide and finish. When all are done, the manager merges their branches, runs the checks and reports
to you. You follow it on the Workbench, which reads like a chat and is read-only: you speak only to the manager.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workbench-dark.png">
  <img alt="The Workbench: three workers and the manager, each with its status, branch and lines changed, and the messages the agents sent each other" src="docs/images/workbench-light.png" width="900">
</picture>

The roster says what each agent is doing, on which branch and how much it changed, and a line warns when two
agents touched the same file, or the same lines. A worker that disagrees with another posts a proposal, and the
manager's decision on a topic stands over theirs.

When you press End above the manager's composer, Ataraxia lists what it would clear away first. A worker whose
branch is merged and whose folder has nothing uncommitted loses its chat, worktree and branch. One with unmerged
commits, uncommitted changes or a turn still running stays, with the reason.

## Use the agent you like, and change your mind

Claude Code, Codex, OpenCode, Grok Build (formerly Cursor) and Antigravity run behind the same chat, with streaming, tool cards, permission
prompts, cancel, and subagents you can open and write to. Switching the provider in the middle of a chat
keeps the conversation on screen, writes it to a text file, and tells the new agent where that file is,
so it can read what was said before. To follow two agents at once, open a
chat in a window of its own (`Ctrl/⌘ Shift N` for a new window, or the window button on a chat in the sessions
list): each window has its own workspace, branch and chat, whichever they are.

While the agent works you keep writing: messages queue up above the composer, and you can reorder them by
dragging, pause the queue, or send one now. Pictures, PDFs, HTML, Markdown, Word documents, spreadsheets and
presentations can go with a message. Each chat can start its agent under another account (a profile), and the
composer shows how much of the provider's 5-hour and weekly limits is spent. A reply can hold a table, a
diagram drawn on the graphics card (Mermaid, with animations) or an SVG the agent drew.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img alt="The chat with Codex: a reply with a code block and two tool calls, and the composer below" src="docs/images/chat-light.png" width="900">
</picture>

Every agent is also told what Ataraxia is. Only after you agree to decisions, flows or review comments does
it read its guide, which explains a small HTTP API that Ataraxia serves on localhost while it runs. The
agent calls it from bash with curl, and its token belongs to that one chat. Memory is the exception: it has
tools of its own, which the agent uses as it works.

## Let the agents remember

Claude Code, Codex and OpenCode share one memory, and it outlives any chat. Before a task they search it, and
they save what is worth keeping: a preference or a correction you gave, a decision and why, a cause they
verified, a workflow that works here. Each memory is a note with a kind (semantic, episodic, procedural or
working), a scope (yours, or one workspace's), and links to other memories (supports, contradicts, supersedes,
caused by and more), so the notes make a graph. When two memories disagree the agent asks you which is
right and then fixes it. The graph opens from the header (`Ctrl/Cmd+Shift+G`), and Settings > Memory lets you
read, edit, link and delete every memory, or switch the whole thing off. A memory never holds a password or a
key, and it stays in the local database.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/memory-dark.png">
  <img alt="The memory graph: notes of different kinds linked by relations such as contradicts, supersedes and caused by" src="docs/images/memory-light.png" width="900">
</picture>

## Put the limits on autopilot

Settings > Rules lets you write IF/THEN rules. The conditions read your 5-hour and weekly limits, how
full the conversation is, how many messages are queued, how long the agent has worked or sat idle and the time
of day, joined with AND or OR. The actions send a message, run a skill, ask the agent to call an MCP tool, run
a shell command, or stop all work and write a handoff. A rule acts once when its conditions start to hold and
again only after they stopped holding, and a log says what ran or failed. A shell command runs only from the text
of a rule you saved and enabled, in the chat's own folder.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/automations-dark.png">
  <img alt="Three IF/THEN rules, such as wrapping up before the 5-hour limit and compacting a long conversation, each with its IF and THEN" src="docs/images/automations-light.png" width="900">
</picture>

Without writing a rule, the usage limit guard does the common one for you: when the 5-hour or weekly limit
reaches a level you set (95% by default), Ataraxia stops every running chat, subagent and queue and writes
a handoff for each. The chat's own model writes it (the chat shows the working dots until it is done, then a line in the history), and the app's own note from the conversation stands in if the model cannot. The agent gets it with your next message.

## Run chats on a schedule

Settings > Scheduled work starts a chat at the time you pick. A scheduled automation opens a fresh
conversation on each run. A persistent bot keeps one objective and one conversation, and checks in at an
interval you set. Both take the provider, model and worktree of a project chat you choose. They run while
Ataraxia is open, never overlap themselves, and pause after a failed or interrupted run instead of repeating
unattended. New ones start paused, and each keeps its last 100 runs. More in
[Scheduled work](docs/scheduled-work.md).

## Let the agent browse while you watch

The Browser space is a small browser on your system's own web view: tabs, an address bar, back and forward, and
developer tools with the console and the network of the page. An agent can drive it with a virtual mouse you
can follow: it reads a page as text, clicks, types, takes screenshots, and lists the HTTP calls the page makes,
so it can automate through them instead of clicking. The tabs an agent opens keep their own cookies and logins,
apart from yours, a tab of yours is shared only when you press Share, and a switch shuts agents out altogether.

## Follow your chats from your phone

Settings > Remote shows a QR code and a link. The phone opens `remote.useataraxia.com`, an app you can add to the
home screen, and you confirm six digits on the computer. The phone then follows every chat, answers an agent's
question, stops it, sends a message and starts a chat; allowing what an agent asks to run asks for the person's face
or fingerprint on the phone, and each phone has a ceiling you set (read only, read and send messages, everything).
There is no account: a Cloudflare Worker serves the app and introduces the two sides, and what they say is end to
end encrypted with a hybrid key agreement (X25519 and ML-KEM-768) and signatures that need both a passkey in the
phone's hardware and an ML-DSA-65 key sealed by it. Ataraxia has to stay open on the computer.
[Remote mode](docs/remote.md) says how it works and what it does not protect.

## Make it yours

There are eleven themes, each with a light and a dark variant, and you can import any VS Code colour theme
from its `.json` file. The typeface and size are set separately for the interface, the chat, the code and
the terminal. Settings has the rest: agent profiles, the skills and MCP servers each agent may use, an
autocomplete that finishes your words, phrases and the names in your code (it learns only from what you write),
voice, power and a switch for the few sounds the app makes.

<table>
  <tr>
    <td><img alt="Code in Tokyo Night" src="docs/images/theme-tokyo-night.png"></td>
    <td><img alt="Code in Rosé Pine, light" src="docs/images/theme-rose-pine.png"></td>
  </tr>
  <tr>
    <td><img alt="Code in Orca" src="docs/images/theme-orca.png"></td>
    <td><img alt="Code in Catppuccin, light" src="docs/images/theme-catppuccin.png"></td>
  </tr>
</table>

A small liquid companion can float above everything on your screen, other programs included. It stays quiet
until an agent waits for you (a question or a permission): then it says what, one request after another, and
each opens its chat when pressed. It has a face, follows your pointer with its eyes and answers when you
poke it. It is off until you turn it on (`/pet`). The first time
the app opens, a short tour with an animation per slide shows what each part is for, and it can be replayed
from the shortcuts dialog.

Small things are one key away: `Ctrl/Cmd+Shift+B` goes to a branch by name or from a branch link on
Azure DevOps, GitHub, GitLab, or Bitbucket. You can also paste an HTTP(S) or SSH clone URL with `#branch`
appended. Ataraxia fetches the branch from the configured remote if needed. `Ctrl/Cmd+Enter` sends a message at once instead of
queueing it behind the agent, and `Ctrl/Cmd+Shift+M` dictates into the message field with Whisper, built into the app
and running on your own computer (the model, about 190 MB, is downloaded once, after you agree). A file the agent names in the chat, `src/app.ts:42-50` or a markdown link, opens in the
editor at those lines, and a Jupyter notebook opens as a notebook. The Tasks screen is a list of your own, one
line each, numbered: say `#12` in a chat and the agent reads task 12.

Everything has a shortcut: `Shift+↑/↓` changes screen, `` Ctrl+` `` (Control, on the Mac too) opens a terminal in the current worktree,
`J` and `K` step through the queue, `C` comments, and `?` lists them all.

## What stays on your machine

The ranking is computed locally, and your repository is read from disk. Nothing goes to a model on its own:
decisions, diagrams and BTW questions run only when you start them, with the provider you pick, and that
provider then receives the diff. The agents are the command-line tools you already have, signed in the way
you already signed them in. The conversations and the review are kept in a local database. Each release is
built by GitHub Actions and carries a build attestation you can check with `gh attestation verify`.

## Install

Every release is on the [releases page](https://github.com/myrk-kale/ataraxia/releases). Each file has a
`.sha256` beside it and a build attestation: `gh attestation verify <file> --repo myrk-kale/ataraxia`.
They are built by the release pipeline, never by hand.

**macOS** (Apple silicon and Intel, macOS 11 or newer; there is no installer, it comes through Homebrew)

```bash
brew install --cask myrk-kale/tap/ataraxia   # Ataraxia.app, in Applications and in Launchpad
brew install myrk-kale/tap/ataraxia          # or only the `ataraxia` binary
```

The app is not signed with an Apple Developer ID. The cask removes the quarantine mark from it, which is
what lets it open on the first try; the rest of the app is the one this repository builds.

**Linux** (`x86_64` and `aarch64`; built on Ubuntu 22.04, so it runs on Ubuntu 22.04 and newer, Debian 12,
Fedora 36 and newer, Arch and the like)

```bash
brew install myrk-kale/tap/ataraxia                      # Homebrew on Linux
sudo apt install ./ataraxia-v<version>-x86_64-unknown-linux-gnu.deb   # Debian, Ubuntu
sudo dnf install ./ataraxia-v<version>-x86_64-unknown-linux-gnu.rpm   # Fedora, openSUSE
chmod +x ataraxia-v<version>-x86_64-unknown-linux-gnu.AppImage && ./ataraxia-v<version>-x86_64-unknown-linux-gnu.AppImage
```

The `.tar.gz` holds the bare binary. Whatever the route, the window needs GTK 3 and WebKitGTK 4.1 from
the distribution (`sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0`, or `sudo dnf install webkit2gtk4.1
gtk3`); the `.deb` and `.rpm` ask for them by themselves.

**Windows** (x64): run `ataraxia-v<version>-x86_64-pc-windows-msvc-setup.exe` (for you, or for every user),
or use the `.msi` for managed installs. The installer is not signed, so SmartScreen shows "More info
> Run anyway". WebView2 is installed along with it when the machine lacks it.

**Updates.** The app looks for a newer release a few seconds after it opens and every six hours. When there is
one, a card offers it, and "Update and restart" downloads it, checks its signature, installs it and opens the app
again. This works for the macOS app, the Windows installer and the Linux AppImage; a `.deb`, a `.rpm`, the
Homebrew formula or `cargo install` are updated the way you installed them.

**With Cargo** (the crate is `ataraxia-ide`; the binary it installs is `ataraxia`)

```bash
cargo binstall ataraxia-ide                                  # the prebuilt binary of this release
cargo install ataraxia-ide --locked --features custom-protocol   # or build it (needs the system libraries below)
```

You also need a coding agent: Claude Code, Codex, OpenCode, Grok Build (formerly Cursor) or Antigravity. With none installed, the app says what to install.

## Run it from the source code

Prerequisites:

- Node.js 22+ and pnpm 11+ (`corepack enable` gives you pnpm)
- Rust 1.85+ (`cargo` / `rustc` on `PATH`; Homebrew Rust works if rustup cannot reach `static.rust-lang.org`)
- The Tauri system libraries for your OS:
  - **macOS:** `xcode-select --install`, and CMake (`brew install cmake`)
  - **Debian, Ubuntu:** `sudo apt install build-essential cmake libclang-dev curl wget file patchelf pkg-config libxdo-dev libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev`
  - **Fedora:** `sudo dnf install @development-tools gcc-c++ cmake clang-devel openssl-devel gtk3-devel webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel patchelf`
  - **Arch:** `sudo pacman -S --needed base-devel cmake clang webkit2gtk-4.1 gtk3 libayatana-appindicator librsvg xdotool openssl patchelf`
  - **Windows:** the Visual Studio Build Tools with the "Desktop development with C++" workload (it brings CMake) and LLVM (`winget install LLVM.LLVM`; whisper.cpp's bindings are generated with it), Rust with the MSVC toolchain, and WebView2 (already there on Windows 11)

```bash
git clone https://github.com/myrk-kale/ataraxia.git
cd ataraxia
pnpm install
pnpm tauri dev      # the app, with hot reload (needs a coding agent installed to chat)
```

To build what the release builds (the installers land in `src-tauri/target/release/bundle/`):

```bash
pnpm tauri build                    # the packages for this system
pnpm tauri build --bundles deb,rpm  # or choose them: app, dmg, deb, rpm, appimage, nsis, msi
src-tauri/target/release/ataraxia   # the release binary; `ataraxia --version` prints its version
```

Frontend only (the browser gets a built-in Tauri mock, dev builds only, so the UI renders with sample data):

```bash
pnpm dev
# http://localhost:1420/?state=empty|fresh|permission|working|restored previews other chat states
```

The checks the CI runs:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
cd src-tauri && cargo fmt --check && cargo test && cargo check
```

`pnpm build` writes the interface to `src-tauri/web/`, which the Rust binary embeds and the published crate carries.
Connector tests use scripted stand-ins for the provider CLIs (`src-tauri/tests/fixtures/*.py`, needs `python3`); no real CLI is executed.

## More

- [Reference](docs/reference.md): what each part does in detail, how it is built, every shortcut.
- [Scheduled work](docs/scheduled-work.md): automations and persistent bots, what they run and what they leave out.
- [Remote mode](docs/remote.md): pairing, the keys, what a phone may ask and what is not protected.
- [Releasing](docs/RELEASING.md): how a release is cut, and how to rehearse one.
- [Design direction](DESIGN.md) and the [changelog](CHANGELOG.md).

## License

MIT. See [`LICENSE`](./LICENSE).

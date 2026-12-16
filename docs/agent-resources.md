# Agent resources

Ataraxia provides portable skills, MCP servers, and workspace instructions to every agent
harness. Provider user and project customizations are isolated from Ataraxia sessions, while the
provider's authentication remains available.

## Chat input

`@` searches files from the active workspace. It accepts `*`, `**`, and `?` glob wildcards and
expands matching files when the message is sent. `/` contains only Ataraxia's `/help`, `/new`,
`/compact [instructions]`, `/handoff` (the chat's model writes a handoff of the conversation), `/stop`, and `/pet` (shows or hides the companion) commands; unsupported compaction options are reported for
the active agent.

## Skills

Use the open Agent Skills layout:

```text
~/.agents/skills/<skill-id>/SKILL.md
<repository>/.agents/skills/<skill-id>/SKILL.md
```

Each `SKILL.md` uses YAML frontmatter with a directory-matching, lowercase `name` and a `description`,
followed by Markdown instructions. The repository definition takes precedence when a user and
repository skill share an ID. Supporting files stay beside `SKILL.md` and paths in the skill remain
relative to it.

## MCP servers

User servers go in `$XDG_CONFIG_HOME/ataraxia/mcp.json` (default `~/.config/ataraxia/mcp.json`).
Repository servers go in `.mcp.json` at the repository root. Both files use the standard
`mcpServers` object:

```json
{
  "mcpServers": {
    "local-tools": {
      "command": "node",
      "args": ["./tools/mcp-server.mjs"],
      "env": { "WORKSPACE": "." }
    }
  }
}
```

Repository entries override a user entry with the same server name. Use normal MCP stdio fields
(`command`, `args`, `env`, `cwd`) or remote server fields (`url`, `headers`, and `type` `sse` for
the older transport). The config is read the way the harnesses read it:

- `${VAR}` and `${VAR:-default}` are expanded in `command`, `args`, `env`, `cwd`, `url` and
  `headers`, from Ataraxia's own environment. An app opened from the Dock does not see the
  variables of your shell, and a server that fails names the variables that had no value.
- `~/` in `command`, `args` and `cwd` is your home folder, and a relative `cwd` is under the chat's
  folder.
- Codex's `bearer_token_env_var`, `http_headers` and `env_http_headers` become headers.
- `type` may be `stdio`, `http`, `streamable-http` or `sse`. A remote server with no `type` that
  refuses the first POST is tried over the older SSE transport, as the MCP spec says a client does.

**Ataraxia runs the servers, not the agent's harness.** No harness (Claude Code, Codex, OpenCode,
Grok Build or Antigravity) is given your servers. Each chat gets two servers of the app's own, both
on the local API with the chat's token: `ataraxia` (memory, chats, browser, questions) and
`ataraxia-mcp`, which reaches your servers through these tools:

- `list_tools`: every server of the chat, its status and its tools in a line each; with `server`,
  that server's tools with their input schemas; with `tool` as well, just that one.
- `call_tool`: calls a tool with `server`, `tool` and `arguments`, and gives back the server's own
  result (text, pictures, `isError`).
- `list_resources` and `read_resource`: a server's resources and resource templates, and the
  content of one. Text comes back as text and a picture as a picture. Other binary content is saved
  under the app's data folder (`mcp-files/<chat>`) and its path is given.
- `list_prompts` and `get_prompt`: a server's prompts, and the messages one makes with its
  arguments.

`list_tools` answers at once from what is known and starts nothing; a server whose tools were never
seen says so. Asking for that server (`list_tools` with `server`) starts it in the background and, if
it is not up within a few seconds, answers `starting`; `call_tool` waits the same short while and then
answers `server_starting` without having run the tool, while the start goes on (one start per server,
however many ask). `list_resources` and `list_prompts` behave the same way: a server that is slow to start is reported as `starting` in its entry while the others answer, and `read_resource` and `get_prompt` answer `server_starting`. The composer's pickers (`/` and `@mcp:`) list only what a running server offers and start nothing. Which tools of a server agents may use is the developer's to choose, in Settings > Skills & MCP > MCP servers > Edit: all of them (the default), only the ones ticked, or all but the ones ticked. The rule is kept per scope (global, workspace, project; the narrowest that has one applies), and a tool that is off is not in `list_tools`, is refused by `call_tool` with a reason, and is left out of the list the agent is told when it starts. A change reaches a chat that is running without restarting its server. Each chat has its own copy of each server, so chats of different workspaces never share a process, a connection or a call; a server's sign-in is refreshed one at a time, and only the calls to that server wait for it. Settings → MCP processes shows it as Starting, and Stop ends a running process;
the next use starts it again. `npx` servers get `npm_config_prefer_offline=true` unless their config
sets it, so a cached package starts without waiting on the registry.

`list_tools` also gives each server's own instructions (what a harness would put in its system
prompt) and what it says about itself. The same is open to scripts as `GET /v1/mcp/tools`,
`POST /v1/mcp/call`, `GET /v1/mcp/resources`, `GET /v1/mcp/resource`, `GET /v1/mcp/prompts` and
`POST /v1/mcp/prompt`. What this changes:

- A server starts on the chat's first call to it, not with the agent, so a chat with ten servers
  does not start ten processes it may never use.
- A local server that failed to start (an `npx` that could not download, say) or exited is started
  again on the next call. The agent is told why it failed, in the server's own words.
- A remote server that forgot its session gets a new one, and the call goes through.
- For a server Ataraxia signs in to, each call carries the sign-in as it stands at that moment. It
  is renewed when it ran out or the server refused it. So a sign-in made while a chat runs works in
  that chat at once, and no access token is written to a file or given to a process.
- The tools of each server are kept on disk once seen. A new chat is told, in its first message,
  which servers there are and what their tools are called, before any of them ran.
- A server added, changed or switched off in Settings reaches a running chat on its next call. A
  restarted agent (a new model, say) keeps the servers whose config did not change running.
- Stopping the chat's turn or cancelling the gateway request sends a cancellation to the
  server. Tool calls also have a 10-minute timeout.
- The app answers `ping` and `roots/list` with the chat's folder. When a server asks a question
  during an active chat turn, Ataraxia shows it in the chat (MCP elicitation).
- Streamable HTTP can receive notifications on a separate GET connection. For a dropped answer
  stream, Ataraxia uses `Last-Event-ID` when the server supplied an event ID. The app reports a
  lost tool call if the response cannot be resumed and avoids repeating its POST.
- An older server that refuses the newest protocol version is asked again with an older one. A
  server that prints other things or bytes that are not UTF-8 on its output still works.
- A read-only chat (an investigation) can call only the tools that declare `readOnlyHint`.

Open the `/` picker for prompts (`/mcp__server__prompt`). For a prompt with one argument, type its
value after the command. For multiple arguments, supply a JSON object keyed by argument name.
The chat keeps the command you typed and sends the expanded prompt to the agent. Use `@mcp:` to
find a resource by name or URI and insert a reference the agent can read through the gateway.
Opening a picker can connect to configured servers to discover their prompts or resources.

Clients that support native MCP resources can subscribe on `ataraxia-mcp`. The gateway lists
concrete resources, assigns each a URI scoped to its upstream server, and forwards updates through
the authenticated GET event stream. It restores upstream subscriptions when the server reconnects.
A client can unsubscribe at any time. The gateway keeps subscriptions in memory for the active chat.

Text sampling is optional. Set these variables in the environment that launches Ataraxia:

- `ATARAXIA_MCP_SAMPLING_URL` is the full Chat Completions endpoint URL for an OpenAI-compatible
  model. HTTPS is required outside localhost.
- `ATARAXIA_MCP_SAMPLING_MODEL` is the model ID to use.
- `ATARAXIA_MCP_SAMPLING_TOKEN` is the optional bearer token for that endpoint.

Once configured, a server can ask to sample during an active chat turn. Ataraxia shows the proposed
input and model destination for approval, then asks again before sharing the model output. It sends
the request's text messages and optional system prompt. It uses the configured model and keeps the
chat's transcript out of the request. This integration supports text without tools and caps each
completion at 4,096 tokens.

Calling a tool through `call_tool` asks for approval like any tool of an MCP server; Codex's request
to approve one (an MCP elicitation) is shown in Ataraxia. Claude Code runs the tools that only read
(`list_tools`, `list_resources`, `read_resource`, `list_prompts`, `get_prompt`) without asking. Settings → MCP processes lists the servers of the running chats:
running (with its PID, and Stop, after which the next call starts it again), not started, remote,
or failed with the reason.

For OAuth servers such as Notion or Metabase, use **Settings → Skills & MCP → MCP servers → Sign in**
and complete authorization in the browser. When a server refuses the sign-in, the agent is told to
ask you to sign in again in Ataraxia instead of looking in its own settings. Sign-in supports HTTPS
MCP servers that publish OAuth metadata, support S256 PKCE, and allow dynamic client registration.
A server with an `Authorization` header of your own is sent that header as it is.

## Subagents of other harnesses

The agent of a chat can call on an agent of another harness (or of its own kind) through the `ataraxia` MCP server:

- `subagent_harnesses`: the harnesses there are, and whether each can be started on this machine.
- `subagent_run(harness, task, name?, model?, mode?, wait_seconds?)`: starts a subagent with a task. It has not seen the
  chat, so the task has to say everything. It works in the chat's checkout, **read-only** unless `mode` is `edit`, and
  then it asks the developer for permissions as any agent does (the request is on the subagent's conversation, among the
  chat's subagents). The call waits for the answer up to `wait_seconds` (default 120, at most 900). With `0`, or when
  the time runs out, the subagent goes on in the background and, when it ends, its answer is queued for the chat as a
  `[Subagent update]` message (shown as a line, with the answer to open), which wakes the agent if it is idle. An answer
  the agent has already been given in a call is not sent again.
- `subagent_check(id?, wait_seconds?)`: how each of the chat's subagents stands, or one, waiting for it if asked.
- `subagent_message(id, text, wait_seconds?)`: a follow-up to one that has answered, in the same conversation.
- `subagent_stop(id)`.

A subagent is a hidden conversation on its harness, listed among the chat's subagents (the developer can read it and
write to it) and with a BTW task, which is where permission requests are answered. It cannot start subagents of its own
(one level), a chat has at most four working at once, one still working after 45 minutes is stopped, and stopping the
chat (or reaching a usage limit) stops them. A read-only token can only look (`subagent_harnesses`, `subagent_check`).
Subagents are not kept across a restart of the app: an id from before it is gone.

## Instructions

User-wide guidance goes in `$XDG_CONFIG_HOME/ataraxia/AGENTS.md`. Each repository of the chat's
workspace (the chat's own first) is read for the conventional `AGENTS.md` at its root and then for
`CLAUDE.md`, so a project that only has the one Claude Code reads is still understood by every agent.
Ataraxia introduces them to the agent at the start of a fresh process, each under the path it came from.
What the two files repeat is given once: a `CLAUDE.md` that is a link or a copy of `AGENTS.md`, or a
line of it that only imports `@AGENTS.md`, adds nothing. Keep each file below 64 KiB. A file edited
while a chat goes on is read the next time its agent process starts.

The Ataraxia configuration root contains `AGENTS.md` and `mcp.json`; skills stay in the standard
`~/.agents/skills` and repository `.agents/skills` locations so they remain portable between
compatible agent tools.

## Workspace folder

Each workspace has a folder of its own, `$XDG_CONFIG_HOME/ataraxia/workspaces/<workspace id>` (under
`~/.config` when the variable is not set), that belongs to no repository and that Ataraxia never shows:
there is no tree, tab or list for it. The agent of a chat is told its path at the start of a fresh process
and to keep there what is not a natural part of any repository (helper scripts, notes and plans, downloads,
generated data, throwaway experiments), in a subfolder for each subject, never what a repository needs and
no secrets. Because the developer cannot browse it, the agent is also told to say where it left something they
need, or to share it as a file. Every harness may write it, as it may the other repositories of the workspace:
it is passed as one more directory of the chat. The folder is made on first use, open to its owner alone, and
is deleted with the workspace. It sits outside the app's data folder on purpose: an agent that searches wide on
a Mac walks through `~/Library`, where macOS asks the developer to allow access to other apps' data.

## Provider isolation

Ataraxia gives each harness the servers and skills selected for the chat. It keeps the harness's
sign-in available and isolates provider configuration where the harness supports it.

Claude Code runs with no setting sources and a strict MCP configuration, and loads the selected
portable skills as a temporary session plugin. Skill commands use the `ataraxia:` namespace;
Claude's built-in skills may also remain available. Codex receives a private `CODEX_HOME` for each
chat with only the app's servers and the active account's credentials. Ataraxia disables native
project instructions, Codex apps and plugins, and enables the selected skills in the Codex catalog.
OpenCode gets the app's servers through ACP. Ataraxia disables project configuration, external
skills, Claude compatibility files and external plugins, then replaces the global config directory
with an empty per-chat directory. OpenCode denies skills by default and allows only the
Ataraxia-selected skill IDs.

Grok Build (`cursor-agent` or `grok`) and Antigravity (`agy`) have no switch to ignore their own
servers and skills, so each chat starts them with a home of its own: every entry of your home is a
link to the real one (so the sign-in, the shell's settings and every other tool's files are where
they were), except `~/.cursor/mcp.json`, `~/.cursor/skills`, `~/.cursor/rules`, `~/.cursor/plugins`,
`~/.claude/skills`, `~/.claude/plugins`, `~/.claude/agents`, `~/.claude/commands`,
`~/.claude/CLAUDE.md`, `~/.codex/skills`, `~/.codex/AGENTS.md`, `~/.gemini/skills`,
`~/.gemini/GEMINI.md` and the `mcp_config.json` files of `~/.gemini`. `~/.agents/skills` there holds
only the skills Ataraxia selected. A profile that sets `HOME` has its home linked the same way. The
agent's own commands run under that home too, so a file it creates directly in `~` stays in the
chat's home under the app's data folder. For Grok Build, Ataraxia disables the entries it finds in
the project's `.cursor/mcp.json` at chat startup. The disabled list lives in the chat's home.

For the Node-based `cursor-agent`, Ataraxia also restricts skill discovery to the files selected for
the chat. The restriction is loaded by that CLI before its ACP session opens and applies to its Node
workers. Workspace files and the CLI installation stay intact. Restart the harness when changing
the chat's skill selection. The separate native `grok` executable still handles workspace skill
discovery itself. MCP credentials in generated files are restricted to the current user on Unix systems.

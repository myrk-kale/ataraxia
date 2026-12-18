# Allowed commands

In Settings → Allowed commands, enable the filter and save. The first save downloads
parallax7 v0.7.0 from GitHub, verifies the archive against the pinned SHA-256 for
this platform and starts a test instance. A failure leaves the saved settings
unchanged. A turn in progress keeps its permissions. Before sending the next
message, Ataraxia restarts idle agents whose command settings changed. Each
new agent gets a private loopback gateway with a snapshot of the rules.

The simulator uses the unsaved rules and never runs the command. The default list
is shown in Settings. Add one rule per line, using literal words separated by
spaces. For example, `npm test` matches just those two arguments including the
program name. `cargo check *` also matches `cargo check --locked`. The trailing
asterisk matches zero or more whole arguments. A custom rule can allow flags
or paths that the defaults restrict. Broad rules can authorize scripts and
other executables indirectly.

The Rust matcher checks each part of a pipeline or command list, including
literal `sh -c` and `bash -c` scripts. It rejects dynamic expansion, redirection,
assignments, background jobs and unsupported syntax. It is conservative even
inside quotes. The matcher rejects explicit shell or environment overrides,
interactive input tools and PowerShell calls. Broad search flags and sensitive
paths are restricted by default. A match still has to pass the harness's own
permission checks.

## Harness sandboxes

The filter decides which commands the model may call. Where a command runs is
left to each harness's own sandbox, which Ataraxia turns on in every chat, and
each harness keeps its own automatic review:

| Harness | Sandbox | Review |
|---|---|---|
| Claude Code | `--settings` with `sandbox.enabled`. Bash may reach the Ataraxia API. With the filter on, `failIfUnavailable` stops a chat that cannot be sandboxed. | `auto` permission mode |
| Codex | `workspace-write`, or `read-only` for investigations | `auto_review` |
| Antigravity | `--sandbox` | its `auto` mode |
| Cursor | its default sandbox. A `~/.cursor/sandbox.json` with `insecure_none` is replaced in the chat's home by a copy with `workspace_readwrite`. | Ataraxia's rules and reviewer |
| Grok Build | `GROK_SANDBOX=workspace` | Ataraxia's rules and reviewer |
| OpenCode | Ataraxia's, on macOS. With the filter on elsewhere, OpenCode does not start. | Ataraxia's rules and reviewer. Its shell asks first, since OpenCode would otherwise run commands without asking. |

OpenCode has no sandbox of its own, so Ataraxia runs it in one that follows
Codex's `workspace-write`. OpenCode and the commands it runs may write only to
the chat's folders, the temporary folders and OpenCode's own data and caches.
A read-only chat cannot write to its folders. Writes to `.git/hooks` and
`.git/config` are refused, and credentials under the home (`~/.ssh`, `~/.aws`,
`~/.gnupg`, `~/.config/gh` and others) cannot be read. The network stays open
because OpenCode calls its provider from the same process.

Ataraxia's own tools (memory, decisions, tasks, chats, schedules and the rest
of the `ataraxia` server, plus listing what the developer's MCP servers offer)
are always allowed, in every harness. Calling a tool of one of the developer's
MCP servers, reading its resources or getting its prompts goes through the same
review as a command. Antigravity's `auto` mode passes MCP calls on to the
client, so Ataraxia's reviewer decides those on its side.

A launch profile that names its own sandbox flag or variable keeps its choice. A
harness asks before it reruns a command outside its sandbox, and that request
goes through the filter and the harness's review like any other. A repository's
`.cursor/sandbox.json` takes precedence over the home and is not changed.

## Filter coverage

The Wasm module checks supported shell tool calls in model responses. It buffers
fragmented calls before delivery. An unfinished batch, inconsistent call ID,
repeated JSON field or mismatch between accumulated and final arguments stops
delivery. The gateway permits up to 64 messages per batch and 1 MiB of state.
A denied call can interrupt the turn. Cursor
uses Connect inspection with standalone cursor-agent, which requires custom
endpoint support. Grok as a Cursor replacement is rejected. Claude uses the
Anthropic base URL, Codex uses the ChatGPT backend or OpenAI route according to
the API key environment, and Antigravity uses Cloud Code or Gemini. OpenCode
configures Zen, Go, OpenRouter, OpenAI, Anthropic and Google endpoints.

The desktop repeats the check on shell approval requests it receives. Custom providers, CLI versions
that ignore endpoint overrides, unknown tool schemas, local tools without a
permission request, MCP servers, shell aliases and subprocesses launched by
an allowed program can fall outside these checks. The harness sandbox still
limits what such a command can reach.
Default path checks are lexical and do not resolve symlinks.

## Development

Install the target with `rustup target add wasm32-unknown-unknown`. The desktop
build compiles the guest in packages/command-policy and embeds it. Run
`cargo test --locked --manifest-path packages/command-policy/Cargo.toml` to
exercise the matcher, Protobuf decoding, non-streamed responses and fragmented
events. After building the desktop, run
`node packages/command-policy/conformance.mjs` from the repository root.
This CI check loads the release Wasm directly, compares allowed and blocked
cases against independently labeled inputs and checks that accepted streams
preserve the buffered messages in order. The test strings are never executed.

For a local gateway smoke test, put the original platform ZIP under
`$PARALLAX_TEST_ROOT/parallax7/` and run
`cargo test --manifest-path src-tauri/Cargo.toml --lib adapters::agents::gateway::tests -- --ignored`.
The tests use a temporary directory for the executable and policy, start the
real gateway and test the five adapters with Python fixtures. The three ACP
adapters receive the same simulated permission request. These checks do not
verify a particular installed CLI version or authentication mode.

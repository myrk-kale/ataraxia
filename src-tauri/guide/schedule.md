# Coming back to something later

Some work waits on something else: a release that is still building, a deploy, a test run on
another machine, a retry in a few minutes. Instead of polling in a loop or asking the developer to
come back, schedule a message to yourself. Ataraxia keeps it and, when the time comes, sends it to
this chat as a new message that starts with `[Scheduled task <id>]`. You then do what it says.

This is the same for every agent (Claude, Codex, OpenCode, Cursor, Antigravity). Do not use your own scheduling tools
(cron, wakeups, `/loop`): they are turned off, and what they would create is lost when the agent
restarts. Ataraxia's schedule survives a restart of the app, a change of agent and a crash. The
developer sees what is scheduled in the chat, under the message box, and can cancel it there.

Read `api.md` first for the environment variables and how to call the API.

## Waiting on a command or a condition: monitors

To wait for something that takes a while (a CI run, a build, a deploy, a test run), register a
**monitor**. Ataraxia runs it outside your turn, shows it to the developer as "Waiting on: ...", and
when it ends, **whatever the reason**, it sends this chat a message that starts with
`[Monitor <id>]` and you get a turn. A monitor never ends silently:

| it ended because | the message says |
| --- | --- |
| the command finished with exit code 0, or the condition came true | `finished, exit code 0` / `condition met` |
| the command exited with another code | `failed, exit code N` |
| it ran out of time (it is stopped) | `timed out after N min` |
| you or the developer cancelled it | `cancelled` |
| the app was closed while it ran (monitors are not resumed) | `lost` |

Each message carries the end of the output (the last 40 lines). It is the same for every agent and
the ending is kept until this chat is running again, so a restart does not lose it.

```bash
curl -sS -X POST "$ATARAXIA_API_URL/v1/monitors" \
  -H "Authorization: Bearer $ATARAXIA_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d @- <<'JSON'
{"command": "gh run watch 123 --exit-status", "description": "release run 123", "timeout_minutes": 45}
JSON
```

Fields:

- `command` (required): run with the shell in this chat's folder, outside your turn. The monitor ends
  when it ends. (A watcher is fine *here*: it holds nothing of yours.)
- `description`: what you are waiting for, in a few words. The developer sees it.
- `until`: `true` when the command is a **check** instead: Ataraxia runs it again every
  `interval_seconds` (2 to 3600, default 15) and the monitor ends when it exits 0. Use it for a
  condition: `{"command": "test -f build/done.txt", "until": true}`.
- `timeout_minutes`: 1 to 240, default 30. A condition that can never come true ends by timeout and
  still wakes you. `pgrep -f "pytest -q"` as a check matches its own command line, so it is true at
  once and tells you nothing: wait on a process id, or on a line in an output file, instead.

At most 5 at once per chat. `GET /v1/monitors` lists them, `DELETE /v1/monitors/<id or its first 8
characters>` cancels one (you are sent the message of its ending too). When the message says it
timed out or was lost, check by hand whether what you waited for happened before you register
another.

### Not in the terminal

Do not wait in the terminal: `gh run watch`, `gh pr checks --watch`, `watch`, `tail -f`, any
`--watch` flag, `docker logs -f`, `while ...; do sleep N; done` and the like hold your turn until the
tool times out, the chat looks stuck, and nothing resumes you if the process dies. **Ataraxia
refuses them** when it is asked to approve the command, and tells you to use a monitor. The same
command inside a monitor is fine. When the developer asked for the exact command in the terminal, add
`# ataraxia:allow-watch` to it. Where an agent runs commands without asking for approval, nothing
refuses them, but the rule is the same.

Your harness's own background tasks and watches are not a replacement: they only wake you in the
harness that has them, and only while its process lives. Use the monitor.

## Create one

```bash
curl -sS -X POST "$ATARAXIA_API_URL/v1/schedules" \
  -H "Authorization: Bearer $ATARAXIA_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d @- <<'JSON'
{"prompt": "Check whether the release run 123 has finished, and report.", "in_minutes": 10}
JSON
```

Fields:

- `prompt` (required): what you will be told when it is time. Write it as a note to yourself with
  everything you will need, because you will not remember this conversation as it is now: what to
  check, with which command, and what to do with the result.
- `in_minutes`: wait this long, from 1 up to 10080 (7 days). Or `at`: an RFC 3339 time. Give one of
  the two.
- `every_minutes`: also run again at this interval. A recurring schedule stops by itself after 7
  days.

The answer is the schedule, with its `id`.

## Rules

- Schedule only what the developer asked for, or what they clearly expect you to follow up on
  (for example "tell me when the release is published"). Do not schedule on your own to keep busy.
- Prefer one schedule with a good `prompt` over many. A chat holds at most 20.
- When a check finds the work still not done, schedule the next check again, a little later, and
  say so in one line. When it is done, say it and do not schedule anything.
- A scheduled message waits in the queue while you are busy, and it is sent once when the agent is
  running again if the app was closed at the time. It is not repeated once per missed run.
- A recurring schedule does not pile up: if the last message of it has not been sent yet, the next
  one is skipped.

## List and cancel

```bash
curl -sS "$ATARAXIA_API_URL/v1/schedules" -H "Authorization: Bearer $ATARAXIA_API_TOKEN"
curl -sS -X DELETE "$ATARAXIA_API_URL/v1/schedules/<id or its first 8 characters>" \
  -H "Authorization: Bearer $ATARAXIA_API_TOKEN"
```

Cancel a schedule as soon as what it waits for is no longer needed.

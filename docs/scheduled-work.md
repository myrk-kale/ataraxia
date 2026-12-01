# Scheduled work

Open **Settings > Scheduled work**. Choose **Scheduled automations** for a fresh conversation on
each run, or **Persistent bots** for an ongoing objective and a conversation that is reused.

Create a project chat first. Its worktree, provider, model, effort, account and additional workspace
repositories become the job's saved configuration. The original chat can then be deleted without
losing the job. Every run operates in that existing worktree; it does not create an isolated checkout.
Do not schedule conflicting edits to the same worktree.

Give the job a name and instructions, choose its first run in your local time, and choose an elapsed
interval (15 minutes, an hour, 24 hours, seven days, or a custom number of minutes). An automation
can run once; a bot requires a repeating interval. Intervals are elapsed time, not calendar rules:
24 hours remains 24 hours across a daylight-saving change. Cron, calendar rules and remote hosts
are not supported by this local scheduler.

New jobs are paused. **Run now** starts one turn without enabling the schedule. **Enable** lets the
backend start it when due. Jobs run while Ataraxia is open, even if Settings is closed or another
workspace is selected. After reopening the app, a missed interval runs once, without a backlog of
missed runs. The Keep awake setting also covers enabled jobs.

A job never overlaps itself. A bot's conversation is shown as **Bot: name**; open it to give guidance
or answer a permission request. Bots receive their saved objective at each check, can use the same
MCP tools and project memory as other chats, and retain their conversation across app restarts.
The app schedules the checks; the bot should not create its own timers.

**Stop and pause** holds the conversation's queue, stops the current turn and disables later runs.
A failed or interrupted run also pauses its schedule. Inspect the conversation and any changes it
left before resuming. If its queue is held, open the bot chat and resume that queue before running
it again. A conversation deleted between checks is recreated from the saved configuration.

**Run history** retains the last 100 runs, with start/end times, outcome, errors and a link to the
conversation. Deleting a job deletes its schedule and history; chats and code remain.

The implementation was informed by Orca's scheduled automations and bots (stablyai/orca,
commit b4c71ee15cd04c658ba03f01bb1090edea63a579), adapted to Ataraxia's existing agent runtimes and
local persistence. External messaging connectors, remote hosts and Orca's calendar-rule syntax are
outside this implementation.

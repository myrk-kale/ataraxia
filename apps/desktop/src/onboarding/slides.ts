import type { SceneId } from "./scenes";
/** What a slide shows: an animation made for it (see scenes/), drawn in the interface's own colours. */
export type Visual = { scene: SceneId };

export type Slide = {
  id: string;
  /** The small label above the title: which part of the app this is. */
  eyebrow: string;
  title: string;
  /** The problem it solves, in a line. */
  problem: string;
  /** What to do with it: short, one idea each. */
  points: readonly string[];
  /** Keys worth knowing, shown as keycaps. */
  keys?: readonly { keys: readonly string[]; label: string }[];
  visual: Visual;
};

export const harnessRulesSlide: Slide = {
  id: "harness-permissions",
  eyebrow: "Agent permissions",
  title: "Your agents keep their own permissions",
  problem: "Ataraxia's sandbox got in the way of logins, keychains and the tools you already had set up.",
  points: [
    "Each agent runs with its own permissions and approval flow again, and your terminal is your normal shell",
    "The workspace sandbox, run_outside_sandbox and the automatic worktree for each chat are gone",
    "Ataraxia's features stay: its tools over MCP, terminal tabs, Plan & Execute, checks and Multitask",
  ],
  visual: { scene: "harness-permissions" },
};

export const terminalTabsSlide: Slide = {
  id: "terminal-tabs",
  eyebrow: "Workspace terminal",
  title: "Keep a server running while you test",
  problem: "A long-running command used to tie up the only terminal in a worktree.",
  points: [
    "Select + to open another shell in the same worktree",
    "Hide the panel to keep every shell running, or close a tab to stop just that shell",
    "On macOS, CLI sign-in links can open in your default browser",
  ],
  visual: { scene: "terminal-tabs" },
};

export const rulesSendNowSlide: Slide = {
  id: "rules-send-now",
  eyebrow: "Automation",
  title: "A rule can skip the queue",
  problem: "A /compact meant for right now waited behind every message you had lined up.",
  points: [
    "Tick Send now on a rule's message, skill or MCP tool call",
    "The turn the agent is on stops and the rule's message goes ahead",
    "What you had queued stays in the queue, and a held queue stays held",
  ],
  visual: { scene: "rules-send-now" },
};

export const remoteModesSlide: Slide = {
  id: "remote-modes",
  eyebrow: "Remote",
  title: "Plan & Execute and Multitask on your phone",
  problem: "From the phone a chat could only chat: planning a change or splitting it meant going back to the computer.",
  points: [
    "Pick the mode above the message box",
    "Read the plan, comment on a selection, execute it, and open each Virtual PR's diff",
    "Follow a Multitask run's workers and what they said, open one, and end the run",
  ],
  visual: { scene: "remote-modes" },
};

export const SLIDES: readonly Slide[] = [
  {
    id: "welcome",
    eyebrow: "Welcome",
    title: "Agents write fast. You decide what ships.",
    problem: "Ataraxia is where you work with coding agents and keep up with what they change.",
    points: ["Talk to your agent in a chat", "Review only what matters", "Keep every decision and the reason for it"],
    visual: { scene: "welcome" },
  },
  {
    id: "workflow",
    eyebrow: "The flow",
    title: "A session, start to finish",
    problem: "A long diff read top to bottom hides the one change that matters.",
    points: ["Ask the agent for the work", "Open the review queue: the riskiest changes come first", "Settle the decisions it left to you", "Commit with the reasons on record"],
    visual: { scene: "workflow" },
  },
  {
    id: "chat",
    eyebrow: "Chat",
    title: "One chat, any agent",
    problem: "Every agent has its own window, its own habits and its own account.",
    points: [
      "Claude Code, Codex, OpenCode, Grok Build (formerly Cursor) and Antigravity in the same place",
      "Keep typing while it works: messages queue, and you can reorder or pause them",
      "Attach images, PDF, Word, Excel and PowerPoint files, and pick the account right next to the model",
      "Fork from any reply, or open a chat in a window of its own to follow two agents",
    ],
    visual: { scene: "chat" },
  },
  {
    id: "chat-branches",
    eyebrow: "Chats",
    title: "One checkout for each chat",
    problem: "Two chats on the same checkout switch each other's branch under their feet.",
    points: [
      "Pick a branch in the chat's selector: Ataraxia opens its worktree, or creates one with Parhel when none exists",
      "A branch another chat is using is never switched; that chat keeps its files",
      "The + button still starts a chat on the selected checkout when you want to share it",
    ],
    visual: { scene: "chat-branches" },
  },
  {
    id: "chat-changes",
    eyebrow: "Chat",
    title: "What the agent changed, right in the chat",
    problem: "When an agent finishes, you want to know which files it touched without leaving the conversation.",
    points: [
      "When the work ends and nothing is queued, the chat lists the files changed since the last list it showed",
      "Click a file to see its hunks, before and after side by side; a big change opens in a window that scrolls",
    ],
    visual: { scene: "chat-changes" },
  },
  {
    id: "chat-handoff",
    eyebrow: "Chat",
    title: "A handoff when you ask, no endless thinking",
    problem: "Changing agent should not cost a model call, and a model should not think forever.",
    points: [
      "Switching agent only saves the conversation for the new one; type /handoff, like /compact, to have the model write a note",
      "A model that reasons for five minutes with nothing else said is stopped, and told to continue",
    ],
    visual: { scene: "handoff-command" },
  },
  {
    id: "antigravity-review",
    eyebrow: "Antigravity",
    title: "Automatic permission review in Antigravity",
    problem: "Antigravity reviews commands on its own, but external MCP calls needed Ataraxia's context and built-in tools should never block.",
    points: [
      "Antigravity keeps its native sandbox and Auto mode for commands and file edits",
      "Built-in Ataraxia tools such as memory and code graph run automatically",
      "External MCP calls are reviewed in the context of the chat, and refusals return to the agent without stopping its turn",
    ],
    visual: { scene: "antigravity-review" },
  },
  {
    id: "antigravity-quotas",
    eyebrow: "Antigravity",
    title: "Antigravity usage limits in the chat header",
    problem: "You had to open the Antigravity CLI to see how much quota was left.",
    points: [
      "Open the usage indicator to see five-hour and weekly limits by model group",
      "The figures follow the chat's account profile",
      "Antigravity CLI 1.5.22 or later is required",
    ],
    visual: { scene: "antigravity-quotas" },
  },
  {
    id: "multitask",
    eyebrow: "Multitask",
    title: "Many agents, one request",
    problem: "A big change, done one step after another by one agent, takes all afternoon.",
    points: [
      "Pick Multitask beside the message field: the chat becomes a manager that splits the work",
      "Each worker gets its own chat and worktree, and they tell each other what they decided",
      "Follow them in that chat, in the row where subagents are: a ring shows who is working, waiting or done",
      "The manager merges, runs the checks and reports to you",
    ],
    visual: { scene: "multitask" },
  },
  {
    id: "agent-updates",
    eyebrow: "Agents",
    title: "Your agents, kept current",
    problem: "An agent you installed months ago does not tell you it has a better version.",
    points: [
      "A card says when Claude Code, Codex, OpenCode or Cursor has a newer version, and which one",
      "Update runs what that agent offers and shows its output; Later puts that release off",
      "More > Agent updates brings the card back",
    ],
    visual: { scene: "agent-updates" },
  },
  {
    id: "review",
    eyebrow: "Code review",
    title: "A queue ranked by risk",
    problem: "Nobody reads 40 files with the same attention.",
    points: [
      "Each changed function is scored 0 to 100 from the syntax tree and git, with the reasons listed",
      "Flip old and new with Alt+V, and comment on any line",
      "Let a subagent order the queue and leave out what needs no review",
    ],
    visual: { scene: "review" },
  },
  {
    id: "decisions",
    eyebrow: "Decisions",
    title: "Choices get a verdict, not just a diff",
    problem: "The reasons behind a change are lost the moment it is merged.",
    points: ["Choices that deserve your say become threads", "Approve, push back or ask the agent why", "Link the commits that follow from each one"],
    visual: { scene: "decisions" },
  },
  {
    id: "btw",
    eyebrow: "BTW",
    title: "Ask on the side, from anywhere",
    problem: "A quick question should not derail the agent's work.",
    points: ["It knows what you have open: the file, the decision", "Read-only by default, and the main agent hears a short summary", "A private one never reaches the main chat"],
    keys: [
      { keys: ["Ctrl/⌘", "K"], label: "BTW" },
      { keys: ["Ctrl/⌘", "Shift", "K"], label: "Private BTW" },
    ],
    visual: { scene: "btw" },
  },
  {
    id: "browser",
    eyebrow: "Browser",
    title: "A browser your agent can use",
    problem: "Agents guess at web pages they cannot see.",
    points: [
      "Tabs, a console, a network panel and history, with a live preview that floats over the chat",
      "The agent clicks with a visible mouse; you watch, or take over",
      "It reads the page's own HTTP calls, so a job becomes a script instead of a thousand clicks",
      "Each workspace has its own tabs; the agent's keep their own cookies, yours are shared only when you say so",
    ],
    keys: [{ keys: ["Ctrl/⌘", "Shift", "L"], label: "Browser" }],
    visual: { scene: "browser" },
  },
  {
    id: "memory",
    eyebrow: "Memory and tasks",
    title: "What you teach once, every agent knows",
    problem: "Each chat starts from zero, and the same correction is made again.",
    points: [
      "A memory shared by every chat and agent: preferences, causes, decisions",
      "Numbered tasks: say “#12” and the agent reads it",
      "An agent can ask to be woken later, to check a deploy or retry",
    ],
    keys: [
      { keys: ["Ctrl/⌘", "Shift", "G"], label: "Memory graph" },
      { keys: ["Ctrl/⌘", "T"], label: "Tasks" },
    ],
    visual: { scene: "memory" },
  },
  {
    id: "context",
    eyebrow: "Always in mind",
    title: "Two notes the agent never forgets",
    problem: "An agent has to search its memory, and a new chat does not remember who you are.",
    points: [
      "About you (every workspace) and a Journal (each workspace) are always in front of the agent",
      "The agents rewrite them as they learn, within a size limit, without overwriting each other",
      "Read, edit, restore an earlier version or switch each one off in Settings > Memory",
    ],
    visual: { scene: "context" },
  },
  {
    id: "automate",
    eyebrow: "Automation",
    title: "Let it run while you are away",
    problem: "Some work repeats, and some limits run out at the worst moment.",
    points: [
      "Scheduled work: automations that start a fresh chat, and bots that keep their objective between checks",
      "Rules: IF the limit, the context or the queue reaches a point, THEN send a message, run a skill or a command",
      "The usage limit guard stops every chat at a level you pick; each chat's own model writes its handoff",
    ],
    visual: { scene: "rules" },
  },
  rulesSendNowSlide,
  {
    id: "monitors",
    eyebrow: "Waiting",
    title: "Waiting that always wakes the agent",
    problem: "An agent watching a CI run in the terminal holds the chat, and is lost if anything dies.",
    points: [
      "Agents register a monitor for a CI run, a build or a deploy: Ataraxia waits outside their turn",
      "“Waiting on” shows above the message box, and you can stop it",
      "When it ends, for any reason, the agent gets a message and a turn, even after a restart",
    ],
    visual: { scene: "monitors" },
  },
  {
    id: "mcp",
    eyebrow: "MCP servers",
    title: "Your MCP servers, run by Ataraxia",
    problem: "A server that fails to start, dies or needs signing in again stays broken until the chat restarts.",
    points: [
      "Every chat reaches your servers through the app, whatever its agent",
      "A server starts on the first call, and starts or signs in again on the next one if it failed",
      "Settings > MCP processes shows each one as running, not started, remote or failed, with the reason",
      "Choose which tools of each server agents may use: all, only some, or all but some",
    ],
    visual: { scene: "mcp" },
  },
  {
    id: "remote",
    eyebrow: "Remote",
    title: "Your chats, from your phone",
    problem: "An agent that stops to ask for permission waits until you are back at the computer.",
    points: [
      "Settings > Remote: scan the QR code or open the link, confirm six digits here, and reach chats even while idle",
      "Pick a workspace, follow its chats, answer questions, stop agents; grant full desktop access to use windows and the browser",
      "Get a notification when an agent needs you: a permission, a question or a paused queue, end to end encrypted",
      "No account: host keys stay on this computer in a file only you can read, encrypted end to end with post-quantum cryptography",
    ],
    visual: { scene: "remote-phone" },
  },
  {
    id: "remote-switch",
    eyebrow: "Remote",
    title: "Change agent or profile from the phone",
    problem: "A chat on the phone should not be stuck with the agent and account it started with.",
    points: [
      "In an existing chat, pick another agent or profile from the composer, once the current turn has ended",
      "Leave the app and come back within five minutes: the connection is picked up again, not shown as offline",
    ],
    visual: { scene: "remote-agent" },
  },
  remoteModesSlide,
  harnessRulesSlide,
  terminalTabsSlide,
  {
    id: "agent-checks",
    eyebrow: "Checks",
    title: "Checks your repository keeps for agents",
    problem: "A rule the team never wrote down gets broken by every new chat.",
    points: [
      "Put linters (ast-grep rules) and judges (a criterion in Markdown) in .agents/ and the agent is held to them",
      "Linters run on the files it changed at the end of each turn; errors go back to it at once",
      "A Checks panel in the chat counts them and shows how the last pass went",
    ],
    visual: { scene: "agent-checks" },
  },
  {
    id: "chat-checklist",
    eyebrow: "Chat",
    title: "A checklist the agent keeps",
    problem: "A model that stops early leaves half of what you asked undone, and you notice later.",
    points: [
      "The agent writes what you asked and its steps; a quiet 2/5 above the message box opens the list",
      "If a turn ends with steps still open, it is told so and carries on, up to three reminders",
      "Cancelling, or ending on a question to you, silences the reminder",
    ],
    visual: { scene: "chat-checklist" },
  },
  {
    id: "manager-delegates",
    eyebrow: "Multitask",
    title: "A Multitask manager that delegates",
    problem: "A manager that started coding itself left its workers idle, and could end the run on its own.",
    points: [
      "The manager plans in a few lines and hands every part to a worker, even a single one",
      "Workers start on a cheaper model of the manager's agent; the manager can pick another",
      "When the work is merged it clears the finished workers; only you end the run",
    ],
    visual: { scene: "manager-delegates" },
  },
  {
    id: "plan-and-execute",
    eyebrow: "Plan & Execute",
    title: "Plan first, review before a line changes",
    problem: "A large change started straight from a prompt is hard to steer once the agent is ten files in.",
    points: [
      "Pick Plan & Execute beside the message box: the agent maps the change into small semantic steps before editing",
      "Select any part of the plan to leave comments and ask for revisions, or open its HTML diagrams fullscreen",
      "Approve the plan to let the agent carry out each step on its own",
    ],
    visual: { scene: "plan-and-execute" },
  },
  {
    id: "virtual-prs",
    eyebrow: "Plan & Execute",
    title: "One Virtual PR for every step",
    problem: "Reviewing one giant diff at the end hides which change belonged to which part of the plan.",
    points: [
      "Ataraxia snapshots each repository around every step and turns each completed step into a Virtual PR",
      "Open any step to inspect its files side by side and attach comments to specific lines right from the chat",
      "When all steps finish, an integration pass runs the final checks and hands you the full summary",
    ],
    visual: { scene: "virtual-prs" },
  },
  {
    id: "yours",
    eyebrow: "Make it yours",
    title: "Quick to move, easy on the eyes",
    problem: "A tool you live in should fit the way you work.",
    points: ["Themes, light and dark, fonts and sounds", "An optional manta that floats above your screen and knocks on the glass only when an agent is waiting for you", "Dictate a message instead of typing it", "Search every chat, decision and file in one place"],
    keys: [
      { keys: ["Shift", "↑/↓"], label: "Next space" },
      { keys: ["Ctrl/⌘", "B"], label: "Search" },
      { keys: ["Ctrl/⌘", "Shift", "M"], label: "Dictate" },
    ],
    visual: { scene: "yours" },
  },
];

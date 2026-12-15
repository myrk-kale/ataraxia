import type { Slide } from "../onboarding/slides";

/**
 * What is new since the welcome tour was last written, one page for each thing, newest first. Pages are
 * independent: each has its own id, remembered once seen (see ./store), so a release adds pages at the
 * top and never touches the ones before. An id is never reused for something else.
 *
 * Each release adds its pages here and the same things to ../onboarding/slides.ts, for whoever arrives later.
 */
export const PAGES: readonly Slide[] = [
  {
    id: "remote-phone",
    eyebrow: "New in 0.46",
    title: "A phone app that feels like one",
    problem: "Remote on the phone showed every workspace at once and gave you no way to tidy the list or see your limits.",
    points: [
      "Pick the workspace on the phone: sessions and new chats stay inside it",
      "Hold a session to select several; pin them, hide them on the phone with Undo, or stop the agents",
      "Provider limits and context fill sit in the chat header, as on the desktop",
      "Pull down to refresh, share a conversation as a file, and choose an accent colour",
    ],
    visual: { scene: "remote-phone" },
  },
  {
    id: "remote-desktop",
    eyebrow: "New in 0.45",
    title: "Your desktop, from your phone",
    problem: "Remote access was limited to chats when you needed the rest of your workspace.",
    points: [
      "Grant full desktop access to a paired device in Settings > Remote",
      "Open independent windows, choose folders and interact with the browser from your phone",
      "Unlock once per connection; devices without full access keep their chat view",
    ],
    visual: { scene: "remote-desktop" },
  },
  {
    id: "chat-branches",
    eyebrow: "New in 0.44",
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
    id: "remote",
    eyebrow: "New in 0.43",
    title: "Your chats, from your phone",
    problem: "An agent that stops to ask for permission waits until you are back at the computer.",
    points: [
      "Settings > Remote: scan the QR code or open the link, confirm six digits here, and reach chats even while idle",
      "Follow every chat, answer a question, stop an agent or start a chat; allowing a command asks for face or fingerprint",
      "No account. Host keys stay on this computer in a file only you can read, with end-to-end post-quantum encryption straight to the computer",
    ],
    visual: { scene: "remote" },
  },
  {
    id: "antigravity-review",
    eyebrow: "New in 0.42",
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
    eyebrow: "New in 0.42",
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
    id: "subagents",
    eyebrow: "New in 0.40",
    title: "Agents that call on other harnesses",
    problem: "One harness cannot ask another for a second opinion, or hand it a piece of the work, without you copying between chats.",
    points: [
      "An agent starts a subagent of Claude Code, Codex, OpenCode, Grok Build or Antigravity with a task, in the same checkout",
      "Read-only by default; when it may edit it asks you for permissions as usual",
      "Its answer comes back in the call, or wakes the agent when it ends; you read it among the chat's subagents",
    ],
    visual: { scene: "subagents" },
  },
  {
    id: "mcp-tools",
    eyebrow: "New in 0.39",
    title: "Choose which tools agents may use",
    problem: "An MCP server hands an agent every tool it has, the one that deletes things included.",
    points: [
      "In a server's Edit window: all tools (the default), only the ones you tick, or all but the ones you tick",
      "A tool that is off is not listed to the agent and is refused if it tries; changes apply to a running chat",
      "The list of tools comes from the server on Reload; listing the servers no longer waits for a slow one",
    ],
    visual: { scene: "mcptools" },
  },
  {
    id: "browser-workspace",
    eyebrow: "New in 0.39",
    title: "A browser for each workspace",
    problem: "Every workspace listed every tab, and the agent's preview showed up in all of them.",
    points: [
      "A workspace lists only its own tabs, and remembers which one was in front",
      "The agent's thumbnail and the \"an agent is using the browser\" notice show only for that workspace's agents",
      "An agent reaches only the tabs of its own workspace",
    ],
    visual: { scene: "browser" },
  },
  {
    id: "handoff",
    eyebrow: "New in 0.39",
    title: "A handoff the model writes itself",
    problem: "When a limit stops the chat or you switch agent, the next one starts without knowing what was done, and nothing says a handoff exists.",
    points: [
      "The chat's own model writes it behind the working dots; a line in the history says it is saved",
      "The next message, even in another agent, carries it and says where the whole conversation is",
      "If the model cannot, Ataraxia makes a note and tells the next agent how to read the chat a piece at a time",
    ],
    visual: { scene: "handoff" },
  },
  {
    id: "mcp",
    eyebrow: "New in 0.38",
    title: "Your MCP servers, run by Ataraxia",
    problem: "A server that fails to start, dies or needs signing in again stays broken until the chat restarts.",
    points: [
      "Every chat reaches your servers through the app, whatever its agent",
      "A server starts on the first call, and starts or signs in again on the next one if it failed",
      "Settings > MCP processes shows each one as running, not started, remote or failed, with the reason",
      "Prompts appear under / and resources under @mcp:",
    ],
    visual: { scene: "mcp" },
  },
  {
    id: "monitors",
    eyebrow: "New in 0.37",
    title: "Waiting that always wakes the agent",
    problem: "An agent watching a CI run in the terminal holds the chat, and is lost if anything dies.",
    points: [
      "Agents register a monitor for a CI run, a build or a deploy: Ataraxia waits outside their turn",
      "“Waiting on” shows above the message box, and you can stop it",
      "When it ends, for any reason, the agent gets a message and a turn, even after a restart",
      "Watchers like gh run watch, --watch and tail -f are refused in the terminal",
    ],
    visual: { scene: "monitors" },
  },
  {
    id: "context",
    eyebrow: "New in 0.37",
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
    id: "manta",
    eyebrow: "New in 0.36",
    title: "A manta swims behind the glass",
    problem: "A companion should keep you company, not call for attention.",
    points: [
      "It floats above every window, in a small glass pool that you can drag anywhere",
      "When an agent waits for you, it knocks on the glass: a question or a permission, one at a time",
      "Colour, glass or satin finish and wing markings are in Settings > Companion",
    ],
    visual: { scene: "manta" },
  },
  {
    id: "windows",
    eyebrow: "New in 0.32 to 0.34",
    title: "Two chats, two windows",
    problem: "Following two agents in one window means squeezing both.",
    points: [
      "Open a chat in a window of its own from the Sessions list, or open another window",
      "Fork from any reply to continue in a new chat, in any agent, with the conversation up to there",
      "The Sessions list shows which chats work, wait for you, failed or finished",
      "Show the repository's folder in your file manager",
    ],
    keys: [
      { keys: ["Ctrl/⌘", "Shift", "N"], label: "New window" },
      { keys: ["Ctrl/⌘", "Shift", "O"], label: "Show folder" },
    ],
    visual: { scene: "windows" },
  },
  {
    id: "multitask",
    eyebrow: "New in 0.28 to 0.34",
    title: "Many agents, one request",
    problem: "A big change done by one agent, one step after another, takes all afternoon.",
    points: [
      "Pick Multitask beside the message field: the chat becomes a manager and splits the work",
      "Each worker has its own chat and worktree, and they tell each other what they decided",
      "The Workbench draws them as drops of liquid, with messages crossing between them",
      "The manager merges, runs the checks and reports to you",
    ],
    keys: [{ keys: ["Ctrl/⌘", "Shift", "E"], label: "Workbench" }],
    visual: { scene: "multitask" },
  },
  {
    id: "scheduled",
    eyebrow: "New in 0.31",
    title: "Work that starts by itself",
    problem: "Some jobs are the same every morning, and you are not there to ask.",
    points: [
      "Automations start a fresh chat on a schedule, and bots keep their objective between checks",
      "Run one now, pause it, edit it, and read what each run did",
      "They run while Ataraxia is open, and a failed run pauses instead of repeating itself",
    ],
    visual: { scene: "scheduled" },
  },
  {
    id: "rules",
    eyebrow: "New in 0.29",
    title: "IF this, THEN that, and a guard on your limits",
    problem: "You find out the five-hour limit is gone when an agent stops halfway.",
    points: [
      "Rules in Settings: when the limit, the context or the queue reaches a point, send a message or run a skill",
      "The usage limit guard stops every chat at a level you choose and writes a handoff for each",
      "Drag the queued messages to put them in another order",
    ],
    visual: { scene: "rules" },
  },
  {
    id: "files",
    eyebrow: "New in 0.24 and 0.25",
    title: "Hand the agent a file, not a description",
    problem: "Pasting a spreadsheet as text loses its sheets, and a PDF as text loses its pages.",
    points: [
      "Attach PDF, Word, HTML and Markdown, up to five files a message",
      "Excel and CSV sheets, PowerPoint slides and OpenDocument files are split into parts the agent reads",
      "The original stays where it was; macros and external links are never run",
    ],
    visual: { scene: "files" },
  },
  {
    id: "preview",
    eyebrow: "New in 0.23",
    title: "See what the agent's browser sees",
    problem: "You find out the agent was on the wrong page only when it is done.",
    points: [
      "A small preview in the chat follows the newest tab the agent opens: drag it, close it or open the Browser",
      "Browsing history is kept for each workspace, with search and a way to reopen a page",
    ],
    visual: { scene: "preview" },
  },
];

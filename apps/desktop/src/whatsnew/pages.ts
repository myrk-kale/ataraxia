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

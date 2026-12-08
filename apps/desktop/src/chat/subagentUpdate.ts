/** What the app queued for a chat when a subagent it started ended in the background. */
export type SubagentUpdate = {
  name: string;
  harness: string;
  /** "finished", "failed" or "was stopped". */
  outcome: string;
  task: string;
  answer: string;
};

const HEADER = /^\[Subagent update\] (.+) \(([^)]+)\) (finished|failed|was stopped)\.\n/;
// What the agent is told to do with the report: it is for the agent, not for whoever reads the chat.
const FOOTER = /\n\nThis is a report from a subagent you started[\s\S]*$/;

/**
 * The report of a subagent arrives as a user message, but the developer did not type it: it is
 * shown as a line, with the answer to open. Returns null for anything else.
 */
export function parseSubagentUpdate(text: string): SubagentUpdate | null {
  const header = HEADER.exec(text);
  if (!header) {
    return null;
  }
  const body = text.slice(header[0].length).replace(FOOTER, "");
  const answerAt = body.indexOf("\nAnswer:\n");
  const taskLine = body.startsWith("Task: ") ? body.slice("Task: ".length, answerAt < 0 ? undefined : answerAt) : "";
  return {
    name: header[1] ?? "",
    harness: header[2] ?? "",
    outcome: header[3] ?? "",
    task: taskLine.trim(),
    answer: answerAt < 0 ? "" : body.slice(answerAt + "\nAnswer:\n".length).trim(),
  };
}

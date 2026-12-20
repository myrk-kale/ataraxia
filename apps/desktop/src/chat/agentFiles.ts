/** The files that tell agents how to work in a repository: what is under `.agents/`, and the instruction files at any depth. */
const INSTRUCTION_FILES = new Set(["agents.md", "claude.md"]);

export function isAgentFile(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  return parts.slice(0, -1).includes(".agents") || INSTRUCTION_FILES.has(name.toLowerCase());
}

/** The same items with the agent files first, each group in its own order. */
export function agentFilesFirst<T>(items: readonly T[], pathOf: (item: T) => string): T[] {
  return [...items.filter((item) => isAgentFile(pathOf(item))), ...items.filter((item) => !isAgentFile(pathOf(item)))];
}

import type { Item } from "./model";

/** The conversation as a Markdown file: what was asked and answered, and which tools ran. Reasoning and tool output stay on the computer. */
export function toMarkdown(title: string, items: readonly Item[]): string {
  const parts = [`# ${title || "Conversation"}`];
  for (const item of items) {
    if (item.kind === "tool") {
      parts.push(`> Ran \`${item.name}\` (${item.status})`);
    } else if (item.role === "user") {
      parts.push(`## You\n\n${item.text}`);
    } else if (item.role === "assistant") {
      parts.push(`## Agent\n\n${item.text}`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

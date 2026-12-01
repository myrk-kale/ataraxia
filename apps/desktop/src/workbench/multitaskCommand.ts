export type MultitaskCommand =
  /** `/multitask`, with the request that follows it, if any: it goes to the agent as any message. */
  | { kind: "start"; request: string }
  /** `/multitask off`: the manager ends its run. */
  | { kind: "off" };

/** What a message asks for when it is the `/multitask` command, or `null` when it is something else. */
export function parseMultitask(text: string): MultitaskCommand | null {
  const found = /^\/multitask(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!found) {
    return null;
  }
  const rest = (found[1] ?? "").trim();
  return rest.toLowerCase() === "off" ? { kind: "off" } : { kind: "start", request: rest };
}

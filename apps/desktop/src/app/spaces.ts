export type SpaceId = "chat" | "code" | "browser";

/** Chat, Code and Browser are the spaces. Tasks and Decisions are panels over the chat, not
 * spaces: Tasks slides in from the side (Ctrl/Cmd T), Decisions opens full screen from the chat's
 * own card. A multitask run is followed in the chat that started it. */
export const SPACES: readonly {
  id: SpaceId;
  label: string;
}[] = [
  {
    id: "chat",
    label: "Chat",
  },
  {
    id: "code",
    label: "Code",
  },
  {
    id: "browser",
    label: "Browser",
  },
] as const;

export function nextSpace(current: SpaceId, delta: -1 | 1): SpaceId {
  const index = SPACES.findIndex((space) => space.id === current);
  const length = SPACES.length;
  const next = (index + delta + length) % length;
  return SPACES[next]!.id;
}

export { isTypingTarget } from "./shortcuts";

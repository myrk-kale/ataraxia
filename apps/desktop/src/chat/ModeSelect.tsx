import { MessageSquare, Users } from "lucide-react";
import type { ReactNode } from "react";
import { QuietSelect, type SelectOption } from "../ui/QuietSelect";

/** How the chat works from the next message on. Chat is the default; a new mode is one more entry here. */
export type ChatMode = "chat" | "multitask";

type ModeInfo = { label: string; description: string; icon: ReactNode };

const MODES: Record<ChatMode, ModeInfo> = {
  chat: {
    label: "Chat",
    description: "One agent works on what you ask.",
    icon: <MessageSquare size={12} />,
  },
  multitask: {
    label: "Multitask",
    description: "Splits a big change among agents that work in parallel, each in a worktree of its own. Follow them on the Workbench (Ctrl/⌘ Shift E).",
    icon: <Users size={12} />,
  },
};

const ORDER: readonly ChatMode[] = ["chat", "multitask"];

/** Why the choice cannot be made, when it cannot. A locked mode is the whole selector; an unavailable one is a row. */
export type ModeLock =
  | { kind: "worker" }
  /** There is no Workbench in this window to follow a run in, so there is no run to start. */
  | { kind: "unavailable" };

const WORKER_REASON = "A worker of a run: the manager sets its mode.";
const UNAVAILABLE_REASON = "Not available in this window: there is no Workbench to follow the agents in.";

/**
 * What the message field does with what is sent: the mode of the chat. It sits with the other
 * controls of the field, next to what is sent, and reads as the others do (plain text and a chevron);
 * the list says what each mode is for. Going back to Chat from a mode that has a run asks the run to
 * end, which the caller decides how.
 */
export function ModeSelect({
  mode,
  lock,
  busy,
  onChange,
}: {
  mode: ChatMode;
  lock?: ModeLock;
  /** A change is being applied. */
  busy: boolean;
  onChange: (mode: ChatMode) => void;
}) {
  const options: SelectOption[] = ORDER.map((id) => {
    const info = MODES[id];
    const unavailable = id === "multitask" && lock?.kind === "unavailable";
    return {
      value: id,
      label: info.label,
      icon: info.icon,
      description: unavailable ? UNAVAILABLE_REASON : info.description,
      disabled: unavailable,
    };
  });
  const locked = lock?.kind === "worker";
  const active = MODES[mode];
  return (
    <QuietSelect
      aria-label="Mode"
      sound
      className={`max-w-[150px] ${mode === "chat" ? "" : "font-semibold text-cg-ink"}`}
      disabled={locked || busy}
      icon={active.icon}
      options={options}
      title={locked ? WORKER_REASON : "Mode: how this chat works from the next message"}
      value={mode}
      onChange={(value) => onChange(value as ChatMode)}
    />
  );
}

import { ClipboardList, MessageSquare, Users } from "lucide-react";
import type { ReactNode } from "react";
import { QuietSelect, type SelectOption } from "../ui/QuietSelect";

/** How the chat works from the next message on. Chat is the default; a new mode is one more entry here. */
export type ChatMode = "chat" | "multitask" | "plan_execute";

type ModeInfo = { label: string; description: string; icon: ReactNode };

const MODES: Record<ChatMode, ModeInfo> = {
  chat: {
    label: "Chat",
    description: "One agent works on what you ask.",
    icon: <MessageSquare size={12} />,
  },
  plan_execute: {
    label: "Plan & Execute",
    description: "Plans semantic steps you can review and comment on, executes autonomously, and delivers isolated Virtual PRs.",
    icon: <ClipboardList size={12} />,
  },
  multitask: {
    label: "Multitask",
    description: "Splits a big change among agents that work in parallel, each in a worktree of its own. They appear beside this chat's subagents.",
    icon: <Users size={12} />,
  },
};

const ORDER: readonly ChatMode[] = ["chat", "plan_execute", "multitask"];

/** Why the choice cannot be made, when it cannot: the whole selector is locked. */
export type ModeLock = { kind: "worker" };

const WORKER_REASON = "A worker of a run: the manager sets its mode.";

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
  className,
  onChange,
}: {
  mode: ChatMode;
  lock?: ModeLock;
  /** A change is being applied. */
  busy: boolean;
  /** The trigger's own shape, for a screen that draws it apart from the message field. */
  className?: string;
  onChange: (mode: ChatMode) => void;
}) {
  const options: SelectOption[] = ORDER.map((id) => {
    const info = MODES[id];
    return {
      value: id,
      label: info.label,
      icon: info.icon,
      description: info.description,
    };
  });
  const locked = lock?.kind === "worker";
  const active = MODES[mode];
  return (
    <QuietSelect
      aria-label="Mode"
      sound
      className={`${className ?? "max-w-[150px]"} ${mode === "chat" ? "" : "font-semibold text-cg-ink"}`}
      disabled={locked || busy}
      icon={active.icon}
      options={options}
      title={locked ? WORKER_REASON : "Mode: how this chat works from the next message"}
      value={mode}
      onChange={(value) => onChange(value as ChatMode)}
    />
  );
}

import clsx from "clsx";
import { BookOpen, File, MessageSquare, Server, Slash } from "lucide-react";
import { useEffect, useRef } from "react";
import type { PickerItem } from "../../../desktop/src/chat/pickerChoices";
import { pickerOptionId } from "./useRemotePicker";

const ICONS = {
  command: Slash,
  skill: BookOpen,
  mcp: Server,
  "mcp-prompt": Slash,
  "mcp-resource": File,
  file: File,
  chat: MessageSquare,
} as const;

const KIND_LABELS = {
  command: "Command",
  skill: "Skill",
  mcp: "MCP server",
  "mcp-prompt": "MCP prompt",
  "mcp-resource": "MCP resource",
  file: "File",
  chat: "Conversation",
} as const;

/** Floating `@` and `/` picker anchored above the mobile composer dock, keeping textarea focus intact. */
export function PickerList({
  id,
  label,
  items,
  active,
  onPick,
  onHover,
}: {
  id: string;
  label: string;
  items: PickerItem[];
  active: number;
  onPick: (item: PickerItem) => void;
  onHover: (index: number) => void;
}) {
  const activeRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, items]);

  if (items.length === 0) {
    return null;
  }

  return (
    <ul
      id={id}
      role="listbox"
      aria-label={label}
      className="cg-rise absolute right-0 bottom-full left-0 z-30 mb-2 max-h-[min(280px,42dvh)] overflow-y-auto overscroll-contain rounded-2xl border border-line-strong bg-panel p-1.5 text-ink shadow-pop"
    >
      {items.map((item, index) => {
        const Icon = ICONS[item.kind];
        const selected = index === active;
        return (
          <li
            key={item.id}
            id={pickerOptionId(id, item)}
            ref={selected ? activeRef : undefined}
            role="option"
            aria-selected={selected}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(item)}
            onMouseMove={() => {
              if (!selected) onHover(index);
            }}
            className={clsx(
              "flex min-h-[42px] cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13.5px] transition-colors",
              selected ? "bg-tint text-ink" : "text-ink hover:bg-tint/70",
            )}
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-panel text-muted-strong">
              <Icon aria-hidden="true" className="size-3.5" />
            </span>
            <span className="sr-only">{KIND_LABELS[item.kind]}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold leading-tight text-ink">{item.label}</span>
              {item.detail ? (
                <span className="mt-0.5 block truncate text-[12px] leading-tight text-muted-strong">{item.detail}</span>
              ) : null}
            </span>
            {item.aside ? (
              <span className="max-w-[36%] shrink-0 truncate rounded-md bg-tint px-1.5 py-0.5 font-mono text-[11px] text-muted">
                {item.aside}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

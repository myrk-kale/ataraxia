import type { RemoteComposerResource, RemoteMentionChat, RemoteMentionPath } from "@ataraxia/remote-core";
import { type KeyboardEvent, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type PickerItem,
  applyChoice,
  chatItems,
  commandItems,
  expandGlobMentions,
  expandSkillMention,
  findTrigger,
  mcpMentionItems,
  mentionItems,
} from "../../../desktop/src/chat/pickerChoices";
import { useConnection } from "../lib/connection";

export function pickerOptionId(listId: string, item: PickerItem): string {
  return `${listId}-${item.id}`;
}

/**
 * Remote `/` and `@` composer pickers, matching desktop's `useComposerPicker`:
 * - `/` lists commands, skills, MCP servers and MCP prompts at the start of the message.
 * - `@` lists workspace conversations (`@"chat:Title"`), repository files and MCP resources.
 * Also provides `expandBeforeSend(text)` for `/skill` and `@glob` expansion on submit.
 */
export function useRemotePicker({
  sessionId,
  draft,
  onDraft,
  field,
  enabled,
}: {
  sessionId: string;
  draft: string;
  onDraft: (text: string) => void;
  field: { current: HTMLTextAreaElement | null };
  enabled: boolean;
}) {
  const { call } = useConnection();
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [commandResources, setCommandResources] = useState<RemoteComposerResource[]>([]);
  const [mcpResources, setMcpResources] = useState<RemoteComposerResource[]>([]);
  const [paths, setPaths] = useState<RemoteMentionPath[]>([]);
  const [chats, setChats] = useState<RemoteMentionChat[]>([]);
  const [cursor, setCursor] = useState({ for: "", index: 0 });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [restore, setRestore] = useState<number | null>(null);
  const loadedKind = useRef<{ command: boolean; mention: boolean }>({ command: false, mention: false });

  useEffect(() => {
    setCommandResources([]);
    setMcpResources([]);
    setPaths([]);
    setChats([]);
    setDismissed(null);
    loadedKind.current = { command: false, mention: false };
  }, [sessionId]);

  const found = enabled ? findTrigger(draft, Math.min(caret, draft.length), true) : null;
  const trigger = found && dismissed !== `${found.kind}:${found.start}` ? found : null;
  const query = trigger ? `${trigger.kind}:${trigger.query}` : "";

  const items: PickerItem[] = useMemo(() => {
    if (!trigger) {
      return [];
    }
    if (trigger.kind === "command") {
      return commandItems(commandResources, trigger.query);
    }
    if (/^mcp:/i.test(trigger.query)) {
      return mcpMentionItems(mcpResources, trigger.query);
    }
    const desktopChats = chats.map((item) => ({
      id: item.id,
      title: item.title,
      updated_at: item.updatedAt,
    }));
    const conversations = chatItems(desktopChats, trigger.query);
    if (/^chat:/i.test(trigger.query)) {
      return conversations;
    }
    return [
      ...conversations,
      ...mentionItems(paths, trigger.query),
      ...mcpMentionItems(mcpResources, trigger.query),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger?.kind, trigger?.query, commandResources, mcpResources, paths, chats]);

  const active = cursor.for === query ? Math.min(cursor.index, Math.max(items.length - 1, 0)) : 0;
  const open = trigger !== null && items.length > 0;

  useLayoutEffect(() => {
    if (restore !== null) {
      field.current?.setSelectionRange(restore, restore);
      setRestore(null);
    }
  }, [restore, field]);

  const fetchKind = useCallback(
    async (kind: "command" | "mention") => {
      try {
        const result = await call("chat.picker", { sessionId, kind });
        if (kind === "command") {
          const list = result.resources ?? [];
          setCommandResources(list);
          loadedKind.current.command = true;
          return { resources: list, paths: [] as RemoteMentionPath[] };
        }
        const nextPaths = result.paths ?? [];
        setPaths(nextPaths);
        setChats(result.chats ?? []);
        setMcpResources(result.resources ?? []);
        loadedKind.current.mention = true;
        return { resources: result.resources ?? [], paths: nextPaths };
      } catch {
        return { resources: [] as RemoteComposerResource[], paths: [] as RemoteMentionPath[] };
      }
    },
    [call, sessionId],
  );

  function opened(next: ReturnType<typeof findTrigger>) {
    if (!next || next.kind === trigger?.kind) {
      return;
    }
    void fetchKind(next.kind);
  }

  function track(element: HTMLTextAreaElement) {
    const pos = element.selectionStart ?? element.value.length;
    const next = enabled ? findTrigger(element.value, pos, true) : null;
    opened(next);
    setCaret(pos);
  }

  function pick(item: PickerItem) {
    if (!trigger) {
      return;
    }
    const done = applyChoice(draft, trigger, item.insert);
    onDraft(done.text);
    setCaret(done.caret);
    setRestore(done.caret);
    if (field.current) {
      field.current.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || !trigger || event.nativeEvent.isComposing) {
      return false;
    }
    const step = (by: number) =>
      setCursor({ for: query, index: (active + by + items.length) % items.length });
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        step(1);
        return true;
      case "ArrowUp":
        event.preventDefault();
        step(-1);
        return true;
      case "Enter":
      case "Tab": {
        if (event.shiftKey) {
          return false;
        }
        const chosen = items[active];
        if (!chosen) {
          return false;
        }
        event.preventDefault();
        pick(chosen);
        return true;
      }
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        setDismissed(`${trigger.kind}:${trigger.start}`);
        return true;
      default:
        return false;
    }
  }

  const expandBeforeSend = useCallback(
    async (raw: string): Promise<string> => {
      let text = raw;
      if (text.startsWith("/")) {
        const list = loadedKind.current.command ? commandResources : (await fetchKind("command")).resources;
        text = expandSkillMention(text, list);
      }
      if (/@[^\s]*[*?]/.test(text)) {
        const knownPaths = loadedKind.current.mention ? paths : (await fetchKind("mention")).paths;
        text = expandGlobMentions(text, knownPaths);
      }
      return text;
    },
    [commandResources, fetchKind, paths],
  );

  const activeItem = open ? items[active] : undefined;

  return {
    open,
    listId,
    items,
    active,
    activeId: activeItem ? pickerOptionId(listId, activeItem) : undefined,
    label: trigger?.kind === "command" ? "Commands, skills, and MCP" : "Files, conversations, and MCP resources",
    pick,
    hover: (index: number) => setCursor({ for: query, index }),
    onKeyDown,
    onChange: (element: HTMLTextAreaElement) => {
      onDraft(element.value);
      track(element);
    },
    onSelect: track,
    expandBeforeSend,
  };
}

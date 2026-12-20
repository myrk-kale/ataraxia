/**
 * The transcript of the chat a phone has open: the computer's view of it when it was opened, then
 * the agent's events applied as they come. The same rules as the desktop's own (a delta goes on
 * the last message of its role and turn; a result finds its tool by call id), on the smaller set
 * of events a phone needs.
 */

import type {
  ChatView,
  RemoteAgentEvent,
  RemoteImage,
  RemoteItem,
  RemotePermission,
  RemoteQueueState,
  RemoteQueuedItem,
  RemoteStatus,
} from "@ataraxia/remote-core";

/** A picture of a message: its id on the computer, or the one the phone made while the computer has not answered yet. */
export type ItemImage = RemoteImage & { src?: string };

export type Item =
  | (Extract<RemoteItem, { kind: "tool" }> & { pending?: boolean })
  | (Omit<Extract<RemoteItem, { kind: "message" }>, "images"> & { images?: ItemImage[]; pending?: boolean });

export const EMPTY_QUEUE: RemoteQueueState = { items: [], paused: false, reason: null };

export function normalizeQueue(
  raw: RemoteQueuedItem[] | RemoteQueueState | undefined | null,
  fallback: RemoteQueueState = EMPTY_QUEUE,
): RemoteQueueState {
  if (!raw) {
    return EMPTY_QUEUE;
  }
  if (Array.isArray(raw)) {
    return { items: raw, paused: fallback.paused, reason: fallback.reason ?? null };
  }
  return {
    items: Array.isArray(raw.items) ? raw.items : [],
    paused: raw.paused === true,
    reason: raw.reason ?? null,
    ...(typeof raw.revision === "number" ? { revision: raw.revision } : {}),
  };
}

/**
 * The queue to keep when another copy arrives. The computer reports each change as an event and
 * also answers the request that made it, and the two can arrive in either order: an older copy
 * must not bring back a message that already went to the agent.
 */
export function newerQueue(current: RemoteQueueState, next: RemoteQueueState): RemoteQueueState {
  return (next.revision ?? 0) >= (current.revision ?? 0) ? next : current;
}

export type ChatState = {
  loaded: boolean;
  title: string;
  items: Item[];
  hiddenEarlier: number;
  status: RemoteStatus;
  pending: RemotePermission | null;
  contextUsage: { used: number; size: number } | null;
  queue: RemoteQueueState;
  error: string | null;
  options: ChatView["options"];
  chat: ChatView["chat"] | null;
};

export const initialState: ChatState = {
  loaded: false,
  title: "",
  items: [],
  hiddenEarlier: 0,
  status: "idle",
  pending: null,
  contextUsage: null,
  queue: EMPTY_QUEUE,
  error: null,
  options: null,
  chat: null,
};

export type Action =
  | { type: "loaded"; view: ChatView }
  | { type: "event"; event: RemoteAgentEvent }
  | { type: "optimistic"; id: string; text: string; images?: ItemImage[] }
  | { type: "rollback"; id: string }
  | { type: "queue"; queue: RemoteQueuedItem[] | RemoteQueueState }
  | { type: "resolved"; requestId: string }
  | { type: "failed"; message: string }
  | { type: "dismiss" };

const str = (value: unknown) => (typeof value === "string" ? value : "");

function imagesOf(value: unknown): ItemImage[] {
  return Array.isArray(value)
    ? value.filter((image): image is ItemImage => typeof image?.id === "string" && typeof image?.name === "string" && typeof image?.mime === "string")
    : [];
}

function appendDelta(items: Item[], role: string, turnId: string, text: string, images: ItemImage[] = []): Item[] {
  const last = items[items.length - 1];
  if (last && last.kind === "message" && last.role === role && last.turnId === turnId) {
    return [...items.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [
    ...items,
    { kind: "message", id: `${turnId}:${items.length}`, role: role as "user", text, turnId, ...(images.length > 0 ? { images } : {}) },
  ];
}

/** Messages the app sent the agent that the developer is not shown (the checklist reminder). */
const isNotice = (item: Item) => item.kind === "message" && (item.role as string) === "notice";

export function reducer(state: ChatState, action: Action): ChatState {
  switch (action.type) {
    case "loaded":
      return {
        ...state,
        loaded: true,
        chat: action.view.chat,
        title: action.view.chat.title,
        items: action.view.items.filter((item) => !isNotice(item)),
        hiddenEarlier: action.view.hiddenEarlier,
        status: action.view.status,
        pending: action.view.pendingPermission,
        contextUsage: action.view.contextUsage,
        queue:
          state.chat?.id === action.view.chat.id
            ? newerQueue(state.queue, normalizeQueue(action.view.queueState ?? action.view.queue))
            : normalizeQueue(action.view.queueState ?? action.view.queue),
        options: action.view.options,
        error: null,
      };
    case "optimistic":
      return {
        ...state,
        status: "working",
        error: null,
        items: [
          ...state.items,
          {
            kind: "message",
            id: action.id,
            role: "user",
            text: action.text,
            turnId: null,
            pending: true,
            ...(action.images && action.images.length > 0 ? { images: action.images } : {}),
          },
        ],
      };
    case "rollback":
      return { ...state, status: "ready", items: state.items.filter((item) => !(item.kind === "message" && item.id === action.id)) };
    case "queue":
      return { ...state, queue: newerQueue(state.queue, normalizeQueue(action.queue, state.queue)) };
    case "resolved":
      return state.pending?.requestId === action.requestId ? { ...state, pending: null } : state;
    case "failed":
      return { ...state, error: action.message };
    case "dismiss":
      return { ...state, error: null };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "status": {
          const status = event.status as RemoteStatus;
          return { ...state, status, pending: status === "waiting-permission" ? state.pending : null };
        }
        case "contextUsage":
          return { ...state, contextUsage: event.usage as ChatState["contextUsage"] };
        case "delta": {
          const role = str(event.role);
          const text = str(event.text);
          if (role === "notice") {
            return state;
          }
          if (role === "user") {
            // The computer's own report of a message the phone sent replaces the one shown at once.
            const shown = state.items.find(
              (item) => item.kind === "message" && item.pending && item.role === "user" && item.text.trim() === text.trim(),
            );
            if (shown && shown.kind === "message") {
              // The pictures are the computer's now; the phone's copies keep showing until they load.
              const sent = imagesOf(event.images).map((image, index) => ({ ...image, ...(shown.images?.[index]?.src ? { src: shown.images[index]!.src } : {}) }));
              return {
                ...state,
                items: state.items.map((item) =>
                  item === shown
                    ? ({ ...item, pending: false, turnId: str(event.turnId), ...(sent.length > 0 ? { images: sent } : {}) } as Item)
                    : item,
                ),
              };
            }
          }
          return { ...state, items: appendDelta(state.items, role, str(event.turnId), text, role === "user" ? imagesOf(event.images) : []) };
        }
        case "tool":
          return {
            ...state,
            items: [
              ...state.items,
              {
                kind: "tool",
                callId: str(event.callId),
                turnId: str(event.turnId),
                name: str(event.name),
                input: str(event.input),
                output: null,
                status: "running",
              },
            ],
          };
        case "toolUpdate":
          return {
            ...state,
            items: state.items.map((item) =>
              item.kind === "tool" && item.callId === event.callId
                ? { ...item, name: typeof event.name === "string" ? event.name : item.name, input: typeof event.input === "string" ? event.input : item.input }
                : item,
            ),
          };
        case "toolResult":
          return {
            ...state,
            items: state.items.map((item) =>
              item.kind === "tool" && item.callId === event.callId
                ? { ...item, output: str(event.output), status: event.ok ? "done" : "failed" }
                : item,
            ),
          };
        case "permission":
          return {
            ...state,
            pending: {
              requestId: str(event.requestId),
              turnId: str(event.turnId),
              toolName: str(event.toolName),
              detail: str(event.detail),
              allowAlways: typeof event.allowAlways === "string" ? event.allowAlways : undefined,
              questions: (event.questions as RemotePermission["questions"]) ?? [],
            },
          };
        case "turnDone":
          return {
            ...state,
            pending: null,
            items: state.items.map((item) =>
              item.kind === "tool" && item.turnId === event.turnId && item.status === "running"
                ? { ...item, status: event.ok ? "done" : "failed" }
                : item,
            ),
          };
        case "error":
          return { ...state, error: str(event.message), pending: null };
        default:
          return state;
      }
    }
  }
}

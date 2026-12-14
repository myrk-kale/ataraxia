import type { RemoteAgentEvent } from "@ataraxia/remote-core";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { initialState, reducer } from "../chat/model";
import { isBusy } from "./format";
import { useConnection } from "./connection";

type Photo = { name: string; mime: string; data: string };

/** One open chat: its view from the computer, then its events, and what the phone can do to it. */
export function useChat(sessionId: string) {
  const { status, call, listen } = useConnection();
  const [state, dispatch] = useReducer(reducer, initialState);
  const connected = status.kind === "connected";
  const resync = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const open = useCallback(async () => {
    try {
      dispatch({ type: "loaded", view: await call("chat.open", { sessionId }) });
    } catch (reason) {
      dispatch({ type: "failed", message: reason instanceof Error ? reason.message : "Could not open this chat." });
    }
  }, [call, sessionId]);

  useEffect(() => {
    if (!connected) {
      return;
    }
    void open();
    return () => {
      void call("chat.close", { sessionId }).catch(() => undefined);
    };
  }, [connected, open, call, sessionId]);

  useEffect(
    () =>
      listen((name, data) => {
        if (name !== "agent") {
          return;
        }
        const event = data as RemoteAgentEvent;
        if (event.sessionId !== sessionId) {
          return;
        }
        dispatch({ type: "event", event });
        if (event.type === "turnDone" && !resync.current) {
          // A turn is over: read the chat again, so whatever the stream got wrong is put right.
          resync.current = setTimeout(() => {
            resync.current = null;
            void open();
          }, 500);
        }
      }),
    [listen, sessionId, open],
  );

  useEffect(() => () => void (resync.current && clearTimeout(resync.current)), []);

  const send = useCallback(
    async (text: string, images: Photo[] = []) => {
      const trimmed = text.trim();
      if (!trimmed && images.length === 0) {
        return;
      }
      if (isBusy(stateRef.current.status)) {
        // The agent is busy: the message waits its turn, as on the computer.
        const queue = await call("chat.queue", { sessionId, text: trimmed });
        dispatch({ type: "queue", queue });
        return;
      }
      const id = `local-${Date.now()}`;
      dispatch({ type: "optimistic", id, text: trimmed });
      try {
        await call("chat.prompt", { sessionId, text: trimmed, images });
      } catch (reason) {
        dispatch({ type: "rollback", id });
        throw reason;
      }
    },
    [call, sessionId],
  );

  const cancel = useCallback(() => call("chat.cancel", { sessionId }), [call, sessionId]);

  const answer = useCallback(
    async (
      requestId: string,
      allow: boolean,
      options: { remember?: boolean; answers?: Record<string, string>; instruction?: string } = {},
    ) => {
      await call("chat.permission", { sessionId, requestId, allow, ...options });
      dispatch({ type: "resolved", requestId });
    },
    [call, sessionId],
  );

  const configure = useCallback(
    async (model: string | null, effort: string | null) => {
      await call("chat.configure", { sessionId, model, effort });
      await open();
    },
    [call, sessionId, open],
  );

  return { state, send, cancel, answer, configure, reload: open, dismiss: () => dispatch({ type: "dismiss" }), connected };
}

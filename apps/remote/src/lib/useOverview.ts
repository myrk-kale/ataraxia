import type { Overview } from "@ataraxia/remote-core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection } from "./connection";

/** The list of chats: read when the connection comes up, and again whenever the computer says it changed. */
export function useOverview() {
  const { status, call, listen } = useConnection();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connected = status.kind === "connected";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await call("overview", undefined));
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read your chats.");
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    if (connected) {
      void load();
    }
  }, [connected, load]);

  useEffect(
    () =>
      listen((event) => {
        if (event === "overview" && !timer.current) {
          // A burst of changes is read once.
          timer.current = setTimeout(() => {
            timer.current = null;
            void load();
          }, 600);
        }
      }),
    [listen, load],
  );

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  return { data, error, loading, reload: load, connected };
}

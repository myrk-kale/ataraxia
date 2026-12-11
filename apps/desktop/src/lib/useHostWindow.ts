import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { windowLabel } from "./workspace";

const HOST_EVENT = "windows://host";

/**
 * Whether this window is the first of the ones open: the one that draws the browser's pages and
 * holds the companion. It is `main` until `main` closes, and then the next window. Until the app
 * answers, a window counts as the host, which is also what a page with no app around it is.
 */
export function useIsHostWindow(): boolean {
  const [own, setOwn] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const ask = () => {
      invoke<string>("window_host")
        .then((label) => alive && setHost(label))
        .catch(() => alive && setHost(null));
    };
    windowLabel()
      .then((label) => alive && setOwn(label))
      .catch(() => alive && setOwn(null));
    ask();
    const stop = listen(HOST_EVENT, ask);
    return () => {
      alive = false;
      void stop.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, []);

  return own === null || host === null || own === host;
}

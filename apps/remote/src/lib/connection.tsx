import {
  BrowserAuthenticator,
  RemoteClient,
  type ClientStatus,
  type MethodName,
  type Methods,
} from "@ataraxia/remote-core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clientStore, keepStorage } from "./store";

type Listener = (event: string, data: unknown) => void;

type Connection = {
  /** The stored identity has been read: the screens can tell paired from not. */
  loaded: boolean;
  status: ClientStatus;
  host: { hostName: string; hardwareVault: boolean } | null;
  deviceName: string;
  /** Answers a tap: asks for the person's face or fingerprint and connects. */
  unlock: () => void;
  /** Why the last attempt to unlock failed, if it did. */
  unlockError: string | null;
  client: RemoteClient;
  call: <M extends MethodName>(method: M, params: Methods[M]["params"]) => Promise<Methods[M]["result"]>;
  listen: (listener: Listener) => () => void;
  /** After pairing or unpairing: read what changed. */
  refresh: () => void;
};

const Context = createContext<Connection | null>(null);

const server = () => location.origin.replace(/^http/, "ws");

async function iceServers(room: string): Promise<RTCIceServer[]> {
  const response = await fetch(`/turn?room=${encodeURIComponent(room)}`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error("no ice servers");
  }
  return ((await response.json()) as { iceServers: RTCIceServer[] }).iceServers;
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const listeners = useRef(new Set<Listener>());
  const [status, setStatus] = useState<ClientStatus>({ kind: "unpaired" });
  const [loaded, setLoaded] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [, bump] = useState(0);

  const client = useMemo(
    () =>
      new RemoteClient({
        server: server(),
        origin: location.origin,
        authenticator: new BrowserAuthenticator(),
        store: clientStore,
        iceServers,
        onStatus: setStatus,
        onEvent: (event, data) => {
          if (event === "unlock-failed") {
            setUnlockError(typeof data === "string" ? data : "The phone was not unlocked.");
            return;
          }
          listeners.current.forEach((listener) => listener(event, data));
        },
      }),
    [],
  );

  useEffect(() => {
    keepStorage();
    void client.load().then(() => {
      setLoaded(true);
      void client.connect();
    });
    const wake = () => client.nudge();
    // The phone's key is erased from memory a minute after the app leaves the screen.
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
    const visible = () => {
      if (document.visibilityState === "visible") {
        if (hiddenTimer) {
          clearTimeout(hiddenTimer);
          hiddenTimer = null;
        }
        wake();
      } else {
        hiddenTimer ??= setTimeout(() => client.lock(), 60_000);
      }
    };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
      client.disconnect();
    };
  }, [client]);

  // The reconnection timer is a number the screens count down; tick once a second while offline.
  useEffect(() => {
    if (status.kind !== "offline" || status.retryAt === null) {
      return;
    }
    const timer = setInterval(() => bump((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [status]);

  const call = useCallback<Connection["call"]>(
    (method, params) => client.request(method, params) as Promise<never>,
    [client],
  );
  const listen = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => void listeners.current.delete(listener);
  }, []);
  const refresh = useCallback(() => bump((value) => value + 1), []);
  const unlock = useCallback(() => {
    setUnlockError(null);
    void client.connect(true);
  }, [client]);

  const value: Connection = {
    loaded,
    status,
    host: client.paired,
    deviceName: client.deviceName,
    unlock,
    unlockError,
    client,
    call,
    listen,
    refresh,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useConnection(): Connection {
  const value = useContext(Context);
  if (!value) {
    throw new Error("useConnection outside its provider");
  }
  return value;
}

/**
 * What the window that keeps remote mode's connection and the rest of the app say to each other.
 * Settings (in an app window) asks, the host window answers, and the host window announces its
 * state whenever it changes.
 */

import type { HostState } from "@ataraxia/remote-core";

export const SERVER = import.meta.env.VITE_REMOTE_SERVER ?? "https://remote.useataraxia.com";
export const SERVER_WS = SERVER.replace(/^http/, "ws");

export const STATE_EVENT = "remote://state";
export const COMMAND_EVENT = "remote://command";

export type RemoteCommand =
  | { cmd: "desktop"; id: string; enabled: boolean }
  | { cmd: "state" }
  | { cmd: "startPairing" }
  | { cmd: "cancelPairing" }
  | { cmd: "approve"; level: 0 | 1 | 2 }
  | { cmd: "deny" }
  | { cmd: "revoke"; id: string }
  | { cmd: "rename"; id: string; name: string }
  | { cmd: "setLevel"; id: string; level: 0 | 1 | 2 };

export type { HostState };

import type { PetConfig } from "./config";
import type { AttentionItem } from "./queue";

/**
 * The companion's window and the app's first window talk by events. The first window knows what is
 * waiting for the person, so it sends the window what to show; the window sends back what the
 * person did with it.
 */
export const PET_EVENTS = {
  /** First window → companion: what to show. */
  view: "pet://view",
  /** Companion → first window: it is up, send what to show. */
  ready: "pet://ready",
  /** Companion → first window: the person pressed a request; take them to its chat. */
  open: "pet://open",
  /** Companion → first window, or the other way, something to do. */
  command: "pet://command",
} as const;

export type PetView = {
  config: PetConfig;
  /** What waits for the person, the one to tell them about first. */
  queue: readonly AttentionItem[];
  /** Some agent is working. It shows in the body's look, never in words. */
  working: boolean;
};

export type PetOpen = { key: string; sessionId: string };

/** `hide` and `settings` and `show-app` come from the companion; `reset-place` goes to it. */
export type PetCommand = "hide" | "settings" | "show-app" | "reset-place";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useSyncExternalStore } from "react";

/** A tab of the built-in browser, as the app keeps it. */
export type BrowserTab = {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  favicon: string | null;
  /** `agent` tabs use a store of cookies of their own, apart from the developer's. */
  profile: "user" | "agent";
  /** Whether an agent may look at and act on this tab. */
  agentControl: boolean;
  errors: number;
  failedRequests: number;
  loadError: string | null;
  /** The workspace the tab belongs to; a window shows only its own workspace's tabs. */
  workspaceId: string | null;
};

export type BrowserState = {
  tabs: BrowserTab[];
  active: number | null;
  agentsAllowed: boolean;
};

/** An agent doing something in a tab, or having just stopped. */
export type AgentActivity = { tab: number; busy: boolean; action: string };

export type ConsoleEntry = { seq: number; level: string; text: string; t: number; page: string };
export type PageError = {
  seq: number;
  kind: string;
  message: string;
  t: number;
  page: string;
  source?: string | null;
  line?: number | null;
  column?: number | null;
  stack?: string | null;
  url?: string | null;
};
export type NetEntry = {
  id: string;
  /** fetch, xhr, ws, or resource (an image, script... the page loaded by itself). */
  kind: string;
  method: string;
  url: string;
  finalUrl?: string | null;
  page: string;
  t: number;
  status: number;
  statusText?: string | null;
  ok?: boolean | null;
  done: boolean;
  duration?: number | null;
  reqHeaders: Record<string, string>;
  reqBody?: string | null;
  reqNote?: string | null;
  resHeaders: Record<string, string>;
  resBody?: string | null;
  resNote?: string | null;
  resTruncated: boolean;
  resSize?: number | null;
  mime?: string | null;
  error?: string | null;
  initiator?: string | null;
  frames: { d: string; t: number; data: string }[];
  seq: number;
};
export type LogView = { console: ConsoleEntry[]; errors: PageError[]; net: NetEntry[]; mark: number };

const EMPTY: BrowserState = { tabs: [], active: null, agentsAllowed: true };

// One copy for the window: the browser space, its debug panel and the notice that an agent is at
// work all read the same thing, and an event from the app updates them together.
let current: BrowserState = EMPTY;
let activity: AgentActivity | null = null;
const dismissedPreviews = new Set<number>();
/** The tab each workspace had in front last, so coming back to a workspace finds it as it was. */
const lastActive = new Map<string, number>();
let started = false;
const listeners = new Set<() => void>();

function publish() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads the browser and follows its events. Called by the first component that needs either. */
export function startBrowser(): void {
  if (started) {
    return;
  }
  started = true;
  void listen<
    { type: "tabs"; tabs: BrowserTab[]; active: number | null } | ({ type: "agent" } & AgentActivity)
  >("browser://event", (event) => {
    const payload = event.payload;
    if (payload.type === "tabs") {
      current = { ...current, tabs: payload.tabs, active: payload.active };
      remember(current);
    } else {
      activity = payload.busy ? { tab: payload.tab, busy: true, action: payload.action } : null;
    }
    publish();
  }).catch(() => {
    started = false;
  });
  void invoke<BrowserState>("browser_state")
    .then((state) => {
      current = state;
      remember(current);
      publish();
    })
    .catch(() => {
      // Outside the app (a browser tab running the interface) there is no browser to read.
    });
}

function remember(state: BrowserState): void {
  const front = state.tabs.find((tab) => tab.id === state.active);
  if (front?.workspaceId) {
    lastActive.set(front.workspaceId, front.id);
  }
}

/**
 * Whether a tab belongs in the view of `workspaceId`. With no workspace to scope to, every tab
 * does, and so does a tab that has none (one made before tabs had a workspace).
 */
export function inWorkspace(tab: BrowserTab, workspaceId: string | null | undefined): boolean {
  return !workspaceId || !tab.workspaceId || tab.workspaceId === workspaceId;
}

/** The browser as one workspace sees it. */
export type ScopedBrowser = BrowserState & {
  /** The tab to bring to the front in the app when it is not there yet: this workspace's own. */
  follow: number | null;
};

function scoped(state: BrowserState, workspaceId: string | null | undefined): ScopedBrowser {
  if (!workspaceId) {
    return { ...state, follow: null };
  }
  const tabs = state.tabs.filter((tab) => inWorkspace(tab, workspaceId));
  const has = (id: number | null | undefined): id is number => id != null && tabs.some((tab) => tab.id === id);
  const remembered = lastActive.get(workspaceId);
  const active = has(state.active) ? state.active : has(remembered) ? remembered : (tabs.at(-1)?.id ?? null);
  return { tabs, active, agentsAllowed: state.agentsAllowed, follow: active !== null && active !== state.active ? active : null };
}

/** The browser of a workspace: its tabs, and the one in front. Without a workspace, everything. */
export function useBrowser(workspaceId?: string | null): ScopedBrowser {
  useEffect(startBrowser, []);
  const state = useSyncExternalStore(subscribe, () => current);
  return useMemo(() => scoped(state, workspaceId), [state, workspaceId]);
}

/** An agent at work in a tab of this workspace. */
export function useAgentActivity(workspaceId?: string | null): AgentActivity | null {
  useEffect(startBrowser, []);
  return useSyncExternalStore(subscribe, () => {
    if (!activity) return null;
    const tab = current.tabs.find((item) => item.id === activity?.tab);
    return !tab || inWorkspace(tab, workspaceId) ? activity : null;
  });
}

/**
 * The agent's latest tab in this workspace, in creation order, independently of which tab a tool is
 * currently using. A tab of another workspace has no thumbnail here.
 */
export function useBrowserPreviewTab(workspaceId?: string | null): BrowserTab | null {
  useEffect(startBrowser, []);
  return useSyncExternalStore(subscribe, () => {
    const latest = [...current.tabs].reverse().find((tab) => tab.profile === "agent" && inWorkspace(tab, workspaceId));
    return latest && !dismissedPreviews.has(latest.id) ? latest : null;
  });
}

export function dismissBrowserPreview(id: number): void {
  dismissedPreviews.add(id);
  publish();
}

export const browserOpen = (url?: string) => invoke<BrowserTab>("browser_open", { url: url ?? null });
export const browserClose = (id: number) => invoke<void>("browser_close", { id });
export const browserActivate = (id: number) => invoke<void>("browser_activate", { id });
export const browserNavigate = (id: number, input: string) => invoke<string>("browser_navigate", { id, input });
export const browserGo = (id: number, movement: "back" | "forward" | "reload") => invoke<void>("browser_go", { id, movement });
export const browserStop = (id: number) => invoke<void>("browser_stop", { id });
export const browserSetBounds = (x: number, y: number, width: number, height: number) =>
  invoke<void>("browser_set_bounds", { x, y, width, height });
export const browserSetVisible = (visible: boolean) => invoke<void>("browser_set_visible", { visible });
export const browserSetAgentControl = (id: number, allowed: boolean) =>
  invoke<void>("browser_set_agent_control", { id, allowed });
export const browserSetAgentsAllowed = (allowed: boolean) => invoke<void>("browser_set_agents_allowed", { allowed });
export const browserLogs = (id: number) => invoke<LogView>("browser_logs", { id });
export const browserClearLogs = (id: number) => invoke<void>("browser_clear_logs", { id });
export const browserRequestAs = (id: number, request: string, form: "curl" | "fetch") =>
  invoke<string>("browser_request_as", { id, request, form });
export const browserDevtools = (id: number) => invoke<void>("browser_devtools", { id });
export const browserScreenshot = (id: number) => invoke<string>("browser_screenshot", { id });
export const browserClearData = (profile: "user" | "agent") => invoke<void>("browser_clear_data", { profile });

/** Test hook: a fresh state, as at start. */
export function resetBrowserForTests(state: BrowserState = EMPTY, agent: AgentActivity | null = null) {
  current = state;
  activity = agent;
  dismissedPreviews.clear();
  lastActive.clear();
  started = true;
  publish();
}

export type BrowserHistoryEntry = { url: string; title: string; visitedAt: string; profile: "user" | "agent" };
export const browserHistory = (workspaceId: string) => invoke<BrowserHistoryEntry[]>("browser_history", { workspaceId });
export const browserClearHistory = (workspaceId: string) => invoke<void>("browser_clear_history", { workspaceId });

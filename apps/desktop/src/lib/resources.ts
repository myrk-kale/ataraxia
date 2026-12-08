import { invoke } from "@tauri-apps/api/core";
import type { RepositoryId, WorkspaceId } from "./workspace";

export type ResourceScope = "global" | "workspace" | "project";
export type ResourceKind = "skill" | "mcp";
export type ResourceMark = "inherit" | "on" | "off";

/** Where the manager is looking: the scope it edits and the workspace and repository around it. */
export type ResourceContext = {
  scope: ResourceScope;
  workspaceId: WorkspaceId | null;
  repositoryId: RepositoryId | null;
};

export type ResourceItem = {
  id: string;
  kind: ResourceKind;
  description: string;
  /** The narrowest scope that defines it. */
  definedIn: ResourceScope;
  /** What the scope being edited says about it. */
  state: ResourceMark;
  /** Whether it applies for someone at this scope. */
  effective: boolean;
  /** What it comes to when this scope says nothing, and the scope that decides it. */
  inherited: boolean;
  inheritedFrom: ResourceScope | null;
  mcpAuth?: "signIn" | "authorized";
  /** What agents may use of an MCP server, when that is not all of it. */
  toolRule?: ToolRule;
};

/** Which tools of an MCP server agents may use: all of them (the default), only some, or all but some. */
export type ToolMode = "all" | "allow" | "deny";
export type ToolRule = { mode: ToolMode; names: string[] };
/** A server's rule as a scope sees it: what the scope says itself, and what applies there. */
export type ToolRules = { own: ToolRule | null; effective: ToolRule };
export type ToolInfo = { name: string; description: string | null };

export const OPEN_RULE: ToolRule = { mode: "all", names: [] };

export type ResourceList = { skills: ResourceItem[]; mcps: ResourceItem[]; problems: string[] };
export type SkillText = { description: string; body: string };
export type McpConfig = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
};

export const resourcesList = (context: ResourceContext) => invoke<ResourceList>("resources_list", { context });
export const resourcesSetState = (context: ResourceContext, kind: ResourceKind, id: string, mark: ResourceMark) =>
  invoke<void>("resources_set_state", { context, kind, id, mark });
export const resourcesReadSkill = (context: ResourceContext, id: string) =>
  invoke<SkillText>("resources_read_skill", { context, id });
export const resourcesSaveSkill = (
  context: ResourceContext,
  id: string,
  description: string,
  body: string,
  replace: boolean,
) => invoke<void>("resources_save_skill", { context, id, description, body, replace });
export const resourcesDeleteSkill = (context: ResourceContext, id: string) =>
  invoke<void>("resources_delete_skill", { context, id });
export const resourcesReadMcp = (context: ResourceContext, name: string) =>
  invoke<McpConfig>("resources_read_mcp", { context, name });
export const resourcesSignInMcp = (context: ResourceContext, name: string): Promise<void> =>
  invoke<void>("resources_sign_in_mcp", { context, name });
export const resourcesSaveMcp = (context: ResourceContext, name: string, config: McpConfig, replace: boolean) =>
  invoke<void>("resources_save_mcp", { context, name, config, replace });
export const resourcesDeleteMcp = (context: ResourceContext, name: string) =>
  invoke<void>("resources_delete_mcp", { context, name });

export const resourcesReadToolRule = (context: ResourceContext, name: string) =>
  invoke<ToolRules>("resources_read_tool_rule", { context, name });
export const resourcesSetToolRule = (context: ResourceContext, name: string, rule: ToolRule) =>
  invoke<void>("resources_set_tool_rule", { context, name, rule });
/** The tools a server offers; `fresh` starts it for the occasion instead of reading what was saved. */
export const resourcesDiscoverMcpTools = (context: ResourceContext, name: string, fresh: boolean) =>
  invoke<ToolInfo[]>("resources_discover_mcp_tools", { context, name, fresh });

export const SCOPE_LABEL: Record<ResourceScope, string> = {
  global: "Global",
  workspace: "Workspace",
  project: "Project",
};

/** `KEY=value` per line, as typed in a form; a line without `=` says which one it is. */
export function parsePairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      continue;
    }
    const at = line.indexOf("=");
    if (at <= 0) {
      throw new Error(`"${line}" is not KEY=value`);
    }
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

export function formatPairs(values: Record<string, string> | undefined): string {
  return Object.entries(values ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export type McpForm = {
  kind: "command" | "url";
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
};

export const EMPTY_MCP_FORM: McpForm = { kind: "command", command: "", args: "", env: "", url: "", headers: "" };

/** The standard MCP server object a form describes; throws a sentence for what is missing or wrong. */
export function mcpConfigFromForm(form: McpForm): McpConfig {
  if (form.kind === "url") {
    const url = form.url.trim();
    if (url === "") {
      throw new Error("Give the server's URL.");
    }
    const headers = parsePairs(form.headers);
    return Object.keys(headers).length > 0 ? { url, headers } : { url };
  }
  const command = form.command.trim();
  if (command === "") {
    throw new Error("Give the command that starts the server.");
  }
  const args = form.args
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const env = parsePairs(form.env);
  return {
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

export function mcpFormFromConfig(config: McpConfig): McpForm {
  return config.url !== undefined
    ? { ...EMPTY_MCP_FORM, kind: "url", url: config.url, headers: formatPairs(config.headers) }
    : {
        ...EMPTY_MCP_FORM,
        command: config.command ?? "",
        args: (config.args ?? []).join("\n"),
        env: formatPairs(config.env),
      };
}

/** What a mark says in words, for the row of an item at the scope being edited. */
export function markSummary(item: Pick<ResourceItem, "state" | "effective" | "inherited" | "inheritedFrom">): string {
  if (item.state === "inherit") {
    const from = item.inheritedFrom ? ` (${SCOPE_LABEL[item.inheritedFrom].toLowerCase()} says so)` : "";
    return item.inherited ? `On${from}` : `Off${from}`;
  }
  return item.state === "on" ? "On here" : "Off here";
}

/** The items whose name or description holds every word of `query`, in any case; all of them for an empty query. */
export function filterResources<T extends Pick<ResourceItem, "id" | "description">>(items: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [...items];
  }
  return items.filter((item) => {
    const text = `${item.id} ${item.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}


/** A rule in words, for the row of a server: nothing for the default, which is everything allowed. */
export function ruleSummary(rule: ToolRule | undefined): string | null {
  if (!rule || rule.mode === "all" || (rule.mode === "deny" && rule.names.length === 0)) {
    return null;
  }
  const count = rule.names.length;
  const tools = `${count} ${count === 1 ? "tool" : "tools"}`;
  return rule.mode === "allow" ? `Only ${tools} allowed` : `${tools} blocked`;
}

/** The rule with `name` added or taken out of its list. */
export function toggleTool(rule: ToolRule, name: string, on: boolean): ToolRule {
  const rest = rule.names.filter((item) => item !== name);
  return { ...rule, names: on ? [...rest, name].sort() : rest };
}

/** Whether two rules say the same, whatever order their names are in. */
export function sameRule(a: ToolRule, b: ToolRule): boolean {
  const open = (rule: ToolRule) => rule.mode === "all" || (rule.mode === "deny" && rule.names.length === 0);
  if (open(a) && open(b)) {
    return true;
  }
  return a.mode === b.mode && [...a.names].sort().join("\n") === [...b.names].sort().join("\n");
}

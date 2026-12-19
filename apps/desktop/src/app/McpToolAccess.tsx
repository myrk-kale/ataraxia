import { LoaderCircle, RotateCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { errorText } from "../lib/useInsightEvents";
import {
  resourcesDiscoverMcpTools,
  toggleTool,
  type ResourceContext,
  type ToolInfo,
  type ToolMode,
  type ToolRule,
} from "../lib/resources";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Overlay";

const MODES: readonly { id: ToolMode; label: string }[] = [
  { id: "all", label: "All tools" },
  { id: "allow", label: "Only these" },
  { id: "deny", label: "All except" },
];

const HELP: Record<ToolMode, string> = {
  all: "Every tool of this server is allowed. This is the default.",
  allow: "Agents can use only the tools you tick. A tool the server adds later stays off until you tick it.",
  deny: "Agents can use every tool except the ones you tick.",
};

/**
 * Which tools of an MCP server agents may use. Everything is allowed until a list is chosen; then
 * the tools the server offers are listed to tick: the ones allowed ("Only these") or the ones
 * blocked ("All except"). An agent does not see a tool that is off and cannot call it.
 */
export function McpToolAccess({
  context,
  server,
  rule,
  onChange,
}: {
  context: ResourceContext;
  server: string;
  rule: ToolRule;
  onChange: (rule: ToolRule) => void;
}) {
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const listing = rule.mode !== "all";

  async function load(fresh: boolean) {
    setLoading(true);
    setProblem(null);
    try {
      setTools(await resourcesDiscoverMcpTools(context, server, fresh));
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  // The tools are asked for only once a list is wanted: opening this window must not start a server.
  useEffect(() => {
    if (listing && tools === null && !loading && problem === null) {
      void load(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing]);

  const chosen = useMemo(() => new Set(rule.names), [rule.names]);
  const known = useMemo(() => new Set((tools ?? []).map((tool) => tool.name)), [tools]);
  // Names the rule holds that the server does not offer (now): shown so they can be taken out.
  const unknown = rule.names.filter((name) => !known.has(name));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (tools ?? []).filter((tool) => {
    const text = `${tool.name} ${tool.description ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const verb = rule.mode === "allow" ? "Allow" : "Block";

  function add() {
    const name = typed.trim();
    if (name !== "") {
      onChange(toggleTool(rule, name, true));
      setTyped("");
    }
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-cg-md border border-cg-line p-3">
      <legend className="px-1 text-ui font-medium text-cg-ink">Tools agents may use</legend>
      <Segmented
        label="Tools agents may use"
        options={MODES}
        value={rule.mode}
        onChange={(mode) => onChange({ mode, names: rule.names })}
      />
      <p className="text-small leading-5 text-cg-muted-strong">{HELP[rule.mode]}</p>

      {listing ? (
        <>
          <div className="flex items-center gap-2">
            {(tools?.length ?? 0) > 8 ? (
              <input
                aria-label="Search tools"
                autoComplete="off"
                className="min-w-0 flex-1 rounded-cg-md border border-cg-line bg-cg-bg px-2.5 py-1.5 text-small text-cg-ink"
                placeholder="Search tools"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : (
              <span className="flex-1 text-small text-cg-muted-strong" role="status">
                {loading
                  ? "Loading the server's tools…"
                  : tools
                    ? `${rule.names.length} of ${tools.length} ${rule.mode === "allow" ? "allowed" : "blocked"}`
                    : ""}
              </span>
            )}
            <Button
              aria-label="Reload the tools from the server"
              disabled={loading}
              size="sm"
              variant="quiet"
              onClick={() => void load(true)}
            >
              {loading ? <LoaderCircle aria-hidden="true" className="animate-spin" size={13} /> : <RotateCw aria-hidden="true" size={13} />}
              Reload
            </Button>
          </div>
          {loading && (tools?.length ?? 0) > 8 ? (
            <p className="text-small text-cg-muted-strong" role="status">
              Loading the server's tools…
            </p>
          ) : null}
          {problem ? (
            <p className="text-small text-cg-red" role="alert">
              Could not list the tools: {problem} You can still type the names of the tools below.
            </p>
          ) : null}
          {tools && tools.length > 0 ? (
            <div className="flex items-center gap-2 text-small">
              <button
                className="text-cg-accent hover:underline"
                type="button"
                onClick={() => onChange({ ...rule, names: [...new Set([...rule.names, ...shown.map((tool) => tool.name)])].sort() })}
              >
                Select {words.length > 0 ? "shown" : "all"}
              </button>
              <span aria-hidden="true" className="text-cg-muted">·</span>
              <button
                className="text-cg-accent hover:underline"
                type="button"
                onClick={() => {
                  const hide = new Set(shown.map((tool) => tool.name));
                  onChange({ ...rule, names: rule.names.filter((name) => !hide.has(name)) });
                }}
              >
                Clear {words.length > 0 ? "shown" : "all"}
              </button>
            </div>
          ) : null}
          <ul aria-label="Tools" className="flex max-h-60 min-w-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto">
            {shown.map((tool) => (
              <li key={tool.name} className="min-w-0">
                <label className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-cg-sm px-1.5 py-1.5 hover:bg-cg-tint">
                  <input
                    aria-label={`${verb} ${tool.name}`}
                    checked={chosen.has(tool.name)}
                    className="mt-1 shrink-0"
                    type="checkbox"
                    onChange={(event) => onChange(toggleTool(rule, tool.name, event.target.checked))}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-mono text-small text-cg-ink [overflow-wrap:anywhere]">{tool.name}</span>
                    {tool.description ? (
                      <span className="line-clamp-2 break-words text-small text-cg-muted-strong [overflow-wrap:anywhere]">{tool.description}</span>
                    ) : null}
                  </span>
                </label>
              </li>
            ))}
            {unknown.map((name) => (
              <li key={name} className="flex min-w-0 items-center gap-2 rounded-cg-sm px-1.5 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-mono text-small text-cg-ink [overflow-wrap:anywhere]">{name}</span>
                  <span className="block text-small text-cg-muted-strong">The server does not offer it now</span>
                </span>
                <button
                  aria-label={`Remove ${name} from the list`}
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-cg-sm text-cg-muted hover:bg-cg-tint"
                  type="button"
                  onClick={() => onChange(toggleTool(rule, name, false))}
                >
                  <X aria-hidden="true" size={13} />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2">
            <input
              aria-label="Add a tool by name"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-cg-md border border-cg-line bg-cg-bg px-2.5 py-1.5 font-mono text-small text-cg-ink"
              placeholder="Add a tool by name"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  add();
                }
              }}
            />
            <Button disabled={typed.trim() === ""} size="sm" variant="quiet" onClick={add}>
              Add
            </Button>
          </div>
          {rule.mode === "allow" && rule.names.length === 0 && !loading ? (
            <p className="text-small text-cg-muted-strong">With nothing ticked, agents can use no tool of this server.</p>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}

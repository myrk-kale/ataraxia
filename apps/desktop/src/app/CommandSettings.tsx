import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import type { WorkspaceId } from "../lib/workspace";
import { Button } from "../ui/Button";

type CliPolicy = {
  defaults: string[];
  global: string[];
  workspace: string[];
};

type WorkspaceTarget = {
  id: WorkspaceId;
  name: string;
};

type SaveScope = "global" | "workspace";

const FIELD =
  "w-full rounded-cg-md border border-cg-control bg-cg-panel p-2 font-mono text-ui text-cg-ink";

function parseLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function CommandSettings({ workspace = null }: { workspace?: WorkspaceTarget | null }) {
  const [policy, setPolicy] = useState<CliPolicy | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const workspaceId = workspace?.id ?? null;

  useEffect(() => {
    let live = true;
    setPolicy(null);
    setProblem(null);
    invoke<CliPolicy>("command_policy", { workspaceId })
      .then((data) => {
        if (live) setPolicy(data);
      })
      .catch((error: unknown) => {
        if (live) setProblem(String(error));
      });
    return () => {
      live = false;
    };
  }, [workspaceId]);

  if (problem) {
    return (
      <p className="text-cg-red" role="alert">
        {problem}
      </p>
    );
  }
  return policy ? (
    <CliWhitelistEditor key={workspaceId ?? "global"} policy={policy} workspace={workspace} />
  ) : (
    <p role="status">Loading allowed CLIs…</p>
  );
}

function CliWhitelistEditor({
  policy,
  workspace,
}: {
  policy: CliPolicy;
  workspace: WorkspaceTarget | null;
}) {
  const [globalText, setGlobalText] = useState(policy.global.join("\n"));
  const [workspaceText, setWorkspaceText] = useState(policy.workspace.join("\n"));
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");

  const globalClis = parseLines(globalText);
  const workspaceClis = parseLines(workspaceText);
  const draftClis = [...globalClis, ...workspaceClis];

  function clearStatus() {
    setNotice("");
    setProblem("");
  }

  function handleGlobalChange(event: ChangeEvent<HTMLTextAreaElement>) {
    clearStatus();
    setGlobalText(event.target.value);
  }

  function handleWorkspaceChange(event: ChangeEvent<HTMLTextAreaElement>) {
    clearStatus();
    setWorkspaceText(event.target.value);
  }

  function handleCommandChange(event: ChangeEvent<HTMLInputElement>) {
    clearStatus();
    setCommand(event.target.value);
  }

  async function saveScope(scope: SaveScope) {
    clearStatus();
    setBusy(true);
    try {
      const clis = scope === "global" ? globalClis : workspaceClis;
      const saved = await invoke<string[]>("command_policy_save", {
        scope,
        workspaceId: scope === "workspace" ? (workspace?.id ?? null) : null,
        clis,
      });
      if (scope === "global") {
        setGlobalText(saved.join("\n"));
        setNotice("Global allowed CLIs saved. Changes apply immediately.");
      } else {
        setWorkspaceText(saved.join("\n"));
        setNotice(
          `Workspace allowed CLIs saved for ${workspace?.name ?? "this workspace"}. Changes apply immediately.`,
        );
      }
    } catch (error: unknown) {
      setProblem(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearStatus();
    setBusy(true);
    try {
      const result = await invoke<string>("command_policy_check", {
        clis: draftClis,
        command,
      });
      setNotice(result);
    } catch (error: unknown) {
      setProblem(String(error));
    } finally {
      setBusy(false);
    }
  }

  function handleSaveGlobal() {
    void saveScope("global");
  }

  function handleSaveWorkspace() {
    void saveScope("workspace");
  }

  return (
    <section className="flex flex-col gap-5 text-ui text-cg-ink">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-heading font-semibold text-cg-ink">Allowed CLIs</h3>
        <p className="text-small leading-5 text-cg-muted-strong">
          Ataraxia checks this list before running commands in its network-enabled sandbox.
          Allowing a CLI can also grant access to its saved credentials. Agents can request access
          for one conversation, a workspace, or all workspaces. For per-tool permissions, configure
          an MCP server in Skills &amp; MCP.
        </p>
        <p className="text-small leading-5 text-cg-muted-strong">
          OpenCode stays online to reach its provider. Its native shell is disabled, so Ataraxia
          reviews every shell command. Other agents can also run commands in their own sandboxes.
        </p>
      </div>

      <details>
        <summary className="cursor-pointer font-medium">
          Default development CLIs ({policy.defaults.length})
        </summary>
        <ul className="mt-2 grid grid-cols-3 gap-1 font-mono text-small">
          {policy.defaults.map((cli) => (
            <li key={cli}>{cli}</li>
          ))}
        </ul>
        <p className="mt-2 text-small text-cg-muted-strong">
          Cloud, infrastructure, database, hosting and SSH CLIs are blocked by default until
          approved.
        </p>
      </details>

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">Global additional CLIs</span>
          <span className="text-small text-cg-muted-strong">
            One executable name per line (available in every workspace).
          </span>
          <textarea
            aria-label="Global additional CLIs"
            className={FIELD}
            disabled={busy}
            placeholder={"gh\ncurl"}
            rows={4}
            spellCheck={false}
            value={globalText}
            onChange={handleGlobalChange}
          />
        </label>
        <div className="flex justify-end">
          <Button disabled={busy} variant="primary" onClick={handleSaveGlobal}>
            Save global
          </Button>
        </div>
      </div>

      {workspace ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1.5">
            <span className="font-medium">Workspace CLIs ({workspace.name})</span>
            <span className="text-small text-cg-muted-strong">
              One executable name per line (available only in this workspace).
            </span>
            <textarea
              aria-label="Workspace additional CLIs"
              className={FIELD}
              disabled={busy}
              placeholder={"az\nkubectl\nwrangler"}
              rows={4}
              spellCheck={false}
              value={workspaceText}
              onChange={handleWorkspaceChange}
            />
          </label>
          <div className="flex justify-end">
            <Button disabled={busy} variant="primary" onClick={handleSaveWorkspace}>
              Save workspace
            </Button>
          </div>
        </div>
      ) : null}

      <form className="flex items-end gap-2" onSubmit={handleCheck}>
        <label className="flex min-w-0 flex-1 flex-col gap-2">
          Check command against draft whitelist
          <input
            className={FIELD}
            disabled={busy}
            placeholder="az group list"
            spellCheck={false}
            value={command}
            onChange={handleCommandChange}
          />
        </label>
        <Button disabled={busy || !command.trim()} type="submit">
          Check
        </Button>
      </form>

      {notice ? (
        <p className="break-words text-small text-cg-muted-strong" role="status">
          {notice}
        </p>
      ) : null}
      {problem ? (
        <p className="break-words text-small text-cg-red" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

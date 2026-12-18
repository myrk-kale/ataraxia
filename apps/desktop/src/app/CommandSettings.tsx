import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../ui/Button";
import { Toggle } from "../ui/Overlay";
import { SettingRow } from "./appearance/AppearanceSettings";

type Settings = { enabled: boolean; rules: string[] };
type Policy = { settings: Settings; defaults: string[] };

const field = "w-full rounded-cg-md border border-cg-control bg-cg-panel p-2 font-mono text-ui text-cg-ink";

export function CommandSettings() {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    invoke<Policy>("command_policy")
      .then((data) => live && setPolicy(data))
      .catch((error: unknown) => live && setProblem(String(error)));
    return () => { live = false; };
  }, []);
  if (problem) return <p role="alert" className="text-cg-red">{problem}</p>;
  return policy ? <CommandEditor {...policy} /> : <p role="status">Loading commands…</p>;
}

function CommandEditor({ settings, defaults }: Policy) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [text, setText] = useState(settings.rules.join("\n"));
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const rules = text.split("\n").map((line) => line.trim()).filter(Boolean);

  function clear() {
    setNotice("");
    setProblem("");
  }

  async function submit(save: boolean) {
    clear();
    setBusy(true);
    try {
      if (save) {
        await invoke("command_policy_save", { settings: { enabled, rules } });
        setNotice("Saved. Active turns keep their settings. Changes apply on the next message.");
      } else {
        setNotice(await invoke<string>("command_policy_check", { rules, command }));
      }
    } catch (error) {
      setProblem(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-5 text-ui text-cg-ink">
      <SettingRow title="Filter shell commands" hint="Applies on the next message. Enabling downloads parallax7 from GitHub and verifies it locally.">
        <Toggle hideLabel label="Filter shell commands" isDisabled={busy} isSelected={enabled} onChange={(value) => { clear(); setEnabled(value); }} />
      </SettingRow>
      <p className="text-small text-cg-muted-strong">
        The filter checks supported model calls and permission requests. Commands still run in each agent's own sandbox, with its own automatic review. Custom endpoints and unlisted providers may bypass inspection.
      </p>
      <details>
        <summary className="cursor-pointer font-medium">Default commands ({defaults.length})</summary>
        <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-small">
          {defaults.map((rule) => <li key={rule}>{rule}</li>)}
        </ul>
        <p className="mt-2 text-small text-cg-muted-strong">Defaults restrict paths and flags. Test a specific command below.</p>
      </details>
      <label className="flex flex-col gap-2">
        Additional commands
        <span className="text-small text-cg-muted-strong">
          One command per line. A trailing * allows any remaining arguments, including flags.
          Only allow scripts you trust. Custom rules can override default flag restrictions.
        </span>
        <textarea className={field} disabled={busy} rows={4} value={text} spellCheck={false} placeholder={"cargo check *\npnpm test"}
          onChange={(event) => { clear(); setText(event.target.value); }} />
      </label>
      <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
        <label className="flex min-w-0 flex-1 flex-col gap-2">
          Check without running
          <input className={field} disabled={busy} value={command} spellCheck={false} placeholder="git status && git log --oneline"
            onChange={(event) => { clear(); setCommand(event.target.value); }} />
        </label>
        <Button disabled={busy || !command.trim()} type="submit">Check</Button>
      </form>
      <div className="flex items-center justify-between gap-3">
        <p className="break-words text-small text-cg-muted-strong" role="status">{busy ? "Checking…" : notice}</p>
        <Button disabled={busy} variant="primary" onClick={() => void submit(true)}>Save changes</Button>
      </div>
      {problem && <p className="break-words text-small text-cg-red" role="alert">{problem}</p>}
    </section>
  );
}

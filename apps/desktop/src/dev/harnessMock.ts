// Browser-only stand-in for the agent updates, so the card can be reviewed with `pnpm dev`.
// `?harness=none` has every agent up to date; `?harness=fail` makes the update fail.
type Emit = (event: string, payload: unknown) => void;

const preset = new URLSearchParams(window.location.search).get("harness");

const release = (provider: string, name: string, installed: string, latest: string, command: string | null) => ({
  provider, name, installed, latest, outdated: latest !== installed, command,
});

let found = [
  release("claude", "Claude Code", "2.1.325", "2.1.348", "claude update"),
  release("codex", "Codex", "0.167.0", "0.178.0", null),
  release("opencode", "OpenCode", "2.5.1", "2.5.1", "opencode upgrade"),
];

export function handleHarness(cmd: string, args: Record<string, unknown> | undefined, emit: Emit): { handled: boolean; value?: unknown } {
  switch (cmd) {
    case "harness_updates_check": return { handled: true, value: preset === "none" ? found.map((item) => ({ ...item, outdated: false })) : found };
    case "harness_updates_list": return { handled: true, value: found };
    case "harness_update_run": {
      const provider = String(args?.provider);
      const steps = ["Checking for updates…", "Downloading 2.1.348 (84 MB)…", "Verifying the download…", "Installing…"];
      steps.forEach((line, index) => window.setTimeout(() => emit("harness://update-line", { provider, line }), 700 * (index + 1)));
      window.setTimeout(() => {
        const failed = preset === "fail";
        if (!failed) {
          found = found.map((item) => (item.provider === provider ? { ...item, installed: item.latest, outdated: false } : item));
        }
        emit("harness://update-done", failed
          ? { provider, ok: false, message: "EACCES: permission denied, rename '/usr/local/lib/node_modules/@anthropic-ai/claude-code'", installed: null }
          : { provider, ok: true, message: "Installed", installed: found.find((item) => item.provider === provider)?.installed ?? null });
        emit("harness://updates", found);
      }, 700 * (steps.length + 1));
      return { handled: true, value: null };
    }
    default: return { handled: false };
  }
}

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "remote");
const port = process.env.REMOTE_WORKER_PORT ?? "4787";

// Wrangler requires the assets directory declared in wrangler.toml to exist before booting.
const dist = join(root, "dist");
if (!existsSync(dist)) {
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>e2e</title>");
}

// Keep wrangler's registry, logs and persistence isolated in temp so tests never touch HOME.
const wranglerHome = join(tmpdir(), `ataraxia-e2e-wrangler-${port}`);
mkdirSync(wranglerHome, { recursive: true });

const child = spawn(
  join(root, "node_modules", ".bin", "wrangler"),
  [
    "dev",
    "--port",
    port,
    "--ip",
    "127.0.0.1",
    "--log-level",
    "warn",
    "--show-interactive-dev-session=false",
    "--persist-to",
    join(wranglerHome, "state"),
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      HOME: wranglerHome,
      XDG_CONFIG_HOME: wranglerHome,
      WRANGLER_SEND_METRICS: "false",
      NO_COLOR: "1",
    },
    stdio: "inherit",
  },
);

const stop = (signal) => {
  child.kill(signal);
};
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 0));

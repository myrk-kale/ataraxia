import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const workerPort = process.env.REMOTE_WORKER_PORT ?? "8787";

// `pnpm dev` serves the page and sends the signaling server's paths to `pnpm dev:worker`.
export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: "../remote/RemoteSettings", replacement: fileURLToPath(new URL("./src/RemoteSettings.tsx", import.meta.url)) },
      { find: "ataraxia-desktop", replacement: fileURLToPath(new URL("../desktop/src/RemoteApp.tsx", import.meta.url)) },
      { find: /^@tauri-apps\/(api\/(core|event)|plugin-(dialog|opener))$/, replacement: fileURLToPath(new URL("./src/desktopBridge.ts", import.meta.url)) },
    ],
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    // `wrangler dev` keeps its state in here and rewrites it as rooms are used: not a reason to reload.
    watch: { ignored: ["**/.wrangler/**", "**/dist/**"] },
    proxy: {
      "/signal": { target: `ws://127.0.0.1:${workerPort}`, ws: true, changeOrigin: true },
      "/turn": `http://127.0.0.1:${workerPort}`,
    },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});

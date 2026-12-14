import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// `pnpm dev` serves the page and sends the signaling server's paths to `pnpm dev:worker`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    // `wrangler dev` keeps its state in here and rewrites it as rooms are used: not a reason to reload.
    watch: { ignored: ["**/.wrangler/**", "**/dist/**"] },
    proxy: {
      "/signal": { target: "ws://127.0.0.1:8787", ws: true },
      "/turn": "http://127.0.0.1:8787",
    },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});

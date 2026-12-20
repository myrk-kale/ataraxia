import { defineConfig } from "@playwright/test";

const DESKTOP_PORT = 4120;
const REMOTE_PORT = 4180;
const WORKER_PORT = 4787;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "desktop",
      testMatch: /desktop-.*\.spec\.ts/,
      use: {
        browserName: "chromium",
        baseURL: `http://127.0.0.1:${DESKTOP_PORT}`,
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "remote",
      testMatch: /remote-.*\.spec\.ts/,
      use: {
        browserName: "chromium",
        baseURL: `http://localhost:${REMOTE_PORT}`,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: `pnpm --filter @ataraxia/desktop exec vite --host 127.0.0.1 --port ${DESKTOP_PORT} --strictPort`,
      url: `http://127.0.0.1:${DESKTOP_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: "node e2e/start-remote-worker.mjs",
      url: `http://127.0.0.1:${WORKER_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        REMOTE_WORKER_PORT: String(WORKER_PORT),
      },
    },
    {
      command: `pnpm --filter @ataraxia/remote exec vite --host localhost --port ${REMOTE_PORT} --strictPort`,
      url: `http://localhost:${REMOTE_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        REMOTE_WORKER_PORT: String(WORKER_PORT),
      },
    },
  ],
});

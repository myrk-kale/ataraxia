// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatSession } from "../lib/workspace";
import type { Job } from "./api";
import { AutomationsPanel } from "./AutomationsPanel";

const api = vi.hoisted(() => ({
  listJobs: vi.fn(),
  saveJob: vi.fn(),
  deleteJob: vi.fn(),
  runJob: vi.fn(),
  stopJob: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("../ui/QuietSelect", () => ({
  QuietSelect: ({
    options,
    value,
    onChange,
    "aria-label": label,
  }: {
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
    "aria-label": string;
  }) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../ui/Overlay", () => ({
  Toggle: ({
    label,
    isSelected,
    isDisabled,
    onChange,
  }: {
    label: string;
    isSelected: boolean;
    isDisabled?: boolean;
    onChange: (value: boolean) => void;
  }) => (
    <label>
      {label}
      <input
        type="checkbox"
        checked={isSelected}
        disabled={isDisabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  ),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sessions = [
  { id: "template", title: "Parser", provider: "codex" },
] as ChatSession[];
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.resetAllMocks();
  api.listJobs.mockResolvedValue([]);
  api.saveJob.mockResolvedValue({});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === name,
  );
function fill(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    node instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
}

it("creates an automation paused and persists its first run and instructions", async () => {
  await act(async () =>
    root.render(
      <AutomationsPanel sessions={sessions} onOpenSession={() => {}} />,
    ),
  );
  await act(async () => button("New automation")?.click());
  await act(async () => {
    fill(
      host.querySelector<HTMLInputElement>('input[maxlength="120"]')!,
      "Triage",
    );
    fill(host.querySelector("textarea")!, "Inspect blockers");
  });
  await act(async () =>
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(api.saveJob).toHaveBeenCalledWith(
    null,
    expect.objectContaining({
      name: "Triage",
      prompt: "Inspect blockers",
      template: "template",
      kind: "automation",
      enabled: false,
      nextRun: expect.any(Number),
    }),
  );
});

it("bots require a recurring interval and retain their own objective", async () => {
  await act(async () =>
    root.render(
      <AutomationsPanel sessions={sessions} onOpenSession={() => {}} />,
    ),
  );
  const kind = host.querySelector<HTMLSelectElement>(
    'select[aria-label="Scheduled work type"]',
  )!;
  await act(async () => {
    kind.value = "bot";
    kind.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("New bot")?.click());
  expect(host.textContent).toContain("Ongoing objective");
  expect(
    host.querySelector('select[aria-label="Repeat"] option[value="once"]'),
  ).toBeNull();
});

it("shows interrupted run history and opens its original conversation", async () => {
  const job = {
    id: "j",
    name: "Triage",
    kind: "automation",
    enabled: false,
    prompt: "Inspect",
    template: "template",
    nextRun: 1,
    everySecs: 3600,
    botSession: null,
    runs: [
      {
        id: "run",
        session: "result-chat",
        startedAt: 1,
        finishedAt: 2,
        status: "interrupted",
        error: "Check before resuming",
      },
    ],
  } satisfies Job;
  api.listJobs.mockResolvedValue([job]);
  const opened = vi.fn();
  await act(async () =>
    root.render(
      <AutomationsPanel sessions={sessions} onOpenSession={opened} />,
    ),
  );
  expect(host.textContent).toContain("interrupted");
  expect(host.textContent).toContain("Check before resuming");
  await act(async () => button("Open chat")?.click());
  expect(opened).toHaveBeenCalledWith("result-chat");
});

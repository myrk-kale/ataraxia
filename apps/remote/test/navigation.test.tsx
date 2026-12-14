// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { back, go, useRoute } from "../src/lib/route";
import { exportFile, fileName } from "../src/lib/share";
import { toMarkdown } from "../src/chat/export";

let seen: string[];
function Probe() {
  seen.push(useRoute().name);
  return null;
}

let transition: ReturnType<typeof vi.fn>;
let reduced = false;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") ? reduced : false, media: query, addEventListener() {}, removeEventListener() {} }));
  transition = vi.fn((update: () => void) => {
    update();
    return { finished: Promise.resolve() };
  });
  (document as unknown as { startViewTransition: unknown }).startViewTransition = transition;
  location.hash = "#/";
  seen = [];
  reduced = false;
});

afterEach(() => {
  delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
  vi.unstubAllGlobals();
});

async function mountProbe() {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));
  return () => act(async () => root.unmount());
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

it("a screen the person opens slides in; going back slides out", async () => {
  const stop = await mountProbe();
  go("/chat/abc");
  await settle();
  expect(transition).toHaveBeenCalledTimes(1);
  expect(seen.at(-1)).toBe("chat");
  back();
  await settle();
  expect(transition).toHaveBeenCalledTimes(2);
  await stop();
});

it("the system's own back gesture or a plain address change is not animated a second time", async () => {
  const stop = await mountProbe();
  location.hash = "#/settings";
  await settle();
  expect(seen.at(-1)).toBe("settings");
  expect(transition).not.toHaveBeenCalled();
  await stop();
});

it("switching tabs does not slide, and reduced motion turns every slide off", async () => {
  const stop = await mountProbe();
  go("/settings");
  await settle();
  expect(transition).not.toHaveBeenCalled();
  reduced = true;
  go("/chat/abc");
  await settle();
  expect(transition).not.toHaveBeenCalled();
  expect(seen.at(-1)).toBe("chat");
  await stop();
});

function stubShare(options: { touch: boolean; canShare: boolean; share?: () => Promise<void> }) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: options.touch && query.includes("coarse"), media: query, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => options.canShare });
  const share = vi.fn(options.share ?? (async () => undefined));
  Object.defineProperty(navigator, "share", { configurable: true, value: share });
  return share;
}

it("on a phone, exporting opens the system share sheet with the file", async () => {
  const share = stubShare({ touch: true, canShare: true });
  await expect(exportFile("talk.md", "# hi")).resolves.toBe("shared");
  expect(share).toHaveBeenCalledOnce();
  const [data] = share.mock.calls[0] as unknown as [{ files: File[] }];
  expect(data.files[0]!.name).toBe("talk.md");
  expect(await data.files[0]!.text()).toBe("# hi");
});

it("closing the share sheet is not an error and does not download anything", async () => {
  stubShare({ touch: true, canShare: true, share: async () => void (() => { throw new DOMException("closed", "AbortError"); })() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  await expect(exportFile("talk.md", "x")).resolves.toBe("cancelled");
  expect(click).not.toHaveBeenCalled();
});

it("on a computer, exporting downloads the file", async () => {
  const share = stubShare({ touch: false, canShare: true });
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("talk.md");
  });
  await expect(exportFile("talk.md", "x")).resolves.toBe("downloaded");
  expect(click).toHaveBeenCalledOnce();
  expect(share).not.toHaveBeenCalled();
});

it("the exported conversation holds what was said and which tools ran, not reasoning or output", () => {
  const text = toMarkdown("Add remote", [
    { kind: "message", id: "1", role: "user", text: "Do it", turnId: null },
    { kind: "message", id: "2", role: "reasoning", text: "secret thoughts", turnId: null },
    { kind: "tool", callId: "k", turnId: "t", name: "Bash", input: "{}", output: "TOKEN=abc", status: "done" },
    { kind: "message", id: "3", role: "assistant", text: "Done.", turnId: null },
  ]);
  expect(text).toBe("# Add remote\n\n## You\n\nDo it\n\n> Ran `Bash` (done)\n\n## Agent\n\nDone.\n");
  expect(fileName("Add remote: mode!", "md")).toBe("add-remote-mode.md");
});

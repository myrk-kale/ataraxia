// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { loadDismissed, remindersOf, saveDismissed, type HarnessRelease } from "./harnessUpdates";

const release = (provider: HarnessRelease["provider"], over: Partial<HarnessRelease> = {}): HarnessRelease => ({
  provider,
  name: provider,
  installed: "1.0.0",
  latest: "1.1.0",
  outdated: true,
  command: `${provider} update`,
  ...over,
});

beforeEach(() => window.localStorage.clear());

describe("which agents the person is reminded about", () => {
  it("are the ones behind, and not the ones up to date or with no known newest release", () => {
    const found = [release("claude"), release("codex", { outdated: false }), release("opencode", { latest: null })];
    expect(remindersOf(found, {}).map((item) => item.provider)).toEqual(["claude"]);
  });

  it("leaves out a release the person put off, and asks again for a newer one", () => {
    const found = [release("claude")];
    expect(remindersOf(found, { claude: "1.1.0" })).toEqual([]);
    expect(remindersOf([release("claude", { latest: "1.2.0" })], { claude: "1.1.0" })).toHaveLength(1);
  });

  it("keeps what was put off across restarts, and survives a damaged record", () => {
    saveDismissed({ claude: "1.1.0" });
    expect(loadDismissed()).toEqual({ claude: "1.1.0" });
    window.localStorage.setItem("ataraxia.harnessUpdates.dismissed", "{not json");
    expect(loadDismissed()).toEqual({});
    window.localStorage.setItem("ataraxia.harnessUpdates.dismissed", "[1]");
    expect(loadDismissed()).toEqual({});
  });
});

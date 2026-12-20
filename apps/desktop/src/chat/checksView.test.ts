import { describe, expect, it } from "vitest";
import type { ChecksStatus, Finding } from "../lib/insights";
import { place, viewChecks } from "./checksView";

const finding = (severity: string, path = "src/a.ts"): Finding => ({
  kind: "linter", check: "no-any", repository: "demo", path, line: 3, severity, message: "No any",
});

const STATUS: ChecksStatus = {
  repositories: [{
    name: "demo",
    linters: [
      { id: "no-any", file: ".agents/linters/ts.yml", language: "TypeScript", severity: "error", message: "No any" },
      { id: "old", file: ".agents/linters/ts.yml", language: "TypeScript", severity: "off", message: "" },
    ],
    judges: [{ name: "naming", file: ".agents/judges/naming.md", description: "Generic names", paths: [] }],
    instructions: ["AGENTS.md"],
    skills: ["release"],
    problems: [],
  }],
  linted: null,
  judged: null,
  judging: [],
};

describe("viewChecks", () => {
  it("counts what the repository gives its agents, leaving out the rules turned off", () => {
    const view = viewChecks(STATUS);
    expect(view).toMatchObject({ linters: 1, judges: 1, instructions: ["AGENTS.md"], skills: 1, empty: false, attention: false });
    expect(view.lint).toEqual({ kind: "none" });
  });

  it("says a pass was clean, or how much it found, errors first", () => {
    const run = { id: "1", sessionId: "s", turnId: "t", createdAt: "", checks: 1, files: 2, sent: true };
    const clean = viewChecks({ ...STATUS, linted: { ...run, kind: "linter", findings: [] }, judged: { ...run, kind: "judge", findings: [] } });
    expect(clean.lint).toEqual({ kind: "clean", text: "clean" });
    expect(clean.judge).toEqual({ kind: "clean", text: "passed" });
    const dirty = viewChecks({ ...STATUS, linted: { ...run, kind: "linter", findings: [finding("hint", "b.ts"), finding("error")] } });
    expect(dirty.lint).toEqual({ kind: "found", text: "2 found" });
    expect(dirty.findings.map((item) => item.severity)).toEqual(["error", "hint"]);
    expect(dirty.attention).toBe(true);
  });

  it("names the judge at work", () => {
    expect(viewChecks({ ...STATUS, judging: ["naming"] }).judge).toEqual({ kind: "working", text: "naming…" });
    expect(viewChecks({ ...STATUS, judging: ["a", "b"] }).judge).toEqual({ kind: "working", text: "2 reading…" });
  });

  it("is empty when the repositories have nothing for agents, and wants a look when a file is broken", () => {
    const bare = { name: "demo", linters: [], judges: [], instructions: [], skills: [], problems: [] };
    expect(viewChecks({ ...STATUS, repositories: [bare] }).empty).toBe(true);
    const broken = viewChecks({ ...STATUS, repositories: [{ ...bare, problems: [".agents/linters/x.yml: bad yaml"] }] });
    expect(broken).toMatchObject({ empty: false, attention: true });
  });

  it("puts the place of a finding as path:line", () => {
    expect(place(finding("error"), false)).toBe("src/a.ts:3");
    expect(place({ ...finding("error"), line: null }, true)).toBe("demo/src/a.ts");
  });
});

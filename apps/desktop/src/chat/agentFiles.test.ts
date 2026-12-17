import { describe, expect, it } from "vitest";
import { agentFilesFirst, isAgentFile } from "./agentFiles";

describe("isAgentFile", () => {
  it("knows the files that steer agents", () => {
    expect(isAgentFile(".agents/linters/no-any.yml")).toBe(true);
    expect(isAgentFile(".agents/judges/naming.md")).toBe(true);
    expect(isAgentFile("packages/core/.agents/skills/x/SKILL.md")).toBe(true);
    expect(isAgentFile("AGENTS.md")).toBe(true);
    expect(isAgentFile("apps/web/CLAUDE.md")).toBe(true);
  });

  it("leaves the rest alone", () => {
    expect(isAgentFile("src/agents.ts")).toBe(false);
    expect(isAgentFile("docs/.agents")).toBe(false);
    expect(isAgentFile("README.md")).toBe(false);
  });
});

describe("agentFilesFirst", () => {
  it("puts the agent files first and keeps each group's order", () => {
    const paths = ["b.ts", "AGENTS.md", "a.ts", ".agents/linters/x.yml"];
    expect(agentFilesFirst(paths, (path) => path)).toEqual(["AGENTS.md", ".agents/linters/x.yml", "b.ts", "a.ts"]);
  });
});

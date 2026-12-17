import type { ChecksRun, ChecksStatus, Finding } from "../lib/insights";

/** How a kind of check stands after its last pass, said in a word or two. */
export type PassState =
  | { kind: "none" }
  | { kind: "working"; text: string }
  | { kind: "clean"; text: string }
  | { kind: "found"; text: string };

export type ChecksView = {
  linters: number;
  judges: number;
  instructions: string[];
  skills: number;
  problems: string[];
  lint: PassState;
  judge: PassState;
  /** The findings of the last passes, the ones sent back to the agent first. */
  findings: Finding[];
  /** Something wants a look: findings, or a file of `.agents/` that could not be used. */
  attention: boolean;
  /** The repositories give their agents nothing at all. */
  empty: boolean;
  /** More than one repository, so each item says which. */
  several: boolean;
};

const found = (count: number) => `${count} found`;

function passState(run: ChecksRun | null): PassState {
  if (!run) return { kind: "none" };
  if (run.findings.length > 0) return { kind: "found", text: found(run.findings.length) };
  return { kind: "clean", text: run.kind === "judge" ? "passed" : "clean" };
}

const weight = (finding: Finding) => (finding.severity === "error" ? 0 : finding.severity === "warning" ? 1 : 2);

export function viewChecks(status: ChecksStatus): ChecksView {
  const repositories = status.repositories;
  const linters = repositories.reduce((sum, repo) => sum + repo.linters.filter((rule) => rule.severity !== "off").length, 0);
  const judges = repositories.reduce((sum, repo) => sum + repo.judges.length, 0);
  const instructions = [...new Set(repositories.flatMap((repo) => repo.instructions))];
  const skills = repositories.reduce((sum, repo) => sum + repo.skills.length, 0);
  const several = repositories.length > 1;
  const problems = repositories.flatMap((repo) => repo.problems.map((problem) => (several ? `${repo.name}: ${problem}` : problem)));
  const judge: PassState =
    status.judging.length > 0
      ? { kind: "working", text: status.judging.length === 1 ? `${status.judging[0]}…` : `${status.judging.length} reading…` }
      : passState(status.judged);
  const findings = [...(status.linted?.findings ?? []), ...(status.judged?.findings ?? [])].sort((a, b) => weight(a) - weight(b));
  return {
    linters,
    judges,
    instructions,
    skills,
    problems,
    lint: passState(status.linted),
    judge,
    findings,
    attention: findings.length > 0 || problems.length > 0,
    empty: linters + judges + instructions.length + skills + problems.length === 0,
    several,
  };
}

/** `src/a.ts:12`, or the path alone when the check did not point at a line. */
export const place = (finding: Finding, several: boolean) =>
  `${several ? `${finding.repository}/` : ""}${finding.path}${finding.line === null ? "" : `:${finding.line}`}`;

import { Check, ClipboardList, GitPullRequest, MessageSquarePlus } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, Window } from "./kit";

const PLAN_STEPS = [
  { id: "#1", title: "Model run and step types", files: "3 files" },
  { id: "#2", title: "Wire MCP plan tools", files: "4 files" },
  { id: "#3", title: "Render plan card in chat", files: "5 files" },
] as const;

/** A structured plan is written, commented on inline, and approved before any file is edited. */
export function PlanAndExecuteScene() {
  const frame = useCurrentFrame();
  const approved = frame >= 120;
  return (
    <Scene label="In Plan and Execute mode the agent writes a three-step plan with file counts. You highlight a line to attach a comment, then approve the plan so execution starts step by step">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <Window title="Plan & Execute">
            <div className="grid gap-2.5 p-4 text-[13px]">
              <p className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold">
                  <ClipboardList aria-hidden="true" size={15} /> Structured plan
                </span>
                <span className="font-mono text-[12px] text-cg-muted-strong">3 steps · 0 edited</span>
              </p>
              {PLAN_STEPS.map((step, index) => (
                <Appear key={step.id} at={16 + index * 10} lift={6}>
                  <p className="flex items-center justify-between rounded-lg border border-cg-line bg-cg-sidebar/50 px-3 py-1.5">
                    <span>
                      <span className="mr-2 font-mono font-semibold text-cg-accent">{step.id}</span>
                      <span>{step.title}</span>
                    </span>
                    <span className="font-mono text-[12px] text-cg-muted-strong">{step.files}</span>
                  </p>
                </Appear>
              ))}
            </div>
          </Window>
        </Appear>
        <Appear at={66} lift={8}>
          <div className="flex items-center justify-between rounded-2xl border border-cg-line-strong bg-cg-panel px-4 py-3 text-[13px] shadow-cg-float">
            <span className="flex items-center gap-2 text-cg-muted-strong">
              <MessageSquarePlus aria-hidden="true" size={15} />
              {approved ? "Plan approved · executing step #1" : "Keep step #2 scoped to MCP only"}
            </span>
            {approved ? (
              <Pop at={120}>
                <span className="flex items-center gap-1 font-medium text-cg-add-fg">
                  <Check aria-hidden="true" size={15} /> Approved
                </span>
              </Pop>
            ) : (
              <span className="rounded-full border border-cg-line-strong px-2.5 py-0.5 font-medium">Review</span>
            )}
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const VIRTUAL_PRS = [
  { id: "PR #1", title: "Model run and step types", add: "+142", del: "-6" },
  { id: "PR #2", title: "Wire MCP plan tools", add: "+98", del: "-12" },
  { id: "PR #3", title: "Render plan card in chat", add: "+210", del: "-4" },
] as const;

/** Each completed step becomes an isolated Virtual PR with its own side-by-side diff. */
export function VirtualPrsScene() {
  const frame = useCurrentFrame();
  const opened = frame >= 86;
  return (
    <Scene label="Three completed steps appear as separate Virtual PRs with line counts. Opening Virtual PR number two shows its isolated side-by-side diff and an inline review comment">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <div className="grid gap-2 rounded-2xl border border-cg-line bg-cg-panel p-4 text-[13px]">
            <p className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-semibold">
                <GitPullRequest aria-hidden="true" size={15} /> Virtual PRs
              </span>
              <span className="text-[12px] text-cg-muted-strong">3/3 done</span>
            </p>
            {VIRTUAL_PRS.map((pr, index) => (
              <Appear key={pr.id} at={14 + index * 10} lift={4}>
                <p
                  className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 font-mono text-[12px] ${
                    opened && index === 1 ? "bg-cg-tint font-semibold" : ""
                  }`}
                >
                  <span>
                    {pr.id} · {pr.title}
                  </span>
                  <span>
                    <span className="text-cg-add-fg">{pr.add}</span>{" "}
                    <span className="text-cg-del-fg">{pr.del}</span>
                  </span>
                </p>
              </Appear>
            ))}
          </div>
        </Appear>
        {opened ? (
          <Appear at={86} lift={8}>
            <div className="grid gap-1.5 rounded-2xl border border-cg-line-strong bg-cg-panel p-4 font-mono text-[12px] shadow-cg-float">
              <span className="text-cg-muted-strong">src/api/plan_execute.rs</span>
              <span className="rounded bg-cg-add-bg px-2 py-0.5 text-cg-add-fg">+ pub fn complete_step(step_id)</span>
              <Appear at={120} lift={4}>
                <span className="font-sans text-[13px] text-cg-muted-strong">
                  Side-by-side diff &amp; inline comments back to chat
                </span>
              </Appear>
            </div>
          </Appear>
        ) : null}
      </div>
    </Scene>
  );
}

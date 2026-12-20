import { Check, Circle, ShieldCheck } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, Window, progress } from "./kit";

/** A command that needs the network is refused inside the sandbox, then runs outside it once reviewed. */
export function CommandSandboxScene() {
  const frame = useCurrentFrame();
  const retried = frame >= 80;
  const reviewed = frame >= 120;
  return (
    <Scene label="An agent runs git status inside the sandbox and it works. Then curl is refused for lack of network. The agent asks run_outside_sandbox, Ataraxia reviews the command and it runs. A list of allowed CLIs sits below">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <Window title="Sandbox">
            <div className="grid gap-2 p-4 font-mono text-[13px]">
              <p className="flex items-center justify-between">
                <span>$ git status</span>
                <Pop at={16}><Check aria-hidden="true" className="text-cg-add-fg" size={16} /></Pop>
              </p>
              <p className="flex items-center justify-between">
                <span>$ curl api.example.com</span>
                <Appear at={34} lift={4}><span className="text-cg-amber-text">no network here</span></Appear>
              </p>
              {retried ? (
                <Appear at={80} lift={6}>
                  <p className="flex items-center justify-between rounded-lg bg-cg-tint px-3 py-2">
                    <span>run_outside_sandbox</span>
                    {reviewed ? (
                      <Pop at={120}><span className="flex items-center gap-1 text-cg-add-fg"><ShieldCheck aria-hidden="true" size={15} /> reviewed, allowed</span></Pop>
                    ) : (
                      <span className="text-cg-muted-strong" style={{ opacity: 0.5 + 0.5 * progress(frame, 90, 20) }}>reviewing…</span>
                    )}
                  </p>
                </Appear>
              ) : null}
            </div>
          </Window>
        </Appear>
        <Appear at={56} lift={10}>
          <div className="grid gap-2 rounded-2xl border border-cg-line bg-cg-panel p-4 text-[14px]">
            <span className="font-semibold">Settings &gt; Allowed CLIs</span>
            <div className="flex flex-wrap gap-2 font-mono text-[13px]">
              {["git", "cargo", "node", "gh"].map((name, index) => (
                <Appear key={name} at={64 + index * 6} lift={4}>
                  <span className="rounded-full border border-cg-line-strong px-3 py-0.5">{name}</span>
                </Appear>
              ))}
            </div>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const FINDINGS = [
  { where: "api.ts:12", rule: "no-compat-shim", tone: "text-cg-amber-text", note: "error" },
  { where: "chat.ts:48", rule: "no-any", tone: "text-cg-muted-strong", note: "warning" },
] as const;

/** The linters and judges a repository keeps in .agents/, and what they report after a turn. */
export function AgentChecksScene() {
  const frame = useCurrentFrame();
  const fixed = frame >= 130;
  return (
    <Scene label="A repository keeps a linter rule and a judge in its .agents folder. After the agent's turn the Checks panel lists two findings, and the agent fixes them on its next turn">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <div className="grid gap-1 rounded-2xl border border-cg-line bg-cg-panel p-4 font-mono text-[13px]">
            <span className="text-cg-muted-strong">.agents/</span>
            <span>  linters/no-compat-shim.yml</span>
            <span>  judges/naming.md</span>
          </div>
        </Appear>
        <Appear at={30} lift={10}>
          <div className="grid gap-2 rounded-2xl border border-cg-line-strong bg-cg-panel p-4 text-[14px] shadow-cg-float">
            <p className="flex items-center justify-between">
              <span className="font-semibold">Checks</span>
              <span className="text-[13px] text-cg-muted-strong">1 linter · 1 judge</span>
            </p>
            {FINDINGS.map((finding, index) => (
              <Appear key={finding.rule} at={48 + index * 14} lift={4}>
                <p className="flex items-center justify-between font-mono text-[13px]">
                  <span>{finding.where} {finding.rule}</span>
                  {fixed ? <Check aria-hidden="true" className="text-cg-add-fg" size={16} /> : <span className={finding.tone}>{finding.note}</span>}
                </p>
              </Appear>
            ))}
            <Appear at={90} lift={4}>
              <p className="text-[13px] text-cg-muted-strong">{fixed ? "Fixed in the next turn" : "Sent back to the agent"}</p>
            </Appear>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const STEPS = [
  { text: "Make the delay configurable", done: 40 },
  { text: "Add a test", done: 85 },
  { text: "Rename the option", done: 130 },
] as const;

/** The checklist the agent keeps for a chat, and the quiet count above the composer. */
export function ChatChecklistScene() {
  const frame = useCurrentFrame();
  const closed = STEPS.filter((step) => frame >= step.done).length;
  return (
    <Scene label="The agent writes a checklist of what was asked, three steps. They tick off one by one, and a small count above the message box goes from zero of three to three of three">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <div className="grid gap-2.5 rounded-2xl border border-cg-line bg-cg-panel p-4 text-[14px]">
            {STEPS.map((step, index) => {
              const done = frame >= step.done;
              return (
                <Appear key={step.text} at={10 + index * 8} lift={4}>
                  <p className="flex items-center gap-2.5">
                    {done ? <Pop at={step.done}><Check aria-hidden="true" className="text-cg-add-fg" size={16} /></Pop> : <Circle aria-hidden="true" className="text-cg-muted" size={16} />}
                    <span className={done ? "text-cg-muted-strong line-through" : ""}>{step.text}</span>
                  </p>
                </Appear>
              );
            })}
          </div>
        </Appear>
        <Appear at={34} lift={6}>
          <div className="grid gap-1.5">
            <span className="font-mono text-[12px] text-cg-muted-strong">{closed}/{STEPS.length}</span>
            <div className="rounded-xl border border-cg-line-strong bg-cg-panel px-4 py-3 text-[14px] text-cg-muted">Message the agent…</div>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const PARTS = ["Cache", "Tests", "Docs"] as const;

/** The manager hands every part to a worker and merges; only the developer ends the run. */
export function ManagerDelegatesScene() {
  const frame = useCurrentFrame();
  const merged = frame >= 110;
  return (
    <Scene label="The Multitask manager writes a three line plan and hands each part to a worker on a cheaper model. When they finish it merges, runs the checks and clears the workers. The run stays open until you end it">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <div className="grid gap-1.5 rounded-2xl border border-cg-line bg-cg-panel p-4 text-[14px]">
            <span className="font-semibold">Manager</span>
            <span className="text-cg-muted-strong">Plan: {PARTS.join(", ").toLowerCase()}. One worker each.</span>
          </div>
        </Appear>
        <div className="flex gap-3">
          {PARTS.map((part, index) => (
            <Appear key={part} at={28 + index * 10} lift={8} className="flex-1">
              <div className="grid gap-1 rounded-xl border border-cg-line bg-cg-panel p-3 text-[13px]">
                <span className="font-semibold">{part}</span>
                <span className="text-cg-muted-strong">{merged ? "merged" : "cheaper model"}</span>
              </div>
            </Appear>
          ))}
        </div>
        <Appear at={110} lift={6}>
          <p className="text-[13px] text-cg-muted-strong">Merged, checked, cleared. The run stays open until you end it.</p>
        </Appear>
      </div>
    </Scene>
  );
}

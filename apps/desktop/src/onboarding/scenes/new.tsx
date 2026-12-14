import { BookOpen, Bell, Bot, Check, CircleAlert, Clock, Eye, User, FileSpreadsheet, FileText, GitFork, GripVertical, LoaderCircle, Pause, Play, Presentation, ShieldAlert, Smartphone, X, Maximize2, Zap } from "lucide-react";
import { interpolate, useCurrentFrame } from "remotion";
import { mantlePath } from "../../pet/Manta";
import { Appear, Pointer, Pop, Scene, Typed, Window, progress } from "./kit";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** A spinner that turns with the frame, so that it moves in a still render too. */
function Spin({ size = 16 }: { size?: number }) {
  const frame = useCurrentFrame();
  return <LoaderCircle aria-hidden="true" className="text-cg-accent" size={size} style={{ rotate: `${frame * 12}deg` }} />;
}

/** The manta, in a glass pool, that knocks on the glass when an agent waits for you. */
export function MantaScene() {
  const frame = useCurrentFrame();
  const swim = Math.sin(frame / 14);
  const flap = Math.sin(frame / 7);
  const knock = progress(frame, 96, 12) * (1 - progress(frame, 132, 16));
  const waves = [0, 1, 2].map((index) => progress(frame, 100 + index * 14, 34));
  return (
    <Scene label="A manta swimming in a glass pool, knocking on the glass when an agent waits for you">
      <div className="relative h-[330px] w-[470px] overflow-hidden rounded-[28px] border border-cg-line-strong bg-cg-panel shadow-cg-float">
        <span aria-hidden="true" className="absolute inset-0" style={{ background: "radial-gradient(ellipse at 40% 30%, color-mix(in srgb, var(--color-cg-accent) 22%, transparent), transparent 70%)" }} />
        <svg aria-hidden="true" className="absolute left-1/2 top-[30px]" height="250" style={{ translate: `calc(-50% + ${swim * 26}px) ${Math.cos(frame / 20) * 6 - knock * 18}px`, scale: 1 + knock * 0.26 }} viewBox="0 0 160 160" width="250">
          <path d={mantlePath(flap * 5, flap * 9, swim * 3)} fill="var(--color-cg-ink)" opacity=".92" />
          <circle cx="68" cy="82" fill="var(--color-cg-panel)" r="4" />
          <circle cx="92" cy="82" fill="var(--color-cg-panel)" r="4" />
        </svg>
        {waves.map((wave, index) => (
          <span key={index} className="absolute top-[130px] left-1/2 h-[120px] w-[120px] rounded-full border-2 border-cg-accent" style={{ translate: "-50% -50%", opacity: wave > 0 ? (1 - wave) * 0.7 : 0, scale: 0.3 + wave * 2.1 }} />
        ))}
        <Appear at={104} className="absolute right-5 bottom-5 left-5" lift={18}>
          <div className="flex items-center gap-3 rounded-[14px] border border-cg-line-strong bg-cg-panel px-4 py-3 shadow-cg-pop">
            <Bell aria-hidden="true" className="flex-none text-cg-amber" size={20} />
            <p className="text-[15px] leading-snug text-cg-ink">Claude Code asks: run the migrations?</p>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

const CHATS = [
  { name: "Retry uploads", state: "working" },
  { name: "Fix the login form", state: "waiting" },
  { name: "Bump dependencies", state: "done" },
] as const;

function StateMark({ state }: { state: (typeof CHATS)[number]["state"] | "fork" }) {
  if (state === "working") return <Spin size={15} />;
  if (state === "waiting") return <CircleAlert aria-hidden="true" className="text-cg-amber" size={15} />;
  if (state === "fork") return <GitFork aria-hidden="true" className="text-cg-accent" size={15} />;
  return <Check aria-hidden="true" className="text-cg-green" size={15} />;
}

export function WindowsScene() {
  const frame = useCurrentFrame();
  const press = interpolate(frame, [96, 100, 108], [0, 1, 0], clamp);
  return (
    <Scene label="Two chats in two windows, a list of what each chat is doing, and a fork from a reply">
      <div className="flex w-[540px] flex-col gap-4">
        <div className="flex gap-4">
          {[0, 1].map((index) => (
            <Appear key={index} at={6 + index * 14} className="relative flex-1">
              <Window className="h-[190px]" title={index === 0 ? "Retry uploads" : "Fix the login form"}>
                <div className="flex flex-col gap-2.5 p-3.5">
                  {[210, 160, 190].map((width, line) => (
                    <span key={line} className="h-2 rounded-full bg-cg-line-strong" style={{ width: width * (index ? 0.85 : 1) * progress(frame, 20 + index * 14 + line * 6, 24) }} />
                  ))}
                </div>
                {index === 0 ? (
                  <span className="absolute right-3 bottom-3 flex items-center gap-1.5 rounded-full border border-cg-line-strong bg-cg-panel px-3 py-1 text-[12px] font-semibold text-cg-ink" style={{ opacity: progress(frame, 70, 14), scale: 1 - press * 0.1, borderColor: press > 0.3 ? "var(--color-cg-accent)" : undefined }}>
                    <GitFork aria-hidden="true" size={12} /> Fork
                  </span>
                ) : null}
              </Window>
            </Appear>
          ))}
        </div>
        <Window title="Sessions">
          <ul className="flex flex-col gap-0.5 p-2.5">
            {CHATS.map((chat, index) => (
              <Appear key={chat.name} at={44 + index * 8} lift={8}>
                <li className="flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[14px] text-cg-ink">
                  <StateMark state={chat.state} />
                  {chat.name}
                </li>
              </Appear>
            ))}
            <Appear at={112} lift={8}>
              <li className="flex items-center gap-2.5 rounded-[8px] bg-cg-accent-bg px-2.5 py-1.5 text-[14px] text-cg-ink">
                <StateMark state="fork" />
                Retry uploads, forked
              </li>
            </Appear>
          </ul>
        </Window>
      </div>
      <Pointer clickAt={98} path={[[60, 560, 470], [96, 470, 218]]} />
    </Scene>
  );
}

const WORKERS = [
  { name: "api", x: 110, y: 380 },
  { name: "ui", x: 300, y: 430 },
  { name: "tests", x: 490, y: 380 },
] as const;
const MANAGER = { x: 300, y: 130 } as const;

function Drop({ x, y, r, label, delay }: { x: number; y: number; r: number; label: string; delay: number }) {
  const frame = useCurrentFrame();
  const shown = progress(frame, delay, 18);
  const wobble = Math.sin((frame + delay * 3) / 10) * 2;
  return (
    <g style={{ opacity: shown, translate: `0px ${(1 - shown) * 14}px` }}>
      <circle cx={x} cy={y} fill="var(--color-cg-accent)" opacity=".22" r={r + 12 + wobble} />
      <circle cx={x} cy={y} fill="var(--color-cg-accent)" opacity=".9" r={r + wobble * 0.4} />
      <circle cx={x - r * 0.3} cy={y - r * 0.35} fill="#fff" opacity=".55" r={r * 0.22} />
      <text className="fill-cg-ink" fontSize="15" fontWeight="600" textAnchor="middle" x={x} y={y + r + 28}>{label}</text>
    </g>
  );
}

export function MultitaskScene() {
  const frame = useCurrentFrame();
  const merged = progress(frame, 170, 14, (value) => value);
  return (
    <Scene label="A manager agent splits a request among workers that talk to each other, then merges their work">
      <svg aria-hidden="true" className="absolute inset-0" height="560" viewBox="0 0 600 560" width="600">
        {WORKERS.map((worker, index) => (
          <line key={worker.name} className="stroke-cg-line-strong" strokeDasharray="4 6" strokeWidth="1.5" x1={MANAGER.x} x2={worker.x} y1={MANAGER.y} y2={worker.y} style={{ opacity: progress(frame, 14 + index * 8, 18) }} />
        ))}
        <line className="stroke-cg-line-strong" strokeDasharray="4 6" strokeWidth="1.5" x1={WORKERS[0].x} x2={WORKERS[2].x} y1={WORKERS[0].y} y2={WORKERS[2].y} style={{ opacity: progress(frame, 100, 18) }} />
        <Drop delay={4} label="Manager" r={34} x={MANAGER.x} y={MANAGER.y} />
        {WORKERS.map((worker, index) => (
          <Drop key={worker.name} delay={16 + index * 8} label={worker.name} r={26} x={worker.x} y={worker.y} />
        ))}
        {WORKERS.map((worker, index) => {
          const out = progress(frame, 44 + index * 10, 26, (value) => value);
          const back = progress(frame, 140 + index * 8, 26, (value) => value);
          return (
            <g key={worker.name}>
              {out > 0 && out < 1 ? <circle cx={MANAGER.x + (worker.x - MANAGER.x) * out} cy={MANAGER.y + (worker.y - MANAGER.y) * out} fill="var(--color-cg-accent)" r="7" /> : null}
              {back > 0 && back < 1 ? <circle cx={worker.x + (MANAGER.x - worker.x) * back} cy={worker.y + (MANAGER.y - worker.y) * back} fill="var(--color-cg-green)" r="7" /> : null}
            </g>
          );
        })}
        {(() => {
          const talk = progress(frame, 104, 40, (value) => value);
          return talk > 0 && talk < 1 ? <circle cx={WORKERS[0].x + (WORKERS[2].x - WORKERS[0].x) * talk} cy={WORKERS[0].y} fill="var(--color-cg-amber)" r="6" /> : null;
        })()}
      </svg>
      <Appear at={10} className="absolute top-[46px] left-1/2" style={{ translate: "-50% 0" }}>
        <span className="rounded-full border border-cg-line-strong bg-cg-panel px-4 py-1.5 text-[14px] text-cg-ink shadow-cg-float">“Move uploads to the new API”</span>
      </Appear>
      <Pop at={176} className="absolute bottom-[40px] left-1/2" style={{ translate: "-50% 0" }}>
        <span className="flex items-center gap-2 rounded-full bg-cg-green px-4 py-2 text-[14px] font-semibold text-white" style={{ opacity: merged }}>
          <Check aria-hidden="true" size={15} /> Merged, checks pass
        </span>
      </Pop>
    </Scene>
  );
}

const JOBS = [
  { name: "Morning triage", when: "Every day, 9:00", kind: "Automation" },
  { name: "Release watcher", when: "Every 30 minutes", kind: "Bot" },
] as const;

export function ScheduledScene() {
  const frame = useCurrentFrame();
  const on = progress(frame, 56, 10);
  const ran = frame >= 104;
  return (
    <Scene label="Scheduled automations and bots that start chats by themselves, with a history of runs">
      <Window className="w-[490px]" title="Scheduled work">
        <ul className="flex flex-col gap-2.5 p-4">
          {JOBS.map((job, index) => (
            <Appear key={job.name} at={8 + index * 12}>
              <li className="flex items-center gap-3 rounded-[12px] border border-cg-line bg-cg-tint px-3.5 py-3">
                <Clock aria-hidden="true" className="flex-none text-cg-accent" size={20} />
                <span className="flex-1">
                  <span className="block text-[16px] font-semibold text-cg-ink">{job.name}</span>
                  <span className="block text-[13px] text-cg-muted-strong">{job.kind} · {job.when}</span>
                </span>
                <span className="flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold" style={{ background: index === 0 && on > 0.5 ? "var(--color-cg-green)" : "var(--color-cg-control)", color: index === 0 && on > 0.5 ? "#fff" : "var(--color-cg-muted-strong)" }}>
                  {index === 0 && on > 0.5 ? <Play aria-hidden="true" size={11} /> : <Pause aria-hidden="true" size={11} />}
                  {index === 0 && on > 0.5 ? "Active" : "Paused"}
                </span>
              </li>
            </Appear>
          ))}
        </ul>
        <div className="border-t border-cg-line px-4 py-3.5">
          <p className="mb-2 text-[12px] font-semibold tracking-wide text-cg-muted-strong uppercase">History</p>
          {ran ? (
            <Appear at={104} lift={8}>
              <p className="flex items-center gap-2 text-[14px] text-cg-ink">
                <Check aria-hidden="true" className="text-cg-green" size={15} />
                <span className="font-mono text-[13px] text-cg-muted-strong">09:00</span>
                <Typed perSecond={45} start={108} text="Morning triage: new chat, 4 issues sorted" />
              </p>
            </Appear>
          ) : (
            <p className="text-[14px] text-cg-muted">No runs yet</p>
          )}
        </div>
      </Window>
      <Pointer clickAt={58} path={[[20, 520, 420], [54, 452, 118]]} />
    </Scene>
  );
}

export function RulesScene() {
  const frame = useCurrentFrame();
  const level = Math.round(interpolate(frame, [20, 110], [38, 96], { ...clamp }));
  const fired = frame >= 114;
  const tone = level >= 90 ? "var(--color-cg-red)" : level >= 70 ? "var(--color-cg-amber)" : "var(--color-cg-green)";
  return (
    <Scene label="A rule that stops every chat and saves a handoff when the usage limit reaches 95 percent">
      <div className="flex w-[480px] flex-col gap-4">
        <Window title="Rules">
          <div className="flex flex-col gap-3.5 p-4">
            <Appear at={6} className="flex flex-wrap items-center gap-2 text-[15px] text-cg-ink">
              <span className="rounded-[7px] bg-cg-accent px-2 py-0.5 text-[12px] font-bold text-white">IF</span>
              5-hour limit ≥ 95%
              <span className="rounded-[7px] bg-cg-green px-2 py-0.5 text-[12px] font-bold text-white">THEN</span>
              stop all work, write a handoff
            </Appear>
            <Appear at={20}>
              <div className="flex items-center gap-3">
                <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-cg-tint">
                  <span className="block h-full rounded-full" style={{ width: `${level}%`, background: tone }} />
                </span>
                <span className="w-10 text-right font-mono text-[15px] font-semibold text-cg-ink">{level}%</span>
              </div>
            </Appear>
          </div>
        </Window>
        <Window title="Chats">
          <ul className="flex flex-col gap-0.5 p-2.5">
            {["Retry uploads", "Fix the login form", "Bump dependencies"].map((name, index) => (
              <li key={name} className="flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[14px] text-cg-ink" style={{ opacity: progress(frame, 30 + index * 8, 14) }}>
                {fired && progress(frame, 114 + index * 8, 8) > 0.5 ? <ShieldAlert aria-hidden="true" className="text-cg-red" size={15} /> : <Spin size={15} />}
                <span className="flex-1">{name}</span>
                {fired && progress(frame, 114 + index * 8, 8) > 0.5 ? <span className="text-[12px] text-cg-muted-strong">Stopped · handoff saved</span> : null}
              </li>
            ))}
          </ul>
        </Window>
        <Pop at={118} className="self-center">
          <span className="flex items-center gap-2 rounded-full bg-cg-accent px-4 py-1.5 text-[13px] font-semibold text-white">
            <Zap aria-hidden="true" size={14} /> Rule ran
          </span>
        </Pop>
        <Appear at={150} className="flex items-center justify-center gap-2 text-[13px] text-cg-muted-strong">
          <GripVertical aria-hidden="true" size={14} /> Queued messages can be reordered by dragging
        </Appear>
      </div>
    </Scene>
  );
}

const FILES = [
  { icon: FileText, name: "report.pdf", parts: "12 pages, one file each" },
  { icon: FileSpreadsheet, name: "budget.xlsx", parts: "Q1, Q2, Q3: one CSV per sheet" },
  { icon: Presentation, name: "deck.pptx", parts: "20 slides, in order" },
] as const;

export function FilesScene() {
  const frame = useCurrentFrame();
  return (
    <Scene label="A PDF, a spreadsheet and a presentation attached to a message, split into parts the agent can read">
      <div className="flex w-[520px] flex-col gap-5">
        <div className="flex flex-col gap-3">
          {FILES.map(({ icon: Icon, name, parts }, index) => {
            const at = 10 + index * 20;
            return (
              <div key={name} className="flex items-center gap-3">
                <Appear at={at} className="flex w-[190px] flex-none items-center gap-2.5 rounded-[12px] border border-cg-line-strong bg-cg-panel px-3.5 py-3 shadow-cg-float">
                  <Icon aria-hidden="true" className="text-cg-accent" size={22} />
                  <span className="text-[15px] font-semibold text-cg-ink">{name}</span>
                </Appear>
                <span aria-hidden="true" className="h-px flex-1 bg-cg-accent" style={{ transformOrigin: "left", scale: `${progress(frame, at + 34, 22)} 1` }} />
                <Appear at={at + 50} className="w-[200px] flex-none rounded-[10px] border border-cg-line bg-cg-tint px-3 py-2 text-[13px] leading-snug text-cg-ink" lift={8}>
                  {parts}
                </Appear>
              </div>
            );
          })}
        </div>
        <Appear at={150} className="self-center">
          <span className="flex items-center gap-2 rounded-full border border-cg-line-strong bg-cg-panel px-4 py-2 text-[14px] text-cg-ink shadow-cg-float">
            <Check aria-hidden="true" className="text-cg-green" size={15} /> The originals are kept; macros are never run
          </span>
        </Appear>
      </div>
    </Scene>
  );
}

export function PreviewScene() {
  const frame = useCurrentFrame();
  const drag = progress(frame, 120, 30);
  const x = 330 - drag * 0;
  const y = 330 - drag * 230;
  return (
    <Scene label="A small live preview of the agent's browser tab floating over the chat">
      <div className="absolute top-[60px] flex w-[500px] flex-col gap-3 opacity-70">
        {[420, 360, 440, 300, 400, 340].map((width, index) => (
          <span key={index} className="h-2.5 rounded-full bg-cg-line-strong" style={{ width, opacity: progress(frame, index * 5) }} />
        ))}
      </div>
      <Appear at={18} className="absolute w-[250px]" lift={30} style={{ left: x - 20, top: y - 40 }}>
        <div className="overflow-hidden rounded-[14px] border border-cg-line-strong bg-cg-panel shadow-cg-pop">
          <div className="flex items-center gap-1.5 border-b border-cg-line px-2.5 py-1.5">
            <span className="flex-1 truncate rounded-full bg-cg-tint px-2.5 py-0.5 font-mono text-[11px] text-cg-muted-strong">
              <Typed perSecond={22} start={30} text="staging.example.com/login" />
            </span>
            <Maximize2 aria-hidden="true" className="text-cg-muted-strong" size={12} />
            <X aria-hidden="true" className="text-cg-muted-strong" size={12} />
          </div>
          <div className="relative flex h-[150px] flex-col items-center justify-center gap-2 bg-cg-tint">
            <span className="h-2.5 w-24 rounded-full bg-cg-line-strong" />
            <span className="h-7 w-36 rounded-[7px] border border-cg-line-strong bg-cg-panel" />
            <span className="h-7 w-36 rounded-[7px] border border-cg-line-strong bg-cg-panel" />
            <span className="h-7 w-36 rounded-[7px] bg-cg-accent" style={{ opacity: 0.6 + 0.4 * progress(frame, 90, 12) }} />
          </div>
        </div>
      </Appear>
      <Pointer clickAt={92} path={[[40, 360, 300], [88, x + 90, y + 100]]} />
    </Scene>
  );
}

const DOCS = [
  { name: "About you", icon: User, text: "Prefers short answers, in Portuguese. Wants tests before refactors.", tokens: 312, max: 1000 },
  { name: "Journal of this workspace", icon: BookOpen, text: "Moving settings to the new panel: 3 of 5 done. Pick up from chat “Settings”.", tokens: 884, max: 2000 },
] as const;

/** The two notes that are always in front of the agent, with their size against the limit. */
export function ContextScene() {
  const frame = useCurrentFrame();
  return (
    <Scene label="Two notes, About you and the Journal of the workspace, kept by the agents and always in front of every chat, each with a size limit">
      <div className="flex w-[500px] flex-col gap-4">
        {DOCS.map((doc, index) => {
          const fill = progress(frame, 22 + index * 16, 40) * (doc.tokens / doc.max);
          return (
            <Appear key={doc.name} at={6 + index * 14}>
              <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
                <p className="flex items-center gap-2 text-[16px] font-semibold text-cg-ink">
                  <doc.icon aria-hidden="true" className="text-cg-accent" size={18} />
                  {doc.name}
                </p>
                <p className="mt-2 text-[14px] leading-6 text-cg-muted-strong">
                  <Typed perSecond={50} start={14 + index * 16} text={doc.text} />
                </p>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-cg-control">
                  <div className="h-full rounded-full bg-cg-accent" style={{ width: `${fill * 100}%` }} />
                </div>
                <p className="mt-1.5 text-[12px] text-cg-muted-strong tabular-nums">
                  {Math.round(fill * doc.max)} / {doc.max} tokens
                </p>
              </div>
            </Appear>
          );
        })}
        <Appear at={92}>
          <p className="flex items-center justify-center gap-2 text-[14px] font-medium text-cg-muted-strong">
            <Check aria-hidden="true" className="text-cg-green" size={15} />
            In front of every chat, rewritten by the agent as it learns
          </p>
        </Appear>
      </div>
    </Scene>
  );
}

/** A monitor that waits on a CI run outside the agent's turn, then wakes the agent. */
export function MonitorsScene() {
  const frame = useCurrentFrame();
  const done = frame >= 96;
  return (
    <Scene label="A monitor waits on a CI run outside the agent's turn and, when it ends, sends the agent a message so it gets a turn">
      <div className="flex w-[500px] flex-col gap-4">
        <Window title="Waiting on (1)">
          <div className="flex items-center gap-3 p-4">
            <Appear at={8} className="flex flex-1 items-center gap-3">
              <Eye aria-hidden="true" className="flex-none text-cg-muted" size={18} />
              <span className="flex-1 text-[16px] font-semibold text-cg-ink">release run 123</span>
              {done ? (
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-cg-green">
                  <Check aria-hidden="true" size={15} /> finished
                </span>
              ) : (
                <span className="flex items-center gap-2 text-[13px] text-cg-muted-strong tabular-nums">
                  <Spin size={15} /> {Math.min(9, 1 + Math.floor(frame / 10))} min
                </span>
              )}
            </Appear>
          </div>
        </Window>
        <Appear at={30}>
          <p className="rounded-[12px] border border-dashed border-cg-line-strong px-4 py-3 text-[14px] text-cg-muted-strong">
            The agent is free to do other work, or to stop. It does not sit in the terminal.
          </p>
        </Appear>
        {done ? (
          <Pop at={96}>
            <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
              <p className="flex items-center gap-2 text-[13px] font-semibold text-cg-muted-strong">
                <Eye aria-hidden="true" size={14} /> Monitor · finished, exit code 0
              </p>
              <p className="mt-1.5 text-[15px] text-cg-ink">
                <Typed perSecond={40} start={104} text="CI is green: merging and tagging the release." />
              </p>
            </div>
          </Pop>
        ) : null}
      </div>
    </Scene>
  );
}

/** The developer's MCP servers run by the app: one starts on the first call, one fails and says why. */
export function McpScene() {
  const frame = useCurrentFrame();
  const called = frame >= 70;
  const servers = [
    { name: "docs", state: called ? "running" : "not started" },
    { name: "tickets", state: "failed: npx not found" },
  ];
  return (
    <Scene label="Ataraxia runs the developer's MCP servers: one starts on the agent's first call, and one that failed says why">
      <div className="flex w-[500px] flex-col gap-4">
        <Window title="MCP servers of this chat">
          <div className="flex flex-col gap-3 p-4">
            {servers.map((server, index) => (
              <Appear key={server.name} at={8 + index * 12} className="flex items-center gap-3">
                <span className="flex-1 text-[16px] font-semibold text-cg-ink">{server.name}</span>
                {server.name === "docs" && called ? <Check aria-hidden="true" className="text-cg-green" size={15} /> : null}
                <span className={`text-[13px] ${server.state.startsWith("failed") ? "text-cg-red" : "text-cg-muted-strong"}`}>{server.state}</span>
              </Appear>
            ))}
          </div>
        </Window>
        <Appear at={36}>
          <p className="rounded-[12px] border border-dashed border-cg-line-strong px-4 py-3 text-[14px] text-cg-muted-strong">
            The agent calls call_tool. The app starts the server, or starts it again, and answers.
          </p>
        </Appear>
        {called ? (
          <Pop at={70}>
            <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
              <p className="text-[13px] font-semibold text-cg-muted-strong">docs · search</p>
              <p className="mt-1.5 text-[15px] text-cg-ink">
                <Typed perSecond={40} start={78} text="3 pages found about the release process." />
              </p>
            </div>
          </Pop>
        ) : null}
      </div>
    </Scene>
  );
}

/** The three dots, bouncing with the frame, so that they move in a still render too. */
function Dots({ at }: { at: number }) {
  const frame = useCurrentFrame();
  return (
    <span aria-hidden="true" className="flex items-center gap-1.5">
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="h-2 w-2 rounded-full bg-cg-muted-strong"
          style={{ opacity: 0.35 + 0.65 * Math.max(0, Math.sin((frame - at) / 4 - index * 0.9)), translate: `0 ${-3 * Math.max(0, Math.sin((frame - at) / 4 - index * 0.9))}px` }}
        />
      ))}
    </span>
  );
}

/** A usage limit stops the chat; the chat's own model writes the handoff, then the history says so. */
export function HandoffScene() {
  const frame = useCurrentFrame();
  const writing = frame >= 40 && frame < 110;
  const saved = frame >= 110;
  return (
    <Scene label="A usage limit stops the chat, three dots show the model writing the handoff, and a line in the history says it is saved">
      <div className="flex w-[500px] flex-col gap-4">
        <Window title="Chat · usage limit at 90%">
          <div className="flex min-h-[250px] flex-col gap-4 p-4">
            <Appear at={6} className="self-end rounded-[14px] bg-cg-panel-strong px-4 py-2.5 text-[15px] text-cg-ink">
              Keep going
            </Appear>
            <Appear at={18} className="max-w-[360px] text-[14px] text-cg-muted-strong">
              Running the tests for the parser…
            </Appear>
            <Appear at={30} className="flex items-center gap-2 text-[13px] font-semibold text-cg-red">
              <CircleAlert aria-hidden="true" size={14} /> Stopped: the 5-hour limit is at 90%
            </Appear>
            {writing ? <Dots at={40} /> : null}
            {saved ? (
              <Appear at={110} className="flex items-center gap-3 text-[13px] text-cg-muted">
                <span className="h-px flex-1 bg-cg-line" />
                <span>Handoff saved.</span>
                <span className="h-px flex-1 bg-cg-line" />
              </Appear>
            ) : null}
          </div>
        </Window>
        {frame >= 132 ? (
          <Pop at={132}>
            <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
              <p className="text-[13px] font-semibold text-cg-muted-strong">Next message, after switching agent</p>
              <p className="mt-1.5 text-[14px] text-cg-ink">
                <Typed perSecond={40} start={140} text="Goal: fix the parser. Stopped while running its tests. Next: run them again." />
              </p>
            </div>
          </Pop>
        ) : null}
      </div>
    </Scene>
  );
}

/** Choosing which tools of an MCP server agents may use: ticks appear, and a call to a tool that is off is refused. */
export function McpToolsScene() {
  const frame = useCurrentFrame();
  const tools = [
    { name: "search_docs", on: true },
    { name: "read_page", on: true },
    { name: "delete_page", on: false },
  ];
  return (
    <Scene label="An MCP server's tools with a tick for each one agents may use, and a call to a tool that is off refused">
      <div className="flex w-[500px] flex-col gap-4">
        <Window title="docs · Tools agents may use">
          <div className="flex flex-col gap-3 p-4">
            <Appear at={4} className="flex gap-1.5 text-[13px]">
              {["All tools", "Only these", "All except"].map((label) => (
                <span
                  key={label}
                  className={`rounded-[8px] border px-2.5 py-1 ${label === "Only these" ? "border-cg-line-strong bg-cg-tint font-semibold text-cg-ink" : "border-cg-line text-cg-muted-strong"}`}
                >
                  {label}
                </span>
              ))}
            </Appear>
            {tools.map((tool, index) => (
              <Appear key={tool.name} at={22 + index * 14} className="flex items-center gap-3">
                <span
                  className={`grid h-5 w-5 place-items-center rounded-[5px] border ${tool.on && progress(frame, 40 + index * 14, 8) > 0.5 ? "border-cg-accent bg-cg-accent text-white" : "border-cg-line-strong"}`}
                >
                  {tool.on && progress(frame, 40 + index * 14, 8) > 0.5 ? <Check aria-hidden="true" size={13} /> : null}
                </span>
                <span className="font-mono text-[15px] text-cg-ink">{tool.name}</span>
              </Appear>
            ))}
            <Appear at={76}>
              <p className="text-[13px] text-cg-muted-strong">2 of 3 allowed · every tool is allowed until you choose a list</p>
            </Appear>
          </div>
        </Window>
        {frame >= 96 ? (
          <Pop at={96}>
            <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
              <p className="text-[13px] font-semibold text-cg-muted-strong">Agent · call_tool delete_page</p>
              <p className="mt-1.5 text-[15px] text-cg-red">
                <Typed perSecond={40} start={104} text="“delete_page” of “docs” is turned off by the developer." />
              </p>
            </div>
          </Pop>
        ) : null}
      </div>
    </Scene>
  );
}

/** An agent calls on a subagent of another harness: it starts, works in the background, and answers. */
export function SubagentsScene() {
  const frame = useCurrentFrame();
  const done = frame >= 110;
  return (
    <Scene label="An agent of one harness starts a subagent of another, which works in the background and then hands its answer back">
      <div className="flex w-[500px] flex-col gap-4">
        <Window title="Claude Code · chat">
          <div className="flex min-h-[120px] flex-col gap-3 p-4">
            <Appear at={6} className="max-w-[360px] text-[14px] text-cg-ink">
              I will ask Codex for a second opinion while I keep going.
            </Appear>
            <Appear at={24} className="flex items-center gap-3 rounded-[10px] border border-cg-line px-3 py-2.5">
              <Bot aria-hidden="true" className="text-cg-accent" size={16} />
              <span className="flex-1 text-[14px] text-cg-ink">Codex · second opinion</span>
              {done ? (
                <span className="flex items-center gap-1.5 text-[13px] text-cg-green">
                  <Check aria-hidden="true" size={14} /> finished
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-[13px] text-cg-muted-strong">
                  <Spin size={14} /> working
                </span>
              )}
            </Appear>
          </div>
        </Window>
        {frame >= 40 ? (
          <Pop at={40}>
            <div className="rounded-[14px] border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
              <p className="text-[13px] font-semibold text-cg-muted-strong">Codex · read-only · same checkout</p>
              <p className="mt-1.5 text-[15px] text-cg-ink">
                <Typed perSecond={34} start={56} text="The retry loop never backs off; two callers share the counter." />
              </p>
            </div>
          </Pop>
        ) : null}
      </div>
    </Scene>
  );
}

/** A phone paired with the computer: the agent asks for permission, the phone answers, the work goes on. */
export function RemoteScene() {
  const frame = useCurrentFrame();
  const allowed = frame >= 100;
  return (
    <Scene label="A phone shows an agent waiting for permission to run a command; allowing it on the phone lets the work go on on the computer">
      <div className="flex items-center gap-6">
        <Window title="Studio Mac · chat" className="w-[300px]">
          <div className="flex min-h-[170px] flex-col gap-3 p-4">
            <Appear at={4} className="text-[13px] text-cg-ink">Running the tests before I commit.</Appear>
            <Appear at={20} className="flex items-center gap-2 rounded-[10px] border border-cg-line px-3 py-2 text-[13px]">
              {allowed ? <Check aria-hidden="true" className="text-cg-green" size={14} /> : <Spin size={14} />}
              <span className="font-mono text-cg-muted-strong">pnpm test</span>
              <span className="ml-auto text-cg-muted-strong">{allowed ? "allowed" : "waiting"}</span>
            </Appear>
          </div>
        </Window>
        <Pop at={34}>
          <div className="w-[190px] rounded-[26px] border-2 border-cg-line-strong bg-cg-panel p-3 shadow-cg-float">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-cg-muted-strong">
              <Smartphone aria-hidden="true" size={13} /> Ataraxia
              <span className="ml-auto flex items-center gap-1 font-normal"><span className="size-1.5 rounded-full bg-cg-green" /> Direct</span>
            </div>
            <p className="mt-3 text-[13px] font-medium text-cg-ink">Allow Bash?</p>
            <p className="mt-1 rounded-[8px] bg-cg-tint px-2 py-1.5 font-mono text-[11.5px] text-cg-ink">pnpm test</p>
            <div className="mt-3 flex gap-2">
              <span className="flex-1 rounded-[8px] bg-cg-primary py-2 text-center text-[12.5px] font-semibold text-cg-on-primary" style={{ opacity: allowed ? 0.55 : 1 }}>Allow</span>
              <span className="flex-1 rounded-[8px] border border-cg-line-strong py-2 text-center text-[12.5px] text-cg-red">Deny</span>
            </div>
          </div>
        </Pop>
      </div>
    </Scene>
  );
}

import { Bell, Brain, ChevronRight, FileText, Square, Timer } from "lucide-react";
import { Appear, Caret, Pop, Scene, Typed, Window, progress } from "./kit";
import { useCurrentFrame } from "remotion";

const FILES = [
  { path: "README.md", change: "Added", add: 5, del: 0, at: 14 },
  { path: "src/app.ts", change: "Modified", add: 12, del: 3, at: 26 },
  { path: "styles.css", change: "Added", add: 2, del: 0, at: 38 },
] as const;

/** The list of files the agent changed, opened to one file's hunk side by side. */
export function ChatChangesScene() {
  return (
    <Scene label="After the agent finishes, the chat lists the files it changed and opens one of them to a before and after comparison">
      <Window title="Chat" className="w-[480px]">
        <div className="grid gap-3 p-5 text-[14px]">
          <Appear at={4} lift={6}>
            <div className="flex items-center justify-between rounded-lg border border-cg-line px-3.5 py-2.5">
              <span className="font-semibold">3 files changed</span>
              <span className="font-mono"><span className="text-cg-add-fg">+19</span> <span className="text-cg-del-fg">-3</span></span>
            </div>
          </Appear>
          {FILES.map((file) => (
            <Appear key={file.path} at={file.at} lift={6}>
              <div className="flex items-center gap-2.5 rounded-lg bg-cg-tint px-3.5 py-2.5">
                <ChevronRight aria-hidden="true" className="text-cg-muted" size={14} />
                <FileText aria-hidden="true" className="text-cg-muted-strong" size={14} />
                <span className="flex-1 font-mono">{file.path}</span>
                <span className="text-cg-muted">{file.change}</span>
                <span className="font-mono"><span className="text-cg-add-fg">+{file.add}</span> <span className="text-cg-del-fg">-{file.del}</span></span>
              </div>
            </Appear>
          ))}
          <Appear at={70} lift={8}>
            <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-cg-line font-mono text-[12.5px]">
              <div className="bg-cg-del-bg px-3 py-2 text-cg-del-fg">- return result.scalar()</div>
              <div className="bg-cg-add-bg px-3 py-2 text-cg-add-fg">+ return row</div>
              <div className="px-3 py-2 text-cg-muted">  </div>
              <div className="bg-cg-add-bg px-3 py-2 text-cg-add-fg">+ raise NotFound(id)</div>
            </div>
          </Appear>
        </div>
      </Window>
    </Scene>
  );
}

/** `/handoff` typed in the composer, and the line that says it was saved. */
export function HandoffCommandScene() {
  return (
    <Scene label="Typing the slash handoff command makes the chat's own model write a handoff of the conversation, and a line in the history says it was saved">
      <Window title="Chat" className="w-[480px]">
        <div className="grid gap-4 p-5 text-[14px]">
          <Appear at={4} lift={6}>
            <div className="rounded-lg bg-cg-tint px-4 py-3 text-cg-muted-strong">Fixed the login redirect and added the tests.</div>
          </Appear>
          <div className="flex items-center gap-2 rounded-lg border border-cg-line-strong px-3.5 py-3 font-mono">
            <Typed start={16} text="/handoff" perSecond={14} />
            <Caret show />
          </div>
          <Appear at={80} lift={6}>
            <div className="flex items-center gap-2 text-cg-muted-strong">
              <span className="h-px flex-1 bg-cg-line" />
              Handoff saved.
              <span className="h-px flex-1 bg-cg-line" />
            </div>
          </Appear>
          <Appear at={104} lift={6}>
            <div className="rounded-lg bg-cg-tint px-4 py-3 text-[13px] text-cg-muted-strong">
              Goal · where it stopped · what is left · what to do first
            </div>
          </Appear>
        </div>
      </Window>
    </Scene>
  );
}

/** Reasoning that goes on and on until the app steps in. */
export function ThinkingLimitScene() {
  const frame = useCurrentFrame();
  const clock = Math.min(5, Math.floor(progress(frame, 10, 110) * 5 * 10) / 10);
  const stopped = frame >= 125;
  return (
    <Scene label="A model that has been thinking for five minutes is stopped by Ataraxia, which tells it to continue">
      <Window title="Chat" className="w-[480px]">
        <div className="grid gap-4 p-5 text-[14px]">
          <div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3">
            <Brain aria-hidden="true" className={stopped ? "text-cg-muted" : "text-cg-accent"} size={18} />
            <span className="flex-1 text-cg-muted-strong">{stopped ? "Stopped" : "Thinking…"}</span>
            <Timer aria-hidden="true" className="text-cg-muted" size={15} />
            <span className="font-mono tabular-nums">{clock.toFixed(1)} / 5 min</span>
          </div>
          <Appear at={125} lift={6}>
            <div className="flex items-center gap-3 rounded-lg border border-cg-line px-4 py-3">
              <Square aria-hidden="true" className="text-cg-amber" size={14} />
              <span className="flex-1">Ataraxia stopped the turn</span>
            </div>
          </Appear>
          <Appear at={150} lift={6}>
            <div className="rounded-lg bg-cg-tint px-4 py-3 text-cg-muted-strong">“Continue the task from where you were. Look at the current state, then act.”</div>
          </Appear>
        </div>
      </Window>
    </Scene>
  );
}

/** A notification on the phone when an agent needs you. */
export function RemotePushScene() {
  return (
    <Scene label="Your phone shows a notification when an agent asks for permission or the queue pauses, even when the app is closed">
      <div className="grid w-[340px] gap-3">
        <Appear at={10} lift={20}>
          <div className="flex items-start gap-3 rounded-2xl border border-cg-line-strong bg-cg-panel p-4 shadow-cg-float">
            <Pop at={14}><span className="grid h-9 w-9 place-items-center rounded-xl bg-cg-accent text-cg-on-primary"><Bell aria-hidden="true" size={18} /></span></Pop>
            <div className="grid text-[14px]">
              <span className="font-semibold">Permission · Fix login</span>
              <span className="text-cg-muted-strong">Run: pnpm test</span>
            </div>
          </div>
        </Appear>
        <Appear at={60} lift={20}>
          <div className="flex items-start gap-3 rounded-2xl border border-cg-line bg-cg-panel p-4">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-cg-tint text-cg-muted-strong"><Bell aria-hidden="true" size={18} /></span>
            <div className="grid text-[14px]">
              <span className="font-semibold">Queue paused · Dark theme</span>
              <span className="text-cg-muted-strong">Needs a decision</span>
            </div>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

import { ChevronDown, Plus, ShieldCheck, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useAppearance } from "../app/appearance/store";
import { terminalKill, terminalTabs, type PtySessionId } from "../lib/terminal";
import { SANDBOX_NOTE, TerminalView, XTERM_THEMES } from "./TerminalView";
import { currentFocus, restoreFocus } from "./focus";

type TerminalPanelProps = {
  worktreeId: string;
  /** The workspace whose sandbox the shell runs in. */
  workspaceId: string;
  workspaceName: string;
  cwd: string;
  /** Which repository this terminal is in, when the workspace has more than one. */
  label?: string;
  onClose: () => void;
};

const MIN_HEIGHT = 150;
const DEFAULT_HEIGHT = 245;

type Tab = { number: number; session?: PtySessionId | null };
const selectedTabs = new Map<string, number>();
const control = "grid size-7 shrink-0 place-items-center rounded-cg-sm hover:bg-cg-tint focus-visible:outline";

export function TerminalPanel({
  worktreeId,
  workspaceId,
  workspaceName,
  cwd,
  label,
  onClose,
}: TerminalPanelProps) {
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const appearance = useAppearance();
  // Remember what had focus when the panel opened and give it back when the panel closes.
  // The panel is unmounted on hide (the PTY lives on), so mount and unmount are open and close.
  useEffect(() => {
    const previous = currentFocus();
    return () => restoreFocus(previous);
  }, []);

  const key = `${workspaceId}:${worktreeId}`;
  const [loaded, setTabs] = useState<Tab[] | null>(null);
  const tabs = loaded ?? [];
  const [selected, setActive] = useState(selectedTabs.get(key) ?? 1);
  const active = tabs.find((tab) => tab.number >= selected)?.number ?? tabs.at(-1)?.number;
  const hide = useEffectEvent(onClose);
  const [error, setError] = useState("");
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let disposed = false;
    void terminalTabs(workspaceId, worktreeId).then((numbers) => {
      if (disposed) return;
      const initial = numbers.length ? numbers : [1];
      setTabs(initial.map((number) => ({ number })));
    }).catch((reason) => {
      if (!disposed) setError(String(reason));
    });
    return () => { disposed = true; };
  }, [workspaceId, worktreeId]);

  useEffect(() => {
    if (loaded === null) return;
    if (active === undefined) {
      selectedTabs.delete(key);
      hide();
      return;
    }
    selectedTabs.set(key, active);
    if (selected !== active) setActive(active);
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, key, loaded, selected]);

  function addTab() {
    const number = (tabs.at(-1)?.number ?? 0) + 1;
    setTabs([...tabs, { number }]);
    setActive(number);
  }

  function removeTab(number: number, session?: PtySessionId) {
    setTabs((prev) => {
      if (!prev || !prev.some((item) => item.number === number && (!session || item.session === session))) {
        return prev;
      }
      return prev.filter((item) => item.number !== number);
    });
  }

  function closeTab(tab: Tab) {
    const { number, session } = tab;
    if (session === undefined) return;
    if (session === null) return removeTab(number);
    setError("");
    void terminalKill(session)
      .then(() => removeTab(number, session))
      .catch((reason) => setError(String(reason)));
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
    if (event.key === "Delete") {
      event.preventDefault();
      closeTab(tabs[index]);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const target = tabs[(next[event.key] + tabs.length) % tabs.length];
      document.getElementById(`terminal-tab-${target.number}`)?.focus();
      setActive(target.number);
    }
  }

  function maxHeight(): number {
    return Math.round(window.innerHeight * 0.68);
  }

  // The same resize from the keyboard: arrows nudge the height, Home and End jump to the limits.
  function onGripKey(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowUp: 24, ArrowDown: -24 };
    const max = maxHeight();
    if (event.key in steps) {
      event.preventDefault();
      setHeight((now) => Math.min(max, Math.max(MIN_HEIGHT, now + steps[event.key]!)));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHeight(MIN_HEIGHT);
    } else if (event.key === "End") {
      event.preventDefault();
      setHeight(max);
    }
  }

  // Drag the top edge to resize; pointer capture keeps the drag alive outside the grip.
  function onGripDown(event: PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = height;
    const max = Math.round(window.innerHeight * 0.68);
    function onMove(move: globalThis.PointerEvent) {
      const next = startHeight + (startY - move.clientY);
      setHeight(Math.min(max, Math.max(MIN_HEIGHT, next)));
    }
    function onUp(up: globalThis.PointerEvent) {
      grip.releasePointerCapture(up.pointerId);
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
    }
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
  }

  const palette = appearance.custom?.terminal ?? XTERM_THEMES[appearance.kind];
  const background = palette.background;
  return (
    <section
      aria-label="Terminal"
      className="relative flex flex-none flex-col overflow-hidden border-t border-cg-control"
      style={{ height, background }}
    >
      <div
        aria-label="Resize terminal. Arrow keys change the height."
        aria-orientation="horizontal"
        aria-valuemax={maxHeight()}
        aria-valuemin={MIN_HEIGHT}
        aria-valuenow={height}
        className="group relative h-2 flex-none cursor-ns-resize"
        role="separator"
        tabIndex={0}
        onKeyDown={onGripKey}
        onPointerDown={onGripDown}
      >
        <span className="absolute top-0.5 left-1/2 h-0.5 w-11 -translate-x-1/2 rounded-cg-sm bg-cg-control group-hover:bg-cg-muted-strong" />
      </div>
      <header className="flex h-9 flex-none items-center gap-1 px-3" style={{ color: palette.foreground }}>
        <span
          className="mr-2 flex min-w-0 max-w-[38%] items-center gap-1.5 font-mono text-small"
          title={`${cwd}\n${SANDBOX_NOTE}`}
        >
          <ShieldCheck aria-hidden="true" className="flex-none" size={13} />
          <span className="truncate">Workspace sandbox · {workspaceName}{label ? ` · ${label}` : ""}</span>
        </span>
        <div aria-label="Terminals" className="flex min-w-0 flex-1 gap-1 overflow-x-auto" role="tablist">
          {tabs.map((tab, index) => (
            <div
              key={tab.number}
              className={`flex shrink-0 items-center rounded-cg-sm ${active === tab.number ? "bg-cg-tint" : ""}`}
              role="presentation"
            >
              <button
                ref={active === tab.number ? activeRef : undefined}
                aria-controls={`terminal-panel-${tab.number}`}
                aria-selected={active === tab.number}
                className="h-7 whitespace-nowrap pl-2 font-mono text-small opacity-70 hover:opacity-100 aria-selected:font-semibold aria-selected:opacity-100"
                id={`terminal-tab-${tab.number}`}
                role="tab"
                tabIndex={active === tab.number ? 0 : -1}
                type="button"
                onClick={() => setActive(tab.number)}
                onKeyDown={(event) => navigateTabs(event, index)}
              >
                Terminal {tab.number}
              </button>
              <button
                aria-label={`Kill terminal ${tab.number}`}
                className={control}
                disabled={tab.session === undefined}
                title="Kill terminal and close tab"
                type="button"
                onClick={() => closeTab(tab)}
              >
                <X aria-hidden="true" size={13} />
              </button>
            </div>
          ))}
        </div>
        <button aria-label="New terminal" className={control} disabled={!tabs.length} title="New terminal" type="button" onClick={addTab}>
          <Plus aria-hidden="true" size={15} />
        </button>
        <button aria-label="Hide terminal" className={control} title="Hide terminal (Ctrl + `)" type="button" onClick={onClose}>
          <ChevronDown aria-hidden="true" size={16} />
        </button>
      </header>
      {error && <p className="px-4 text-small" role="alert">{error}</p>}
      {tabs.map(({ number }) => (
        <TerminalView
          key={number}
          active={number === active}
          cwd={cwd}
          tab={number}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          worktreeId={worktreeId}
          onExit={() => removeTab(number)}
          onReady={(session) => setTabs((prev) => prev?.map((tab) => tab.number === number ? { number, session } : tab) ?? null)}
        />
      ))}
    </section>
  );
}

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { registerTerminalSelection } from "../app/contextMenu";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { familyFor } from "../app/appearance/fonts";
import { useAppearance } from "../app/appearance/store";
import { isTerminalToggle } from "../app/shortcuts";
import {
  decodeTerminalBytes,
  encodeTerminalBytes,
  listenTerminalExit,
  listenTerminalOutput,
  terminalEnsure,
  terminalResize,
  terminalWrite,
  type PtySessionId,
  type TerminalOutputEvent,
} from "../lib/terminal";

type TerminalViewProps = {
  workspaceId: string;
  workspaceName: string;
  worktreeId: string;
  cwd: string;
  tab: number;
  active: boolean;
  onReady: (id: PtySessionId | null) => void;
  onExit: () => void;
};

/** What the terminal is, said in its header and when its shell starts. */
export const SANDBOX_NOTE =
  "All tabs and agent commands in this workspace can use and update its CLI logins.";

export const XTERM_THEMES = {
  light: {
    background: "#fafaf9",
    foreground: "#50564f",
    cursor: "#665698",
    selectionBackground: "rgba(143, 126, 190, 0.23)",
  },
  dark: {
    background: "#111211",
    foreground: "#d9dbd6",
    cursor: "#a99cd8",
    selectionBackground: "rgba(169, 156, 216, 0.28)",
  },
} as const;

export function TerminalView({
  workspaceId, workspaceName, worktreeId, cwd, tab, active, onReady, onExit,
}: TerminalViewProps) {
  const ready = useEffectEvent(onReady);
  const exited = useEffectEvent(onExit);
  const appearance = useAppearance();
  // An imported theme brings its own palette; the built-in ones keep theirs.
  const palette = appearance.custom ? { ...appearance.custom.terminal } : { ...XTERM_THEMES[appearance.kind] };
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const fontRef = useRef(appearance.fonts.terminal);
  fontRef.current = appearance.fonts.terminal;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef<PtySessionId | null>(null);

  // xterm measures its cell size when it opens, so the web font has to be loaded first.
  const [fontReady, setFontReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    document.fonts
      .load(`${fontRef.current.size}px ${familyFor("terminal", fontRef.current)}`)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setFontReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !fontReady) {
      return;
    }

    const term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: familyFor("terminal", fontRef.current),
      fontSize: fontRef.current.size,
      theme: paletteRef.current,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    // The right-click menu reads what is selected from the terminal, which draws it itself.
    const forgetSelection = registerTerminalSelection(host, () => term.getSelection());
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    // The terminal shortcut goes to the app, not into the shell.
    term.attachCustomKeyEventHandler((event) => !isTerminalToggle(event));

    let disposed = false;
    let unlistenOutput: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;

    async function boot() {
      try {
        // Subscribe before requesting the replay. Its sequence marks the last chunk
        // already included, even if the shell printed while the IPC call was in flight.
        let sequence = 0;
        const pending: TerminalOutputEvent[] = [];
        const stopped = new Set<PtySessionId>();
        function write(event: TerminalOutputEvent) {
          if (event.sessionId === sessionRef.current && event.sequence > sequence) {
            sequence = event.sequence;
            term.write(decodeTerminalBytes(event.data));
          }
        }
        unlistenOutput = await listenTerminalOutput((event) => {
          if (sessionRef.current) write(event);
          else if (event.worktreeId === worktreeId) pending.push(event);
        });
        if (disposed) return unlistenOutput();
        unlistenExit = await listenTerminalExit((event) => {
          if (!sessionRef.current) stopped.add(event.sessionId);
          else if (event.sessionId === sessionRef.current) exited();
        });
        if (disposed) return unlistenExit();

        const ensured = await terminalEnsure(worktreeId, workspaceId, cwd, term.cols, term.rows, tab);
        if (disposed) return;
        if (stopped.has(ensured.sessionId)) return exited();
        sessionRef.current = ensured.sessionId;
        sequence = ensured.sequence;
        if (ensured.created) {
          term.write(`\x1b[2m[Workspace sandbox · ${workspaceName}] ${SANDBOX_NOTE}\x1b[0m\r\n`);
        }
        if (ensured.replay) term.write(decodeTerminalBytes(ensured.replay));
        pending.forEach(write);
        pending.length = 0;
        ready(ensured.sessionId);
        if (host?.clientWidth) {
          void terminalResize(ensured.sessionId, term.cols, term.rows);
        }

        // Async IPC may otherwise reorder keystrokes or interleave a paste.
        let input = Promise.resolve();
        term.onData((data) => {
          input = input.then(() => terminalWrite(ensured.sessionId, encodeTerminalBytes(data)))
            .catch(() => {
              if (!disposed) term.write("\r\n[terminal input failed]\r\n");
            });
        });
      } catch (error) {
        if (disposed) return;
        unlistenOutput?.();
        unlistenExit?.();
        ready(null);
        term.write(
          `\x1b[2m[terminal unavailable: ${error instanceof Error ? error.message : String(error)}]\x1b[0m\r\n`,
        );
      }
    }

    void boot();

    const observer = new ResizeObserver(() => {
      if (!host.clientWidth) return;
      fit.fit();
      const sessionId = sessionRef.current;
      if (!sessionId) {
        return;
      }
      void terminalResize(sessionId, Math.max(term.cols, 1), Math.max(term.rows, 1));
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      unlistenOutput?.();
      unlistenExit?.();
      forgetSelection();
      term.dispose();
      sessionRef.current = null;
      termRef.current = null;
      fitRef.current = null;
      // Keep PTY alive on hide; do not kill here.
    };
  }, [worktreeId, workspaceId, workspaceName, cwd, tab, fontReady]);

  const paletteKey = JSON.stringify(palette);
  useEffect(() => {
    const term = termRef.current;
    if (term) {
      term.options.theme = paletteRef.current;
    }
  }, [paletteKey]);

  // A new face or size changes the size of a cell, so the grid is fitted again.
  const terminalFont = appearance.fonts.terminal;
  useEffect(() => {
    const term = termRef.current;
    if (term) {
      term.options.fontFamily = familyFor("terminal", terminalFont);
      term.options.fontSize = terminalFont.size;
      fitRef.current?.fit();
    }
  }, [terminalFont]);

  useEffect(() => {
    if (active && fontReady) {
      fitRef.current?.fit();
      if (document.activeElement?.id !== `terminal-tab-${tab}` || !document.activeElement.matches(":focus-visible")) {
        termRef.current?.focus();
      }
    }
  }, [active, fontReady, tab]);

  return (
    <div
      ref={hostRef}
      aria-labelledby={`terminal-tab-${tab}`}
      className="min-h-0 flex-1 px-6 pb-2"
      hidden={!active}
      id={`terminal-panel-${tab}`}
      role="tabpanel"
    />
  );
}

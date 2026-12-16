import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { FolderDialog } from "./FolderDialog";
import { RemoteWindows } from "./windows";
import { X } from "lucide-react";
import { connectDesktop, type FolderRequest } from "./desktopBridge";
import { useConnection } from "./lib/connection";
import { AtaraxiaMark, Loader } from "./ui/primitives";

const RemoteApp = lazy(() => import("ataraxia-desktop"));

export function Desktop({ fallback }: { fallback: React.ReactNode }) {
  const { call, listen, status } = useConnection();
  const connected = status.kind === "connected";
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    // What was known stays while the connection is made again: forgetting it would put the whole
    // screen back to "Opening Ataraxia" for a link that dropped while the app was in the background.
    if (!connected) {
      return;
    }
    let live = true;
    const stop = listen((event, value) => {
      if (event === "desktop.available") {
        live = false;
        setEnabled(value === true);
      }
    });
    void call("desktop.available", undefined).then(
      (value) => live && setEnabled(value),
      () => live && setEnabled(false),
    );
    return () => {
      live = false;
      stop();
    };
  }, [connected, call, listen]);

  const [windows] = useState(() => new RemoteWindows());
  const { active, views } = useSyncExternalStore(windows.subscribe, windows.snapshot);
  const [folder, setFolder] = useState<FolderRequest | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled || !connected) return;
    const stop = connectDesktop(call, listen, windows, setFolder);
    setReady(true);
    return () => {
      stop();
      setReady(false);
    };
  }, [enabled, connected, call, listen, windows]);

  const loading = (
    <main className="cg-ambient-glow flex h-full flex-col items-center justify-center gap-5 bg-canvas px-6 safe-top safe-bottom">
      <div className="grid size-16 place-items-center rounded-[20px] border border-line bg-panel shadow-pop">
        <AtaraxiaMark size={36} />
      </div>
      <Loader label="Opening Ataraxia" />
    </main>
  );
  if (status.kind === "offline" || enabled === false) return fallback;
  if (!ready || !connected) return loading;
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel text-ink">
      {views.length > 1 && (
        <nav
          aria-label="Windows"
          className="safe-top flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-canvas px-2 py-1.5"
        >
          {views.map((view) => {
            const isCurrent = view.slot === active;
            return (
              <div
                key={view.slot}
                className={
                  isCurrent
                    ? "flex shrink-0 items-center rounded-xl border border-line bg-panel shadow-lift"
                    : "flex shrink-0 items-center rounded-xl border border-transparent text-muted-strong hover:bg-tint"
                }
              >
                <button
                  type="button"
                  aria-current={isCurrent ? "page" : undefined}
                  className="max-w-44 truncate py-2.5 pl-3.5 pr-1 text-[13.5px] font-medium"
                  onClick={() => windows.select(view.slot)}
                >
                  {view.title}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${view.title}`}
                  className="grid size-10 place-items-center rounded-xl text-muted hover:text-ink"
                  onClick={() => windows.close(view.slot)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </nav>
      )}
      <div className="min-h-0 flex-1">
        <Suspense fallback={loading}>
          <RemoteApp key={active} />
        </Suspense>
      </div>
      {folder && <FolderDialog request={folder} />}
    </div>
  );
}

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { FolderDialog } from "./FolderDialog";
import { RemoteWindows } from "./windows";
import { X } from "lucide-react";
import { connectDesktop, type FolderRequest } from "./desktopBridge";
import { useConnection } from "./lib/connection";
import { Loader } from "./ui/primitives";

const RemoteApp = lazy(() => import("ataraxia-desktop"));

export function Desktop({ fallback }: { fallback: React.ReactNode }) {
  const { call, listen, status } = useConnection();
  const connected = status.kind === "connected";
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    if (!connected) { setEnabled(undefined); return; }
    let live = true;
    const stop = listen((event, value) => {
      if (event === "desktop.available") {
        live = false;
        setEnabled(value === true);
      }
    });
    void call("desktop.available", undefined).then(
      value => live && setEnabled(value),
      () => live && setEnabled(false),
    );
    return () => { live = false; stop(); };
  }, [connected, call, listen]);

  const [windows] = useState(() => new RemoteWindows());
  const { active, views } = useSyncExternalStore(windows.subscribe, windows.snapshot);
  const [folder, setFolder] = useState<FolderRequest | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled || !connected) return;
    const stop = connectDesktop(call, listen, windows, setFolder);
    setReady(true);
    return () => { stop(); setReady(false); };
  }, [enabled, connected, call, listen, windows]);

  const loading = <Loader label="Opening Ataraxia" />;
  if (status.kind === "offline" || enabled === false) return fallback;
  if (!ready || !connected) return loading;
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel text-ink">
      {views.length > 1 && (
        <nav aria-label="Windows" className="flex shrink-0 overflow-x-auto border-b border-line bg-tint">
          {views.map(view => (
            <div key={view.slot} className={view.slot === active ? "flex shrink-0 bg-panel" : "flex shrink-0"}>
              <button aria-current={view.slot === active ? "page" : undefined}
                className="max-w-44 truncate py-3 pl-4 text-sm" onClick={() => windows.select(view.slot)}>
                {view.title}
              </button>
              <button aria-label={`Close ${view.title}`} className="p-3" onClick={() => windows.close(view.slot)}><X size={16} /></button>
            </div>
          ))}
        </nav>
      )}
      <div className="min-h-0 flex-1">
        <Suspense fallback={loading}><RemoteApp key={active} /></Suspense>
      </div>
      {folder && <FolderDialog request={folder} />}
    </div>
  );
}

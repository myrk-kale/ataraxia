import { useEffect, useRef, useState } from "react";
import { ArrowUp, Folder, X } from "lucide-react";
import { invoke, type FolderRequest } from "./desktopBridge";

type Listing = { path: string; parent: string | null; separator: string; folders: string[] };

export function FolderDialog({ request }: { request: FolderRequest }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(request.path);
  const [input, setInput] = useState(path ?? "");
  const [listing, setListing] = useState<Listing>();
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    void invoke("remote_folders", { path }).then(result => {
      if (!live) return;
      const next = result as Listing;
      setListing(next);
      setInput(next.path);
    }).catch(reason => {
      if (live) setError(String(reason));
    }).finally(() => {
      if (live) setBusy(false);
    });
    return () => { live = false; };
  }, [path]);

  const folders = listing?.folders.filter(name => hidden || !name.startsWith(".")) ?? [];
  return (
    <dialog ref={dialog} aria-label={request.title} onCancel={() => request.finish(null)}
      className="m-auto w-[min(94vw,34rem)] rounded-xl border border-line bg-panel p-4 text-sm text-ink shadow-xl backdrop:bg-black/30">
      <header className="flex items-center justify-between">
        <strong>{request.title}</strong>
        <button aria-label="Cancel" className="p-3" onClick={() => request.finish(null)}><X size={17} /></button>
      </header>
      <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); setPath(input.trim() || null); }}>
        <button type="button" aria-label="Parent folder" className="p-3 disabled:opacity-40" disabled={!listing?.parent}
          onClick={() => setPath(listing!.parent)}><ArrowUp size={16} /></button>
        <input aria-label="Folder on computer" className="min-w-0 flex-1 rounded-md border border-line bg-tint p-2 text-base" value={input} onChange={event => setInput(event.target.value)} />
        <button className="p-3">Go</button>
      </form>
      {error && <p role="alert" className="p-2 text-red">{error}</p>}
      <div key={listing?.path} className="my-3 h-[40dvh] overflow-auto border-y border-line">
        {busy ? <p role="status" className="p-3">Loading folders…</p> : listing && (
          folders.length ? folders.map(name => (
            <button key={name} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left hover:bg-tint"
              onClick={() => setPath(listing.path + (listing.path.endsWith(listing.separator) ? "" : listing.separator) + name)}>
              <Folder size={16} className="shrink-0" /><span className="break-all">{name}</span>
            </button>
          )) : <p className="p-3 text-muted">No subfolders</p>
        )}
      </div>
      <footer className="flex items-center justify-between gap-3">
        <label className="flex items-center gap-2"><input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} />Show hidden</label>
        <button className="rounded-md bg-ink px-4 py-3 text-panel disabled:opacity-40" disabled={busy || !listing || !!error}
          onClick={() => request.finish(listing!.path)}>Select folder</button>
      </footer>
    </dialog>
  );
}

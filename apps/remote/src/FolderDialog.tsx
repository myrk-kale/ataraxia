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
    void invoke("remote_folders", { path })
      .then((result) => {
        if (!live) return;
        const next = result as Listing;
        setListing(next);
        setInput(next.path);
      })
      .catch((reason) => {
        if (live) setError(String(reason));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [path]);

  const folders = listing?.folders.filter((name) => hidden || !name.startsWith(".")) ?? [];
  return (
    <dialog
      ref={dialog}
      aria-label={request.title}
      onCancel={() => request.finish(null)}
      className="m-auto w-[min(94vw,34rem)] rounded-[24px] border border-line bg-panel p-5 text-[14px] text-ink shadow-pop backdrop:bg-black/45 backdrop:backdrop-blur-[4px]"
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <strong className="text-[17px] font-semibold tracking-[-0.015em] text-ink">{request.title}</strong>
        <button
          type="button"
          aria-label="Cancel"
          className="grid size-11 place-items-center rounded-xl text-muted-strong transition-colors hover:bg-tint hover:text-ink active:scale-95"
          onClick={() => request.finish(null)}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setPath(input.trim() || null);
        }}
      >
        <button
          type="button"
          aria-label="Parent folder"
          className="grid size-11 shrink-0 place-items-center rounded-xl border border-line bg-canvas text-ink transition-colors hover:bg-tint active:scale-95 disabled:opacity-40"
          disabled={!listing?.parent}
          onClick={() => setPath(listing!.parent)}
        >
          <ArrowUp size={16} aria-hidden="true" />
        </button>
        <input
          aria-label="Folder on computer"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-line-strong bg-canvas px-3.5 font-mono text-[13px] text-ink"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <button
          type="submit"
          className="min-h-11 shrink-0 rounded-xl border border-line-strong bg-panel px-4 font-semibold text-ink shadow-lift transition-colors hover:bg-tint active:scale-95"
        >
          Go
        </button>
      </form>
      {error ? (
        <p role="alert" className="mt-3 rounded-xl border border-red/25 bg-del px-3.5 py-2.5 text-[13px] text-del-fg">
          {error}
        </p>
      ) : null}
      <div
        key={listing?.path}
        className="my-4 h-[40dvh] overflow-auto rounded-2xl border border-line bg-canvas p-1.5"
      >
        {busy ? (
          <p role="status" className="p-4 text-[13.5px] text-muted">
            Loading folders…
          </p>
        ) : listing ? (
          folders.length ? (
            <div className="space-y-0.5">
              {folders.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left font-medium text-ink transition-colors hover:bg-panel active:bg-tint"
                  onClick={() => setPath(listing.path + (listing.path.endsWith(listing.separator) ? "" : listing.separator) + name)}
                >
                  <Folder size={16} aria-hidden="true" className="shrink-0 text-accent" />
                  <span className="break-all">{name}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="p-4 text-center text-[13.5px] text-muted">No subfolders</p>
          )
        ) : null}
      </div>
      <footer className="flex items-center justify-between gap-3 pt-1">
        <label className="flex min-h-11 items-center gap-2.5 text-[13.5px] font-medium text-muted-strong">
          <input
            type="checkbox"
            checked={hidden}
            onChange={(event) => setHidden(event.target.checked)}
            className="size-4 accent-[var(--cg-accent)]"
          />
          Show hidden
        </label>
        <button
          type="button"
          className="cg-btn-primary min-h-11 rounded-2xl bg-primary px-5 py-2.5 font-semibold text-on-primary transition-[opacity,transform] hover:bg-primary-hover active:scale-[0.98] disabled:opacity-40"
          disabled={busy || !listing || !!error}
          onClick={() => request.finish(listing!.path)}
        >
          Select folder
        </button>
      </footer>
    </dialog>
  );
}

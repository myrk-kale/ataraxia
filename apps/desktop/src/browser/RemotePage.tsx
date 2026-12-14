import { invoke } from "@tauri-apps/api/core";
import { useRef, useState, type PointerEvent } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";
import type { BrowserTab } from "../lib/browser";

type Point = { x: number; y: number };
const center = { x: 0.5, y: 0.5 };

export function RemotePage({ tab, picture, refresh, onError }: {
  tab: BrowserTab;
  picture: string | null;
  refresh: () => void;
  onError: (message: string) => void;
}) {
  const [field, setField] = useState<(Point & { password: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const start = useRef<Point | null>(null);

  async function send(action: "up" | "down" | "click" | "fill", { x, y } = center, text = "") {
    if (!picture || busy || tab.loading) return;
    setBusy(true);
    try {
      const result = await invoke<string>("remote_page_input", { id: tab.id, input: { url: tab.url, action, x, y, text } });
      if (result === "field" || result === "password") {
        setField({ x, y, password: result === "password" });
        return;
      }
      setField(null);
      refresh();
    } catch (error) {
      setField(null);
      onError(String(error));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  function interact(event: PointerEvent<HTMLImageElement>) {
    const initial = start.current;
    if (!initial || !event.isPrimary) return;
    start.current = null;
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const point = { x: (initial.x - box.left) / box.width, y: (initial.y - box.top) / box.height };
    const dy = event.clientY - initial.y;
    if (Math.abs(dy) > 25) void send(dy < 0 ? "down" : "up", point);
    else if (Math.abs(event.clientX - initial.x) < 12) void send("click", point);
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto">
        {picture && !tab.loading ? (
          <img alt={tab.title} className="h-auto max-h-full w-auto max-w-full flex-none cursor-pointer touch-pinch-zoom"
            draggable={false} src={picture}
            onPointerDown={event => {
              if (!event.isPrimary || event.button !== 0) { start.current = null; return; }
              event.currentTarget.setPointerCapture(event.pointerId);
              start.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerCancel={() => { start.current = null; }} onPointerUp={interact} />
        ) : <p role="status" className="p-4 text-small text-cg-muted">Waiting for the desktop page…</p>}
      </div>
      <div className="flex flex-wrap justify-center gap-2 border-t border-cg-line p-2">
        <Button variant="quiet" onClick={() => void send("up")}>Page up</Button>
        <Button variant="quiet" onClick={() => void send("down")}>Page down</Button>
        <Button variant="quiet" onClick={refresh}>Refresh preview</Button>
      </div>
      {field && (
        <Dialog isOpen label="Edit field" onClose={() => setField(null)}>
          <form className="flex flex-col gap-4" onSubmit={event => {
            event.preventDefault();
            void send("fill", field, String(new FormData(event.currentTarget).get("value") ?? ""));
          }}>
            <label className="flex flex-col gap-2 text-ui">
              Replace field on {new URL(tab.url).hostname}
              <input autoFocus autoComplete="off" name="value" type={field.password ? "password" : "text"}
                className="rounded-cg-md border border-cg-line bg-cg-tint p-3 text-base" />
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="quiet" onClick={() => setField(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy}>Apply</Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}

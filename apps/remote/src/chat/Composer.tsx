import { ArrowUp, ImagePlus, Square, X } from "lucide-react";
import { useRef, useState } from "react";
import { prepareImage } from "../lib/format";

type Photo = { name: string; mime: string; data: string };

export function Composer({
  busy,
  disabled,
  onSend,
  onStop,
}: {
  busy: boolean;
  disabled: boolean;
  onSend: (text: string, images: Photo[]) => Promise<void>;
  onStop: () => void;
}) {
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const empty = text.trim() === "" && photos.length === 0;

  async function submit() {
    if (empty || sending || disabled) {
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onSend(text, photos);
      setText("");
      setPhotos([]);
      if (field.current) {
        field.current.style.height = "";
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send that.");
    } finally {
      setSending(false);
    }
  }

  async function pick(list: FileList | null) {
    if (!list) {
      return;
    }
    try {
      const made = await Promise.all([...list].slice(0, 4).map(prepareImage));
      setPhotos((current) => [...current, ...made].slice(0, 4));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That picture could not be read.");
    }
    if (files.current) {
      files.current.value = "";
    }
  }

  return (
    <form
      className="border-t border-line bg-panel px-3 pb-3 pt-2 safe-bottom"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {photos.length > 0 ? (
        <ul className="mb-2 flex flex-wrap gap-2">
          {photos.map((photo, index) => (
            <li key={`${photo.name}-${index}`} className="flex items-center gap-1 rounded-md border border-line bg-tint py-1 pl-2.5 pr-1 text-[13px]">
              {photo.name}
              <button
                type="button"
                aria-label={`Remove ${photo.name}`}
                className="grid size-8 place-items-center rounded-sm text-muted"
                onClick={() => setPhotos((current) => current.filter((_, at) => at !== index))}
              >
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="mb-2 text-[14px] text-red">
          {error}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        <input ref={files} type="file" accept="image/*" multiple hidden onChange={(event) => void pick(event.target.files)} />
        <button
          type="button"
          aria-label="Attach a picture"
          disabled={disabled}
          onClick={() => files.current?.click()}
          className="grid size-11 shrink-0 place-items-center rounded-md border border-line-strong text-muted-strong active:bg-tint"
        >
          <ImagePlus aria-hidden className="size-5" />
        </button>
        <textarea
          ref={field}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={busy ? "Add to the queue…" : "Message the agent"}
          aria-label="Message"
          enterKeyHint="enter"
          onChange={(event) => {
            setText(event.target.value);
            event.target.style.height = "";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
          }}
          onKeyDown={(event) => {
            // A keyboard attached to the phone: Ctrl or Cmd with Enter sends, as on the computer.
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          className="max-h-40 min-h-11 flex-1 resize-none rounded-md border border-line-strong bg-canvas px-3 py-2.5 leading-snug placeholder:text-muted"
        />
        {busy && empty ? (
          <button
            type="button"
            aria-label="Stop the agent"
            onClick={onStop}
            className="grid size-11 shrink-0 place-items-center rounded-md border border-line-strong text-red active:bg-del"
          >
            <Square aria-hidden className="size-4 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            aria-label={busy ? "Add to the queue" : "Send"}
            disabled={empty || sending || disabled}
            className="grid size-11 shrink-0 place-items-center rounded-md bg-primary text-on-primary active:opacity-80"
          >
            <ArrowUp aria-hidden className="size-5" />
          </button>
        )}
      </div>
    </form>
  );
}

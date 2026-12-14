import type { RemoteProvider, RemoteStatus } from "@ataraxia/remote-core";
import { ArrowUp, ImagePlus, Square, X } from "lucide-react";
import { useRef, useState } from "react";
import { PROVIDER_LABELS, prepareImage } from "../lib/format";
import { ProviderMark } from "../ui/ProviderMark";
import { StatusDot } from "../ui/primitives";
import { QuietSelect } from "../ui/Select";

type Photo = { name: string; mime: string; data: string };

/**
 * Mobile thumb-zone composer dock: floating elevated rounded-3xl surface with borderless textarea
 * and a single-row control bar (attach, provider + status + model, send/stop).
 */
export function Composer({
  provider,
  status,
  model,
  models,
  busy,
  disabled,
  onSend,
  onStop,
  onPickModel,
}: {
  provider: RemoteProvider | null;
  status: RemoteStatus;
  model: string | null;
  models: { id: string; label: string }[];
  busy: boolean;
  disabled: boolean;
  onSend: (text: string, images: Photo[]) => Promise<void>;
  onStop: () => void;
  onPickModel?: (model: string | null) => void;
}) {
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const empty = text.trim() === "" && photos.length === 0;
  const agentName = provider ? PROVIDER_LABELS[provider] : "Agent";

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
      className="mx-auto w-full max-w-[800px] flex-none px-3 pb-3 pt-2 sm:px-8 sm:pb-6 safe-bottom"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="cg-field rounded-[24px] bg-tint/90 px-4 pb-2 pt-3.5">
        {photos.length > 0 ? (
          <ul className="mb-3 flex flex-wrap gap-2">
            {photos.map((photo, index) => (
              <li
                key={`${photo.name}-${index}`}
                className="flex items-center gap-1.5 rounded-full border border-line bg-panel py-1 pl-3 pr-1.5 text-[12px] font-medium text-ink shadow-lift"
              >
                <span className="max-w-[140px] truncate">{photo.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${photo.name}`}
                  className="grid size-6 place-items-center rounded-full text-muted hover:bg-tint hover:text-ink"
                  onClick={() => setPhotos((current) => current.filter((_, at) => at !== index))}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {error ? (
          <p role="alert" className="mb-2 text-[12.5px] font-medium text-del-fg">
            {error}
          </p>
        ) : null}

        <textarea
          ref={field}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={busy ? "Queue a message for when the agent finishes…" : `Ask ${agentName} to change something…`}
          aria-label="Message"
          enterKeyHint="enter"
          onChange={(event) => {
            setText(event.target.value);
            event.target.style.height = "";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 176)}px`;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          className="block max-h-44 min-h-[44px] w-full resize-none border-0 bg-transparent text-[15px] leading-relaxed text-ink outline-none placeholder:text-muted disabled:opacity-50"
        />

        <div className="mt-1 flex items-center gap-1.5 text-[12.5px] text-muted">
          <input ref={files} type="file" accept="image/*" multiple hidden onChange={(event) => void pick(event.target.files)} />
          <button
            type="button"
            aria-label="Attach a picture"
            disabled={disabled}
            onClick={() => files.current?.click()}
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-strong transition-[background-color,color,transform] hover:bg-panel hover:text-ink active:scale-95 active:bg-line disabled:opacity-40"
          >
            <ImagePlus aria-hidden="true" className="size-[19px]" />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            {provider ? <ProviderMark provider={provider} size={17} /> : null}
            <StatusDot status={status} />
            {models.length > 0 && onPickModel ? (
              <QuietSelect
                aria-label="Model"
                disabled={busy || disabled}
                value={model ?? ""}
                onChange={(value) => onPickModel(value || null)}
                options={[{ value: "", label: "Default" }, ...models.map((item) => ({ value: item.id, label: item.label }))]}
                className="min-h-11 min-w-0 max-w-full px-1.5 text-[13px] font-medium text-cg-muted-strong"
              />
            ) : (
              <span className="truncate text-[13px] font-semibold text-ink">{agentName}</span>
            )}
          </div>

          {busy && empty ? (
            <button
              type="button"
              aria-label="Stop the agent"
              onClick={onStop}
              className="grid size-11 shrink-0 place-items-center rounded-full border border-red/30 bg-del text-red shadow-lift transition-[background-color,transform] hover:opacity-90 active:scale-95"
            >
              <Square aria-hidden="true" className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label={busy ? "Add to the queue" : "Send"}
              disabled={empty || sending || disabled}
              className="cg-btn-primary grid size-11 shrink-0 place-items-center rounded-full bg-primary text-on-primary transition-[background-color,opacity,transform] hover:bg-primary-hover active:scale-95 disabled:bg-line disabled:text-muted disabled:opacity-100 disabled:shadow-none disabled:active:scale-100"
            >
              <ArrowUp aria-hidden="true" className="size-5" strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

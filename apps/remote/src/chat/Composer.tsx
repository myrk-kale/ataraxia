import type { RemoteProvider, RemoteStatus } from "@ataraxia/remote-core";
import { ArrowUp, ChevronDown, ImagePlus, Square, X } from "lucide-react";
import { useRef, useState } from "react";
import { PROVIDER_LABELS, prepareImage } from "../lib/format";
import { ProviderMark } from "../ui/ProviderMark";
import { StatusDot } from "../ui/primitives";

type Photo = { name: string; mime: string; data: string };

/**
 * Mirrors Ataraxia desktop's `.cg-field` composer (`apps/desktop/src/chat/ChatPanel.tsx`):
 * one warm tinted rounded-lg surface with a borderless textarea on top and provider/status/model
 * controls + attach/send actions along the bottom bar.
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
      className="mx-auto w-full max-w-[840px] flex-none px-4 pb-4 pt-2 sm:px-8 sm:pb-6 safe-bottom"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="cg-field rounded-lg bg-tint px-4 py-3">
        {photos.length > 0 ? (
          <ul className="mb-2.5 flex flex-wrap gap-1.5">
            {photos.map((photo, index) => (
              <li
                key={`${photo.name}-${index}`}
                className="flex items-center gap-1 rounded-sm border border-line bg-panel py-0.5 pl-2.5 pr-1 text-[12px] text-ink"
              >
                <span className="max-w-[140px] truncate">{photo.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${photo.name}`}
                  className="grid size-7 place-items-center rounded-sm text-muted hover:bg-tint hover:text-ink"
                  onClick={() => setPhotos((current) => current.filter((_, at) => at !== index))}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {error ? (
          <p role="alert" className="mb-2 text-[12.5px] text-del-fg">
            {error}
          </p>
        ) : null}

        <textarea
          ref={field}
          value={text}
          rows={2}
          disabled={disabled}
          placeholder={busy ? "Queue a message for when the agent finishes…" : `Ask ${agentName} to change something…`}
          aria-label="Message"
          enterKeyHint="enter"
          onChange={(event) => {
            setText(event.target.value);
            event.target.style.height = "";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          className="block max-h-40 min-h-[44px] w-full resize-none border-0 bg-transparent text-[15px] leading-snug text-ink outline-none placeholder:text-muted disabled:opacity-50"
        />

        <div className="mt-2 flex min-h-9 flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
          <div className="flex min-w-0 items-center gap-2.5">
            {provider ? (
              <div className="flex min-w-0 items-center gap-2">
                <ProviderMark provider={provider} size={18} />
                <span className="truncate font-semibold text-ink">{agentName}</span>
              </div>
            ) : null}
            <StatusDot status={status} />
            {models.length > 0 && onPickModel ? (
              <label className="relative inline-flex min-w-0 max-w-[160px] items-center">
                <span className="sr-only">Model</span>
                <select
                  aria-label="Model"
                  disabled={busy || disabled}
                  value={model ?? ""}
                  onChange={(event) => onPickModel(event.target.value || null)}
                  className="max-w-full appearance-none truncate rounded-sm bg-transparent py-1 pl-1.5 pr-5 text-[12.5px] text-muted-strong hover:bg-line hover:text-ink disabled:opacity-50"
                >
                  <option value="">Default</option>
                  {models.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1 size-3 text-muted" />
              </label>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <input ref={files} type="file" accept="image/*" multiple hidden onChange={(event) => void pick(event.target.files)} />
            <button
              type="button"
              aria-label="Attach a picture"
              disabled={disabled}
              onClick={() => files.current?.click()}
              className="grid size-10 place-items-center rounded-md text-muted-strong transition-colors hover:bg-line hover:text-ink active:bg-line disabled:opacity-40"
            >
              <ImagePlus aria-hidden="true" className="size-4" />
            </button>
            {busy && empty ? (
              <button
                type="button"
                aria-label="Stop the agent"
                onClick={onStop}
                className="grid size-10 place-items-center rounded-md border border-line-strong bg-panel text-red transition-colors hover:bg-del active:opacity-80"
              >
                <Square aria-hidden="true" className="size-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label={busy ? "Add to the queue" : "Send"}
                disabled={empty || sending || disabled}
                className="grid size-10 place-items-center rounded-md bg-primary text-on-primary transition-colors hover:bg-primary-hover active:translate-y-px disabled:opacity-35 disabled:active:translate-y-0"
              >
                <ArrowUp aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </form>
  );
}

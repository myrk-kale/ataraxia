import type { RemoteProvider } from "@ataraxia/remote-core";
import { ArrowUp, Brain, ImagePlus, Square, X } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { forgetDraft, loadDraft, saveDraft } from "../../../desktop/src/chat/draftStore";
import { PROVIDER_LABELS, prepareImage } from "../lib/format";
import { ProviderMark } from "../ui/ProviderMark";
import { QuietSelect } from "../ui/Select";
import { agentValue, parseAgentValue, type AgentChoice } from "./agents";
import { PickerList } from "./PickerList";
import { useRemotePicker } from "./useRemotePicker";

type Photo = { name: string; mime: string; data: string };

const EFFORT_LABELS: Record<string, { full: string; short: string }> = {
  off: { full: "No thinking", short: "Off" },
  on: { full: "Thinking", short: "On" },
  minimal: { full: "Minimal", short: "Min" },
  low: { full: "Low", short: "Low" },
  medium: { full: "Medium", short: "Med" },
  high: { full: "High", short: "High" },
  xhigh: { full: "Extra high", short: "XHigh" },
  "extra-high": { full: "Extra high", short: "XHigh" },
  max: { full: "Max", short: "Max" },
};

function effortCopy(effort: string): { full: string; short: string } {
  const known = EFFORT_LABELS[effort];
  if (known) return known;
  const label = effort.charAt(0).toUpperCase() + effort.slice(1);
  return { full: label, short: label.length > 5 ? label.slice(0, 5) : label };
}

/**
 * Mobile thumb-zone composer dock: floating elevated rounded-3xl surface with borderless textarea,
 * persistent per-chat drafts, `/` & `@` pickers, and a single-row control bar (attach, provider +
 * status + model + compact thinking-effort pill, send/stop).
 */
export function Composer({
  sessionId,
  provider,
  profile = null,
  agents = [],
  model,
  models,
  effort = null,
  efforts = [],
  busy,
  disabled,
  onSend,
  onStop,
  onPickModel,
  onPickEffort,
  onPickAgent,
  agentLocked = false,
  bar,
  hasContext = false,
}: {
  sessionId: string;
  provider: RemoteProvider | null;
  profile?: string | null;
  /** The harnesses and profiles the chat can move to. */
  agents?: AgentChoice[];
  model: string | null;
  models: { id: string; label: string; efforts?: string[] }[];
  effort?: string | null;
  efforts?: string[];
  busy: boolean;
  disabled: boolean;
  onSend: (text: string, images: Photo[]) => Promise<void>;
  onStop: () => void;
  onPickModel?: (model: string | null) => void;
  onPickEffort?: (effort: string | null) => void;
  onPickAgent?: (provider: RemoteProvider, profile: string | null) => void;
  /** The chat is on a Multitask run: its agent stays as it is. */
  agentLocked?: boolean;
  /** Drawn inside the field, over the text: what goes with the next message. It may take the draft along. */
  bar?: (draft: string, clear: () => void) => ReactNode;
  /** Something besides the text goes with the next message, so it can be sent with no text. */
  hasContext?: boolean;
}) {
  const [draftState, setDraftState] = useState(() => ({ id: sessionId, text: loadDraft(sessionId) }));
  const text = draftState.id === sessionId ? draftState.text : loadDraft(sessionId);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);

  const setText = useCallback(
    (next: string) => {
      setDraftState({ id: sessionId, text: next });
      saveDraft(sessionId, next);
    },
    [sessionId],
  );

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "";
    if (text) {
      el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
    }
  }, [sessionId, text]);

  const picker = useRemotePicker({
    sessionId,
    draft: text,
    onDraft: setText,
    field,
    enabled: !disabled,
  });

  const empty = text.trim() === "" && photos.length === 0 && !hasContext;
  const agentName = provider ? PROVIDER_LABELS[provider] : "Agent";

  const modelOptions = useMemo(() => {
    const list = [
      { value: "", label: "Default model", display: "Default" },
      ...models.map((item) => ({ value: item.id, label: item.label })),
    ];
    if (model && !list.some((option) => option.value === model)) {
      list.push({ value: model, label: model });
    }
    return list;
  }, [models, model]);

  const effortOptions = useMemo(() => {
    const list = [
      { value: "", label: "Default thinking", display: "Auto" },
      ...efforts.map((item) => {
        const copy = effortCopy(item);
        return { value: item, label: copy.full, display: copy.short };
      }),
    ];
    if (effort && !list.some((option) => option.value === effort)) {
      const copy = effortCopy(effort);
      list.push({ value: effort, label: copy.full, display: copy.short });
    }
    return list;
  }, [efforts, effort]);

  const showEffort = Boolean(onPickEffort && (efforts.length > 0 || effort));

  async function submit() {
    if (empty || sending || disabled) {
      return;
    }
    setSending(true);
    setError(null);
    try {
      const prepared = text.trim() ? await picker.expandBeforeSend(text) : text;
      await onSend(prepared, photos);
      setText("");
      forgetDraft(sessionId);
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
      <div className="cg-field relative rounded-[24px] bg-tint/90 px-4 pb-2 pt-3.5">
        {picker.open ? (
          <PickerList
            id={picker.listId}
            label={picker.label}
            items={picker.items}
            active={picker.active}
            onPick={picker.pick}
            onHover={picker.hover}
          />
        ) : null}

        {bar?.(text, () => {
          setText("");
          forgetDraft(sessionId);
        })}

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
          placeholder={busy ? "Queue a message for when the agent finishes…" : `Ask ${agentName}… (/ commands, @ files)`}
          aria-label="Message"
          aria-autocomplete="list"
          aria-controls={picker.open ? picker.listId : undefined}
          aria-expanded={picker.open}
          aria-activedescendant={picker.activeId}
          enterKeyHint="enter"
          onChange={(event) => {
            picker.onChange(event.target);
            event.target.style.height = "";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 176)}px`;
          }}
          onSelect={(event) => picker.onSelect(event.currentTarget)}
          onKeyDown={(event) => {
            if (picker.onKeyDown(event)) {
              return;
            }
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

          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {provider && !(onPickAgent && agents.length > 1) ? <ProviderMark provider={provider} size={17} /> : null}
            {provider && onPickAgent && agents.length > 1 ? (
              <QuietSelect
                aria-label="Agent and profile"
                icon={<ProviderMark provider={provider} size={17} />}
                disabled={busy || disabled || agentLocked}
                title={
                  agentLocked
                    ? "The agent can't change during Multitask"
                    : busy
                      ? "Wait for the current turn to finish"
                      : "Move this chat to another agent or profile"
                }
                value={agentValue(provider, profile)}
                onChange={(value) => {
                  const next = parseAgentValue(value);
                  onPickAgent(next.provider, next.profile);
                }}
                options={agents.map((item) => ({ value: item.value, label: item.label, display: item.display }))}
                className="min-h-11 max-w-[96px] shrink-0 px-1 text-[13px] font-semibold text-ink"
              />
            ) : null}
            {models.length > 0 && onPickModel ? (
              <QuietSelect
                aria-label="Model"
                disabled={busy || disabled}
                searchable={models.length > 6}
                value={model ?? ""}
                onChange={(value) => onPickModel(value || null)}
                options={modelOptions}
                className="min-h-11 min-w-[56px] flex-1 px-1 text-[13px] font-medium text-cg-muted-strong"
              />
            ) : (
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{agentName}</span>
            )}
            {showEffort ? (
              <QuietSelect
                aria-label="Thinking level"
                disabled={busy || disabled}
                icon={<Brain aria-hidden="true" className="size-3.5" />}
                variant="chip"
                highlighted={Boolean(effort)}
                value={effort ?? ""}
                onChange={(value) => onPickEffort?.(value || null)}
                options={effortOptions}
                className="min-h-9 shrink-0 rounded-full px-2 py-1 text-[12px] font-semibold"
              />
            ) : null}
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

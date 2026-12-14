import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Composer } from "../chat/Composer";
import { PermissionCard } from "../chat/PermissionCard";
import { Transcript } from "../chat/Transcript";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS, isBusy } from "../lib/format";
import { back } from "../lib/route";
import { useChat } from "../lib/useChat";
import { ConnectionPill } from "../ui/ConnectionBar";
import { Button, Notice, Screen, StatusDot } from "../ui/primitives";

export function Chat({ id }: { id: string }) {
  const { status } = useConnection();
  const { state, send, cancel, answer, configure, reload, dismiss, connected } = useChat(id);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [settings, setSettings] = useState(false);

  // Stay at the bottom while the answer streams in, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stuck.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [state.items, state.pending, state.status]);

  useEffect(() => {
    stuck.current = true;
  }, [id]);

  const busy = isBusy(state.status);
  const chat = state.chat;

  return (
    <Screen>
      <header className="safe-top border-b border-line">
        <div className="flex min-h-14 items-center gap-1 px-2">
          <button type="button" aria-label="Back" onClick={back} className="grid size-11 shrink-0 place-items-center rounded-md active:bg-tint">
            <ArrowLeft aria-hidden className="size-5" />
          </button>
          <button
            type="button"
            className="min-w-0 flex-1 rounded-md px-1 text-left"
            onClick={() => state.options && setSettings((open) => !open)}
            aria-expanded={settings}
            aria-label="Chat settings"
          >
            <h1 className="truncate text-[16px] font-semibold">{state.title || "Chat"}</h1>
            <p className="flex items-center gap-1.5 text-[12.5px] text-muted">
              <StatusDot status={state.status} label />
              {chat ? <span className="truncate">· {PROVIDER_LABELS[chat.provider]}{chat.model ? ` · ${chat.model}` : ""}</span> : null}
            </p>
          </button>
          {status.kind !== "connected" ? <ConnectionPill /> : null}
        </div>
        {settings && state.options ? (
          <ModelPicker
            options={state.options}
            model={chat?.model ?? null}
            onPick={async (model) => {
              setSettings(false);
              await configure(model, null).catch(() => undefined);
            }}
          />
        ) : null}
      </header>

      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const element = event.currentTarget;
          stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        {!state.loaded ? (
          <div className="p-4">
            {state.error ? (
              <Notice tone="error" title="Could not open this chat" action={<Button onClick={() => void reload()}>Try again</Button>}>
                {state.error}
              </Notice>
            ) : (
              <p role="status" className="text-muted">
                {connected ? "Opening the chat…" : "Waiting for your computer…"}
              </p>
            )}
          </div>
        ) : (
          <>
            <Transcript
              sessionId={id}
              items={state.items}
              hiddenEarlier={state.hiddenEarlier}
              working={state.status === "working" || state.status === "starting"}
            />
            {state.items.length === 0 ? <p className="px-4 pb-4 text-center text-muted">Say what you want done.</p> : null}
            {state.queue.length > 0 ? (
              <ul aria-label="Waiting to be sent" className="space-y-1 px-4 pb-4">
                {state.queue.map((message) => (
                  <li key={message.id} className="truncate rounded-md border border-dashed border-line-strong px-3 py-2 text-[14px] text-muted-strong">
                    Queued: {message.text}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>

      {state.error && state.loaded ? (
        <div className="px-3 pb-2">
          <Notice tone="error" title="Something went wrong" action={<Button variant="ghost" onClick={dismiss}>Dismiss</Button>}>
            {state.error}
          </Notice>
        </div>
      ) : null}

      {state.pending ? (
        <PermissionCard key={state.pending.requestId} request={state.pending} onAnswer={(allow, options) => answer(state.pending!.requestId, allow, options)} />
      ) : null}

      <Composer
        busy={busy}
        disabled={!connected || !state.loaded}
        onSend={send}
        onStop={() => void cancel().catch(() => undefined)}
      />
    </Screen>
  );
}

function ModelPicker({
  options,
  model,
  onPick,
}: {
  options: NonNullable<ReturnType<typeof useChat>["state"]["options"]>;
  model: string | null;
  onPick: (model: string | null) => void;
}) {
  return (
    <div className="border-t border-line px-4 py-3">
      <label className="block text-[14px] font-medium">
        Model
        <select
          value={model ?? ""}
          onChange={(event) => onPick(event.target.value || null)}
          className="mt-1 block min-h-11 w-full rounded-md border border-line-strong bg-panel px-3 font-normal"
        >
          <option value="">Default</option>
          {options.models.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-1.5 text-[12.5px] text-muted">Changing the model starts a new conversation in harnesses that cannot keep it.</p>
    </div>
  );
}

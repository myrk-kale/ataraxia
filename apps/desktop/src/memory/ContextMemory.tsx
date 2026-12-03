import { useCallback, useEffect, useState } from "react";
import { SettingRow } from "../app/appearance/AppearanceSettings";
import {
  contextRestore,
  contextSetEnabled,
  contextSnapshot,
  contextWrite,
  estimateTokens,
  type ContextKind,
  type ContextView,
} from "../lib/memory";
import type { WorkspaceId } from "../lib/workspace";
import { errorText, useInsightEvents } from "../lib/useInsightEvents";
import { Button } from "../ui/Button";
import { Toggle } from "../ui/Overlay";

const TITLE: Record<ContextKind, string> = { user: "About you", journal: "Journal of this workspace" };
const HINT: Record<ContextKind, string> = {
  user: "Who you are and how to work with you: traits, preferences, goals. Kept by the agents, shared by every workspace, and put in front of every chat.",
  journal: "The agents' trajectory in this workspace, with references to the memories and chats worth picking up again. Put in front of every chat of the workspace.",
};

/** One document: its text, a meter against its limit, the switch, and the versions that can be put back. */
function Document({
  view,
  onChanged,
  onError,
}: {
  view: ContextView;
  onChanged: (view: ContextView) => void;
  onError: (message: string) => void;
}) {
  const [text, setText] = useState(view.body);
  // What an agent wrote meanwhile replaces what is shown, unless the developer has edits of their own.
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (!edited) {
      setText(view.body);
    }
  }, [view.body, view.version, edited]);

  const tokens = estimateTokens(text);
  const over = tokens > view.maxTokens;

  async function run(action: () => Promise<ContextView>) {
    onError("");
    try {
      const next = await action();
      setEdited(false);
      setText(next.body);
      onChanged(next);
    } catch (err) {
      onError(errorText(err));
    }
  }

  return (
    <SettingRow
      below={
        <div className="flex flex-col gap-2">
          <textarea
            aria-label={TITLE[view.kind]}
            className="min-h-32 w-full resize-y rounded-cg-md border border-cg-control bg-cg-panel px-2.5 py-1.5 text-ui leading-6 text-cg-ink placeholder:text-cg-muted"
            placeholder="Nothing here yet. The agents write it as they work; you can write it too."
            rows={6}
            value={text}
            onChange={(event) => {
              setEdited(true);
              setText(event.target.value);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-small ${over ? "text-cg-red" : "text-cg-muted-strong"}`} role={over ? "alert" : undefined}>
              {tokens} / {view.maxTokens} tokens · version {view.version}
            </span>
            <span className="flex-1" />
            {edited ? (
              <Button
                size="sm"
                variant="quiet"
                onClick={() => {
                  setEdited(false);
                  setText(view.body);
                }}
              >
                Discard
              </Button>
            ) : null}
            <Button
              disabled={!edited || over}
              size="sm"
              variant="secondary"
              onClick={() => void run(() => contextWrite(view.kind, view.workspaceId, view.version, text))}
            >
              Save
            </Button>
          </div>
          {view.history.length > 0 ? (
            <details className="text-small text-cg-muted-strong">
              <summary className="cursor-pointer">Earlier versions ({view.history.length})</summary>
              <div className="mt-2 flex flex-col gap-1.5">
                {view.history.map((earlier) => (
                  <div key={earlier.version} className="flex items-start gap-2 rounded-cg-md border border-cg-line px-2.5 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-cg-muted">
                        Version {earlier.version} · {earlier.updatedBy === "agent" ? "an agent" : "you"} ·{" "}
                        {earlier.updatedAt.slice(0, 16).replace("T", " ")}
                      </div>
                      <div className="line-clamp-2 whitespace-pre-wrap text-cg-ink">{earlier.body || "(empty)"}</div>
                    </div>
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() => void run(() => contextRestore(view.kind, view.workspaceId, earlier.version))}
                    >
                      Restore
                    </Button>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      }
      hint={HINT[view.kind]}
      title={TITLE[view.kind]}
    >
      <Toggle
        hideLabel
        isSelected={view.enabled}
        label={`Put ${TITLE[view.kind]} in front of the agents`}
        onChange={(enabled) =>
          void contextSetEnabled(view.kind, enabled)
            .then(() => onChanged({ ...view, enabled }))
            .catch((err: unknown) => onError(errorText(err)))
        }
      />
    </SettingRow>
  );
}

/**
 * The two documents that are always in front of the agents (About you, and the Journal of the open
 * workspace): read them, edit them, put an earlier version back, or switch each one off.
 */
export function ContextMemory({
  workspaceId,
  onError,
}: {
  workspaceId: WorkspaceId | null;
  onError: (message: string) => void;
}) {
  const [views, setViews] = useState<ContextView[]>([]);
  const load = useCallback(() => {
    contextSnapshot(workspaceId)
      .then((next) => setViews(next ?? []))
      .catch((err: unknown) => onError(errorText(err)));
  }, [workspaceId, onError]);
  useEffect(load, [load]);
  // An agent rewrites a document through the tools: show it as it happens.
  useInsightEvents((event) => {
    if (event.type === "memories") {
      load();
    }
  });

  const replace = (next: ContextView) =>
    setViews((current) => current.map((view) => (view.kind === next.kind ? next : view)));

  return (
    <div className="flex flex-col">
      {views.map((view) => (
        <Document key={view.kind} view={view} onChanged={replace} onError={onError} />
      ))}
    </div>
  );
}

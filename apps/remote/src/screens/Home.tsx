import type { Overview } from "@ataraxia/remote-core";
import { Plus } from "lucide-react";
import { go } from "../lib/route";
import { useWide } from "../lib/useWide";
import { SessionsList } from "../ui/SessionsList";
import { Button, Screen } from "../ui/primitives";

/**
 * On a phone, Home is the Sessions list. On a tablet or computer the sidebar already shows it, so the
 * main pane shows Ataraxia's calm "What shall we build?" empty-selection hero.
 */
export function Home({
  data,
  error,
  loading,
  connected,
  reload,
  workspaceId,
  onSelectWorkspace,
  onSelectingChange,
}: {
  data: Overview | null;
  error: string | null;
  loading: boolean;
  connected: boolean;
  reload: () => Promise<void>;
  workspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onSelectingChange: (selecting: boolean) => void;
}) {
  const wide = useWide();
  if (!wide) {
    return (
      <SessionsList
        variant="screen"
        data={data}
        error={error}
        loading={loading}
        connected={connected}
        reload={reload}
        workspaceId={workspaceId}
        onSelectWorkspace={onSelectWorkspace}
        onSelectingChange={onSelectingChange}
      />
    );
  }
  return (
    <Screen>
      <div className="flex h-full flex-col items-center justify-center bg-panel px-8 text-center">
        <div className="max-w-[520px]">
          <h2 className="text-[30px] font-semibold tracking-[-0.025em] text-ink">What shall we build?</h2>
          <p className="mt-2.5 text-[14px] text-muted">Select a session from the sidebar, or start a new chat.</p>
          <div className="mt-6 flex justify-center">
            <Button variant="primary" disabled={!data} onClick={() => go("/new")}>
              <Plus aria-hidden="true" className="size-4" /> New chat
            </Button>
          </div>
        </div>
      </div>
    </Screen>
  );
}

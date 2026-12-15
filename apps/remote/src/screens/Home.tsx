import type { Overview } from "@ataraxia/remote-core";
import { Plus } from "lucide-react";
import { go } from "../lib/route";
import { useWide } from "../lib/useWide";
import type { WorktreeChoice } from "../ui/BranchSheet";
import { SessionsList } from "../ui/SessionsList";
import { AtaraxiaMark, Button, Screen } from "../ui/primitives";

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
  onSelectWorktree,
  onSelectingChange,
}: {
  data: Overview | null;
  error: string | null;
  loading: boolean;
  connected: boolean;
  reload: () => Promise<void>;
  workspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onSelectWorktree?: (choice: WorktreeChoice) => void;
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
        onSelectWorktree={onSelectWorktree}
        onSelectingChange={onSelectingChange}
      />
    );
  }
  return (
    <Screen>
      <div className="cg-ambient-glow flex h-full flex-col items-center justify-center bg-panel px-8 text-center">
        <div className="max-w-[440px]">
          <div className="mx-auto mb-6 grid size-16 place-items-center rounded-[20px] border border-line bg-canvas shadow-pop">
            <AtaraxiaMark size={34} />
          </div>
          <h2 className="text-[30px] font-semibold tracking-[-0.025em] text-ink">What shall we build?</h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted-strong">
            Select a session from the sidebar, or start a new chat.
          </p>
          <div className="mt-8 flex justify-center">
            <Button variant="primary" disabled={!data} onClick={() => go("/new")}>
              <Plus aria-hidden="true" className="size-4" /> New chat
            </Button>
          </div>
        </div>
      </div>
    </Screen>
  );
}

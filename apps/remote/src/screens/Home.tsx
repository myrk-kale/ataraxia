import type { Overview } from "@ataraxia/remote-core";
import { Plus } from "lucide-react";
import { go } from "../lib/route";
import { SessionsList } from "../ui/SessionsList";
import { Button, Screen } from "../ui/primitives";

/**
 * On narrow screens (`< lg`), Home renders the full Sessions list.
 * On desktop/tablet (`>= lg`), the sidebar already displays Sessions, so the main pane shows
 * Ataraxia's calm "What shall we build?" empty-selection Hero.
 */
export function Home({
  data,
  error,
  loading,
  connected,
  reload,
}: {
  data: Overview | null;
  error: string | null;
  loading: boolean;
  connected: boolean;
  reload: () => Promise<void>;
}) {
  return (
    <Screen>
      <div className="h-full lg:hidden">
        <SessionsList data={data} error={error} loading={loading} connected={connected} reload={reload} />
      </div>
      <div className="hidden h-full flex-col items-center justify-center bg-panel px-8 text-center lg:flex">
        <div className="max-w-[520px]">
          <h2 className="text-[30px] font-semibold tracking-[-0.025em] text-ink">What shall we build?</h2>
          <p className="mt-2.5 text-[14px] text-muted">
            Select a session from the sidebar, or start a new chat on your computer.
          </p>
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

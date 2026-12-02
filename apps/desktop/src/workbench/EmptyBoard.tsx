import { Check, Copy, Lock } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/Button";

const EXAMPLE = "Add a Redis cache to the dispatcher, write tests for the services and update the API docs";

/**
 * What the screen says while there is no run: what multitask is for, how to start one, and that
 * this screen only follows it.
 */
export function EmptyBoard() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(EXAMPLE);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // The example is on screen to be typed.
    }
  }

  return (
    <section aria-label="Workbench" className="mx-auto flex w-full max-w-[600px] flex-col gap-6 px-8 pt-[10vh] pb-10">
      <div className="flex flex-col gap-2">
        <h1 className="text-title font-semibold tracking-[-0.3px] text-cg-ink">Work in parallel with Multitask mode</h1>
        <p className="text-body leading-7 text-cg-muted-strong">
          Choose <strong className="font-semibold text-cg-ink">Multitask</strong> in the mode selector of a chat's message field, then ask for a big
          change, or several. That chat becomes the manager: it splits the work and creates an agent for each part, every one in a worktree of its own, so
          they all work at the same time. They tell each other what they decide and finish, and you follow it here, as a chat.
        </p>
      </div>

      <div className="flex flex-col gap-2 rounded-cg-md bg-cg-tint px-4 py-3.5">
        <h2 className="text-small font-semibold text-cg-muted-strong">For example, in a chat in Multitask mode</h2>
        <div className="flex items-start gap-2">
          <code className="min-w-0 flex-1 rounded-cg-sm bg-cg-panel px-2.5 py-1.5 font-mono text-small leading-5 text-cg-ink [overflow-wrap:anywhere]">{EXAMPLE}</code>
          <Button size="sm" variant="quiet" onClick={() => void copy()}>
            {copied ? <Check aria-hidden="true" size={13} /> : <Copy aria-hidden="true" size={13} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>

      <ul className="flex flex-col gap-2 text-ui leading-6 text-cg-muted-strong">
        <li>
          Each worker's worktree is made with <code className="font-mono text-ui text-cg-ink">git parhel</code>, which ships with Ataraxia: dependencies and
          build output come along with copy-on-write, so a worker can build and test at once and takes almost no disk.
        </li>
        <li>When every worker is done, the manager merges their branches, runs the checks and reports to you in its chat.</li>
        <li className="flex items-start gap-1.5">
          <Lock aria-hidden="true" className="mt-1.5 flex-none text-cg-muted" size={12} />
          <span>This screen shows the run of the chat you have open, and it is read-only: you speak only to the manager. Switch its chat back to Chat mode to end a run.</span>
        </li>
      </ul>
    </section>
  );
}

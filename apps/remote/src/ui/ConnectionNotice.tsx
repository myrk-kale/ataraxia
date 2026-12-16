import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";

/** How long a connection may take before the person is told, and offered a retry. */
const SLOW_MS = 12_000;

/**
 * The only sign of a lost connection, drawn when it is a problem. A link that drops while the app is
 * in the background is made again without anything on screen; this bar appears when that does not
 * work, with the way to try again.
 */
export function ConnectionNotice() {
  const { status, client } = useConnection();
  const [slow, setSlow] = useState(false);
  const connecting = status.kind === "connecting";

  useEffect(() => {
    setSlow(false);
    if (!connecting) {
      return;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [connecting]);

  const problem = status.kind === "offline" || (connecting && slow);
  if (!problem) {
    return null;
  }
  // Short, in plain words; the technical reason is in the tooltip.
  const text =
    status.kind === "connecting" && status.step === "waiting-for-host"
      ? "Your computer is not online"
      : status.kind === "offline"
        ? "Can't reach your computer"
        : "Still trying to reach your computer";
  return (
    <div
      role="alert"
      title={status.kind === "offline" ? status.reason : undefined}
      className="safe-top z-50 flex shrink-0 items-center gap-3 border-b border-red/30 bg-del px-4 py-2 text-[13px] font-medium text-del-fg"
    >
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <button
        type="button"
        onClick={() => client.retryNow()}
        className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-red/40 px-3 text-[12.5px] font-semibold transition-transform active:scale-95"
      >
        <RefreshCw aria-hidden="true" className="size-3.5" />
        Try again
      </button>
    </div>
  );
}

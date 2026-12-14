import clsx from "clsx";
import { RefreshCw } from "lucide-react";
import type { ClientStatus } from "@ataraxia/remote-core";
import { useConnection } from "../lib/connection";

function describe(status: ClientStatus): { text: string; tone: "ok" | "wait" | "off" } {
  switch (status.kind) {
    case "connected":
      return { text: status.transport === "p2p" ? "Direct" : "Relay", tone: "ok" };
    case "connecting":
      return {
        text:
          status.step === "waiting-for-host"
            ? "Waiting for Mac"
            : status.step === "handshake"
              ? "Securing"
              : "Connecting",
        tone: "wait",
      };
    case "locked":
      return { text: "Locked", tone: "wait" };
    case "offline": {
      const seconds = status.retryAt ? Math.max(0, Math.ceil((status.retryAt - Date.now()) / 1000)) : null;
      return { text: seconds ? `Offline · ${seconds}s` : "Offline", tone: "off" };
    }
    default:
      return { text: "Not paired", tone: "off" };
  }
}

/** Compact connection status pill; tap to retry immediately when offline. */
export function ConnectionPill() {
  const { status, client } = useConnection();
  const { text, tone } = describe(status);
  const retry = status.kind === "offline";
  return (
    <button
      type="button"
      disabled={!retry}
      onClick={() => client.nudge()}
      className={clsx(
        "inline-flex min-h-11 items-center px-1.5 text-[12px] font-medium transition-transform active:scale-95",
        !retry && "disabled:cursor-default disabled:opacity-100 active:scale-100",
      )}
      aria-label={retry ? `${text}. Retry now` : text}
    >
      <span
        className={clsx(
          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors",
          tone === "ok" && "border-green/20 bg-green-bg text-green",
          tone === "wait" && "border-amber-line bg-amber-bg text-amber-text",
          tone === "off" && "border-red/25 bg-del text-del-fg hover:border-red/40",
        )}
      >
        <span
          aria-hidden="true"
          className={clsx(
            "size-1.5 rounded-full",
            tone === "ok" && "bg-green",
            tone === "wait" && "bg-amber text-amber cg-live-pulse",
            tone === "off" && "bg-red",
          )}
        />
        <span className="tabular-nums">{text}</span>
        {retry ? <RefreshCw aria-hidden="true" className="size-3 opacity-80" /> : null}
      </span>
    </button>
  );
}

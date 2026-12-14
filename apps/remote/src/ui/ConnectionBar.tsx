import clsx from "clsx";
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

/** Quiet Ataraxia status chip in the top bar: one hairline border, dot + word, tap to retry when offline. */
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
        "inline-flex min-h-8 items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 text-[12px] font-medium text-muted-strong transition-colors",
        retry ? "hover:border-line-strong hover:text-ink active:bg-tint" : "disabled:cursor-default disabled:opacity-100",
      )}
      aria-label={retry ? `${text}. Retry now` : text}
    >
      <span
        aria-hidden="true"
        className={clsx(
          "size-1.5 rounded-full",
          tone === "ok" && "bg-green",
          tone === "wait" && "bg-amber",
          tone === "off" && "bg-red",
        )}
      />
      {text}
    </button>
  );
}

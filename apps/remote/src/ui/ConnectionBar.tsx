import type { ClientStatus } from "@ataraxia/remote-core";
import { useConnection } from "../lib/connection";

function describe(status: ClientStatus): { text: string; tone: "ok" | "wait" | "off" } {
  switch (status.kind) {
    case "connected":
      return { text: status.transport === "p2p" ? "Direct" : "Via relay", tone: "ok" };
    case "connecting":
      return {
        text:
          status.step === "waiting-for-host"
            ? "Waiting for your computer"
            : status.step === "handshake"
              ? "Securing"
              : "Connecting",
        tone: "wait",
      };
    case "locked":
      return { text: "Locked", tone: "wait" };
    case "offline": {
      const seconds = status.retryAt ? Math.max(0, Math.ceil((status.retryAt - Date.now()) / 1000)) : null;
      return { text: seconds ? `Offline, retrying in ${seconds} s` : "Offline", tone: "off" };
    }
    default:
      return { text: "Not paired", tone: "off" };
  }
}

/** The connection, in words, always one line: what it is, and for a failure what it will do. */
export function ConnectionPill() {
  const { status, client } = useConnection();
  const { text, tone } = describe(status);
  const retry = status.kind === "offline";
  return (
    <button
      type="button"
      disabled={!retry}
      onClick={() => client.nudge()}
      className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line px-2.5 text-[13px] text-muted-strong disabled:cursor-default disabled:opacity-100"
      aria-label={retry ? `${text}. Retry now` : text}
    >
      <span
        aria-hidden
        className={tone === "ok" ? "size-2 rounded-full bg-green" : tone === "wait" ? "size-2 rounded-full bg-amber" : "size-2 rounded-full bg-red"}
      />
      {text}
    </button>
  );
}

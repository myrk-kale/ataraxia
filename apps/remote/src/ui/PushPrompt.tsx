import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { enablePush, markPushPromptShown, shouldOfferPush, syncPushIfEnabled } from "../lib/push";
import { Button } from "./primitives";
import { Sheet } from "./Sheet";

export function PushPrompt() {
  const { call } = useConnection();
  const [open, setOpen] = useState(shouldOfferPush);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void syncPushIfEnabled(call);
  }, [call]);

  useEffect(() => {
    if (open) markPushPromptShown();
  }, [open]);

  function close() {
    setOpen(false);
  }

  async function allow() {
    setBusy(true);
    try {
      await enablePush(call);
      close();
    } catch {
      if (Notification.permission === "granted") {
        setFailed(true);
      } else {
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  return (
    <Sheet open title="Allow notifications?" onClose={close}>
      <p className="mt-2.5 text-[15px] leading-relaxed text-muted-strong">
        Get notified when an agent asks a question or needs your approval.
      </p>
      {failed && (
        <p role="alert" className="mt-3 text-sm text-red">
          Couldn’t register this device for notifications.
        </p>
      )}
      <div className="mt-6 grid gap-2.5">
        <Button variant="primary" disabled={busy} onClick={allow}>
          {busy ? "Enabling…" : failed ? "Try again" : "Allow notifications"}
        </Button>
        <Button variant="quiet" onClick={close}>
          Not now
        </Button>
      </div>
    </Sheet>
  );
}

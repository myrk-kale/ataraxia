import type { RemoteProvider, RemoteUsage } from "@ataraxia/remote-core";
import { useEffect, useState } from "react";
import { ContextMeter } from "../../../desktop/src/chat/ContextMeter";
import { useNowSeconds } from "../../../desktop/src/chat/useProviderUsage";
import { UsageView } from "../../../desktop/src/chat/UsageMeter";
import { useConnection } from "../lib/connection";
import { PROVIDER_LABELS } from "../lib/format";

const REFRESH_MS = 60_000;

/** The limits the computer last heard from a provider, asked again every minute while the chat is open. */
function useUsage(provider: RemoteProvider | null): RemoteUsage | null {
  const { call, status } = useConnection();
  const [all, setAll] = useState<RemoteUsage[]>([]);
  const connected = status.kind === "connected";

  useEffect(() => {
    if (!connected) {
      return;
    }
    let live = true;
    const load = () => {
      call("usage", undefined).then(
        (usage) => live && setAll(Array.isArray(usage) ? usage : []),
        () => undefined,
      );
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [call, connected]);

  const mine = all.filter((item) => item.provider === provider);
  return mine.find((item) => item.profile === null) ?? mine[0] ?? null;
}

/** The two rings of the desktop header: the provider's limits and how full the conversation is. */
export function Meters({
  provider,
  contextUsage,
}: {
  provider: RemoteProvider | null;
  contextUsage: { used: number; size: number } | null;
}) {
  const usage = useUsage(provider);
  const now = useNowSeconds();
  return (
    <div className="cg-meters flex flex-none items-center">
      {usage && provider ? <UsageView usage={usage} label={PROVIDER_LABELS[provider]} now={now} /> : null}
      <ContextMeter usage={contextUsage} />
    </div>
  );
}

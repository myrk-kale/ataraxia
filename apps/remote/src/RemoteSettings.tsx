import { Lock, Unlink } from "lucide-react";
import { useConnection } from "./lib/connection";

export function RemoteSettings() {
  const { client, deviceName, host, refresh } = useConnection();
  return (
    <section className="space-y-4 rounded-2xl border border-cg-line bg-cg-panel p-5 text-ui text-cg-ink shadow-lift">
      <div className="space-y-1">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em]">
          {deviceName} · {host?.hostName}
        </h3>
        <p className="text-[13.5px] leading-relaxed text-cg-muted-strong">
          Anyone using this unlocked connection can run commands and edit files. Lock it before handing over this device.
        </p>
      </div>
      <div className="flex flex-wrap gap-2.5 pt-1">
        <button
          type="button"
          className="cg-btn-primary inline-flex min-h-11 items-center gap-2 rounded-xl bg-cg-primary px-4 py-2 font-semibold text-cg-on-primary transition-transform active:scale-[0.98]"
          onClick={() => client.lock()}
        >
          <Lock aria-hidden="true" className="size-4" />
          Lock connection
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-cg-red/30 bg-del px-4 py-2 font-semibold text-cg-red transition-transform active:scale-[0.98]"
          onClick={() => {
            if (window.confirm("Forget this computer? You will need to pair again.")) void client.unpair().then(refresh);
          }}
        >
          <Unlink aria-hidden="true" className="size-4" />
          Forget computer
        </button>
      </div>
    </section>
  );
}

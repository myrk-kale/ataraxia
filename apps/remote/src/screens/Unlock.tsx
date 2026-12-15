import { Fingerprint, ShieldCheck } from "lucide-react";
import { useConnection } from "../lib/connection";
import { AtaraxiaMark, Button, Notice } from "../ui/primitives";

/**
 * Shown when the device must verify biometrics before reconnecting.
 */
export function Unlock() {
  const { host, unlock, unlockError } = useConnection();
  return (
    <main className="cg-ambient-glow flex min-h-full w-full items-center justify-center bg-canvas px-4 py-8 safe-top safe-bottom">
      <div className="cg-rise w-full max-w-[400px] rounded-[28px] border border-line bg-panel p-6 shadow-float sm:p-8">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AtaraxiaMark size={30} />
            <div>
              <span className="block text-[15px] font-semibold leading-tight tracking-[-0.015em] text-ink">Ataraxia</span>
              <span className="block text-[12px] text-muted">Remote</span>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-accent/25 bg-accent-bg px-2.5 py-1 text-[11.5px] font-semibold text-accent">
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            Locked
          </span>
        </div>

        <div
          aria-hidden="true"
          className="mb-5 grid size-14 place-items-center rounded-2xl border border-accent/20 bg-accent-bg text-accent"
        >
          <Fingerprint className="size-7" />
        </div>

        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
          {host?.hostName ?? "Unlock remote access"}
        </h1>
        <p className="mt-2 text-[14.5px] leading-relaxed text-muted-strong">
          Confirm with your face, fingerprint, or device PIN to unseal your signing key and connect to your computer.
        </p>

        {unlockError ? (
          <div className="mt-4">
            <Notice tone="error" title="Could not unlock">
              {unlockError}
            </Notice>
          </div>
        ) : null}

        <Button variant="primary" size="md" className="mt-6 min-h-[52px] w-full text-[15.5px]" onClick={unlock}>
          <Fingerprint aria-hidden="true" className="size-5" />
          Unlock and connect
        </Button>
      </div>
    </main>
  );
}

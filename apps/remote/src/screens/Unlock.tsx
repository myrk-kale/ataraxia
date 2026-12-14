import { useConnection } from "../lib/connection";
import { AtaraxiaMark, Button, Notice } from "../ui/primitives";

/**
 * Shown when the device must verify biometrics before reconnecting.
 */
export function Unlock() {
  const { host, unlock, unlockError } = useConnection();
  return (
    <main className="flex min-h-full w-full items-center justify-center bg-canvas px-4 py-8 safe-top safe-bottom">
      <div className="w-full max-w-[420px] rounded-lg border border-line bg-panel p-6 shadow-pop sm:p-8">
        <div className="mb-6 flex items-center gap-2.5">
          <AtaraxiaMark size={26} />
          <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Ataraxia</span>
        </div>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">
          {host?.hostName ?? "Unlock remote access"}
        </h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          Confirm with your face, fingerprint, or device PIN to unseal your signing key and connect to your computer.
        </p>
        {unlockError ? (
          <div className="mt-4">
            <Notice tone="error" title="Could not unlock">
              {unlockError}
            </Notice>
          </div>
        ) : null}
        <Button variant="primary" className="mt-6 w-full" onClick={unlock}>
          Unlock and connect
        </Button>
      </div>
    </main>
  );
}

import { useConnection } from "../lib/connection";
import { Button, Notice, Screen } from "../ui/primitives";

/**
 * Shown when the phone has to be verified before it connects. A browser only lets a page ask for
 * a face or fingerprint right after the person did something, so this is a button.
 */
export function Unlock() {
  const { host, unlock, unlockError } = useConnection();
  return (
    <Screen className="justify-center px-6 safe-top safe-bottom">
      <h1 className="text-2xl font-semibold">{host?.hostName ?? "Ataraxia"}</h1>
      <p className="mt-2 text-muted-strong">
        Confirm it is you with your face or fingerprint to connect to your computer. The key that signs for this phone stays sealed
        until you do.
      </p>
      {unlockError ? (
        <div className="mt-4">
          <Notice tone="error" title="Could not unlock">
            {unlockError}
          </Notice>
        </div>
      ) : null}
      <Button variant="primary" className="mt-8 w-full" onClick={unlock}>
        Unlock and connect
      </Button>
    </Screen>
  );
}

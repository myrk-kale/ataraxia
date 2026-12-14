import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { useConnection } from "../lib/connection";
import { back } from "../lib/route";
import { Button, Screen } from "../ui/primitives";

export function SettingsScreen() {
  const { host, status, client, deviceName, refresh } = useConnection();
  const [name, setName] = useState(deviceName);
  const [confirming, setConfirming] = useState(false);

  const transport =
    status.kind === "connected"
      ? status.transport === "p2p"
        ? "Direct, peer to peer"
        : "Through the relay (the server carries sealed data it cannot read)"
      : "Not connected";

  return (
    <Screen>
      <header className="safe-top flex min-h-14 items-center gap-1 border-b border-line px-2">
        <button type="button" aria-label="Back" onClick={back} className="grid size-11 place-items-center rounded-md active:bg-tint">
          <ArrowLeft aria-hidden className="size-5" />
        </button>
        <h1 className="text-[17px] font-semibold">Settings</h1>
      </header>
      <div className="min-h-0 flex-1 space-y-8 overflow-y-auto p-4 safe-bottom">
        <section aria-labelledby="computer">
          <h2 id="computer" className="text-[13px] font-semibold text-muted-strong">Computer</h2>
          <dl className="mt-2 space-y-3 text-[15px]">
            <div>
              <dt className="text-muted">Paired with</dt>
              <dd>{host?.hostName ?? "Nothing"}</dd>
            </div>
            <div>
              <dt className="text-muted">Key protection</dt>
              <dd>
                {host?.hardwareVault
                  ? "This phone's passkey seals the key: it opens only with your face or fingerprint."
                  : "No passkey secret on this phone: the key is sealed with a key the browser keeps. Less safe."}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Connection</dt>
              <dd>{transport}</dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="phone">
          <h2 id="phone" className="text-[13px] font-semibold text-muted-strong">This phone</h2>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void client.setDeviceName(name).then(refresh);
            }}
          >
            <label className="min-w-0 flex-1">
              <span className="sr-only">Name of this phone</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                className="min-h-11 w-full rounded-md border border-line-strong bg-panel px-3"
              />
            </label>
            <Button type="submit" disabled={!name.trim() || name === deviceName}>Save</Button>
          </form>
          <p className="mt-1.5 text-[13px] text-muted">
            The name your computer shows for this phone. It is read when the phone pairs, so a new name appears there after pairing again.
          </p>
        </section>

        <section aria-labelledby="forget">
          <h2 id="forget" className="text-[13px] font-semibold text-muted-strong">Pairing</h2>
          {confirming ? (
            <div className="mt-2 space-y-3">
              <p className="text-[15px]">
                This phone will forget {host?.hostName ?? "the computer"}. To use it again you pair once more with a new link.
              </p>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  className="flex-1"
                  onClick={() =>
                    void client.unpair().then(() => {
                      location.hash = "/";
                      refresh();
                    })
                  }
                >
                  Forget this computer
                </Button>
                <Button variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <Button variant="danger" className="mt-2" onClick={() => setConfirming(true)}>
              Forget this computer
            </Button>
          )}
          <p className="mt-2 text-[13px] text-muted">You can also remove this phone from Settings, Remote, on your computer.</p>
        </section>
      </div>
    </Screen>
  );
}

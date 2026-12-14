import { useConnection } from "./lib/connection";

export function RemoteSettings() {
  const { client, deviceName, host, refresh } = useConnection();
  return (
    <section className="space-y-4 text-ui text-cg-ink">
      <h3 className="font-semibold">{deviceName} · {host?.hostName}</h3>
      <p>Anyone using this unlocked connection can run commands and edit files. Lock it before handing over this device.</p>
      <div className="flex flex-wrap gap-3">
        <button className="rounded-cg-md bg-cg-primary px-4 py-2 text-cg-on-primary" onClick={() => client.lock()}>
          Lock connection
        </button>
        <button className="rounded-cg-md border border-cg-line px-4 py-2 text-cg-red" onClick={() => {
          if (window.confirm("Forget this computer? You will need to pair again.")) void client.unpair().then(refresh);
        }}>
          Forget computer
        </button>
      </div>
    </section>
  );
}

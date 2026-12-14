import { BrowserAuthenticator, pairingUrl, parsePairingLink, type PairingLink } from "@ataraxia/remote-core";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { guessDeviceName } from "../lib/format";
import { clearPairingLink, peekPairingLink } from "../lib/pairingLink";
import { Button, Notice, Screen } from "../ui/primitives";

type Step =
  | { kind: "form" }
  | { kind: "credential" }
  | { kind: "tap" }
  | { kind: "finding" }
  | { kind: "approval"; sas: string };

/** iPhones keep a home-screen app's storage apart from Safari's, so a phone paired in a browser tab is a stranger to the app. */
function inIosTab(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia("(display-mode: standalone)").matches;
  return ios && !standalone;
}

export function Pair() {
  const { client, refresh } = useConnection();
  const [link, setLink] = useState<PairingLink | null>(() => peekPairingLink());
  const [typed, setTyped] = useState("");
  const [name, setName] = useState(guessDeviceName());
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const [here, setHere] = useState(false);
  const [copied, setCopied] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const tab = inIosTab() && !here;

  useEffect(() => {
    void BrowserAuthenticator.available().then(setAvailable);
  }, []);

  // A link opened while this page is already open.
  useEffect(() => {
    const changed = () => {
      const next = parsePairingLink(location.hash);
      if (next) {
        history.replaceState(null, "", location.pathname + location.search);
        setLink(next);
      }
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  function take(text: string) {
    setTyped(text);
    const read = parsePairingLink(text.trim());
    if (read) {
      setLink(read);
      setError(null);
    }
  }

  async function pair() {
    setError(null);
    if (!link) {
      setError("Paste the pairing link from Ataraxia on your computer.");
      return;
    }
    // Known since the page opened: asking now would spend the tap the browser wants for the passkey.
    if (available === false) {
      setError("This phone cannot make a passkey in this browser. Turn on a screen lock with Face ID, a fingerprint or a PIN, then open this page again.");
      return;
    }
    setStep({ kind: "credential" });
    try {
      await client.setDeviceName(name);
      await client.pair(link, (progress) => {
        if (progress.step === "approval") {
          setStep({ kind: "approval", sas: progress.sas });
        } else if (progress.step === "tap") {
          setStep({ kind: "tap" });
        } else if (progress.step === "finding") {
          setStep({ kind: "finding" });
        }
      });
      clearPairingLink();
      refresh();
      void client.connect();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pairing failed.");
      setStep({ kind: "form" });
    }
  }

  async function copyLink() {
    if (!link) {
      return;
    }
    try {
      await navigator.clipboard.writeText(pairingUrl(location.origin, link));
      setCopied(true);
    } catch {
      setError("The link could not be copied. Go back to your computer and copy it from there.");
    }
  }

  if (step.kind === "credential") {
    return (
      <Screen className="justify-center px-6">
        <h1 className="text-2xl font-semibold">Confirm it is you</h1>
        <p className="mt-2 text-muted-strong">
          Your phone is making a key for Ataraxia and sealing it with your face or fingerprint. It never leaves this phone.
        </p>
      </Screen>
    );
  }
  if (step.kind === "tap") {
    return (
      <Screen className="justify-center px-6">
        <h1 className="text-2xl font-semibold">One more confirmation</h1>
        <p className="mt-2 text-muted-strong">Your phone needs your face or fingerprint once more to seal the key.</p>
        <Button variant="primary" className="mt-8 w-full" onClick={() => client.continuePairing()}>
          Confirm
        </Button>
      </Screen>
    );
  }
  if (step.kind === "finding") {
    return (
      <Screen className="justify-center px-6">
        <h1 className="text-2xl font-semibold">Looking for your computer…</h1>
      </Screen>
    );
  }
  if (step.kind === "approval") {
    return (
      <Screen className="justify-center px-6">
        <h1 className="text-2xl font-semibold">Approve this phone on your computer</h1>
        <p className="mt-2 text-muted-strong">
          Ataraxia on your computer is asking you to confirm. The same six digits must be showing there.
        </p>
        <p aria-label={`Confirmation number ${step.sas}`} className="my-8 text-center font-mono text-5xl font-semibold tracking-wider">
          {step.sas}
        </p>
        <p role="status" className="text-center text-[14px] text-muted">Waiting for you to approve it…</p>
      </Screen>
    );
  }

  if (tab && link) {
    return (
      <Screen className="justify-center px-6 safe-top safe-bottom">
        <h1 className="text-2xl font-semibold">Add Ataraxia to your home screen first</h1>
        <p className="mt-2 text-muted-strong">
          On an iPhone the app on the home screen keeps its own storage, apart from Safari. Pair from there, so the key stays with it.
        </p>
        <ol className="mt-5 list-decimal space-y-2 pl-5 text-[15px]">
          <li>Copy the pairing link.</li>
          <li>Tap Share, then “Add to Home Screen”.</li>
          <li>Open Ataraxia from the home screen and paste the link.</li>
        </ol>
        <Button variant="primary" className="mt-6 w-full" onClick={() => void copyLink()}>
          {copied ? "Link copied" : "Copy the pairing link"}
        </Button>
        {error ? (
          <div className="mt-4">
            <Notice tone="error" title="Could not copy">{error}</Notice>
          </div>
        ) : null}
        <button type="button" className="mt-6 text-[14px] text-muted underline" onClick={() => setHere(true)}>
          Pair in this browser instead (Safari may erase it after a week without use)
        </button>
      </Screen>
    );
  }

  return (
    <Screen className="justify-center px-6 safe-top safe-bottom">
      <h1 className="text-2xl font-semibold">Connect to Ataraxia</h1>
      <p className="mt-2 text-muted-strong">
        {link
          ? "Your computer is waiting. Name this phone, then confirm with your face or fingerprint."
          : "On your computer, open Ataraxia, then Settings, then Remote, and choose “Pair a phone”. Scan its QR code with the camera, or paste its link here."}
      </p>
      <form
        className="mt-8 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          void pair();
        }}
      >
        {link ? null : (
          <label className="block">
            <span className="text-[15px] font-medium">Pairing link</span>
            <textarea
              value={typed}
              onChange={(event) => take(event.target.value)}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              rows={3}
              placeholder="https://remote.useataraxia.com/#v=1&s=…"
              className="mt-1.5 block w-full rounded-md border border-line-strong bg-panel px-4 py-3 font-mono text-[13px]"
            />
          </label>
        )}
        <label className="block">
          <span className="text-[15px] font-medium">Name of this phone</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={64}
            className="mt-1.5 block min-h-12 w-full rounded-md border border-line-strong bg-panel px-4"
          />
        </label>
        {error ? <Notice tone="error" title="Could not pair">{error}</Notice> : null}
        <Button type="submit" variant="primary" className="w-full" disabled={!link}>
          Pair
        </Button>
      </form>
      <p className="mt-6 text-[13px] text-muted">
        The link works once and for five minutes. Everything between this phone and your computer is encrypted end to end, with keys that
        resist quantum computers; the server that introduces them cannot read it.
      </p>
    </Screen>
  );
}

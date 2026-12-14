import { parsePairingLink, type PairingLink } from "@ataraxia/remote-core";

/**
 * The link a computer shows is the page's address with a secret in its fragment. The fragment is
 * never sent to a server, and this takes it out of the address bar and the history the moment the
 * page opens: from here on the secret lives in this variable, and nowhere else, until it is used.
 */
let captured: PairingLink | null = null;

export function capturePairingLink(): void {
  const link = parsePairingLink(location.hash);
  if (link) {
    captured = link;
    history.replaceState(null, "", location.pathname + location.search);
  }
}

export function peekPairingLink(): PairingLink | null {
  return captured;
}

export function clearPairingLink(): void {
  captured?.secret.fill(0);
  captured = null;
}

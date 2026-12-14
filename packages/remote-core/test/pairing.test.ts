import { describe, expect, it } from "vitest";
import { b64u } from "../src/bytes";
import {
  PairingInitiator,
  PairingResponder,
  generatePairingLink,
  hostFingerprint,
  pairingKeys,
  pairingUrl,
  parsePairingLink,
} from "../src/handshake";
import { dsaGenerate } from "../src/pq";
import { SoftwareAuthenticator } from "../src/testing";
import { Vault } from "../src/vault";
import { ORIGIN, makeHost, pairDevice } from "./helpers";

describe("the pairing link", () => {
  it("carries the secret in the fragment, and reads back", async () => {
    const host = await makeHost();
    const link = generatePairingLink(await hostFingerprint(host));
    const url = pairingUrl("https://remote.useataraxia.com/", link);
    expect(url.startsWith("https://remote.useataraxia.com/#v=1&s=")).toBe(true);
    expect(new URL(url).search).toBe("");
    const read = parsePairingLink(url);
    expect([...read!.secret]).toEqual([...link.secret]);
    expect([...read!.host]).toEqual([...link.host]);
    expect(parsePairingLink(new URL(url).hash)).not.toBeNull();
  });

  it("refuses what is not a link", () => {
    expect(parsePairingLink("https://remote.useataraxia.com/")).toBeNull();
    expect(parsePairingLink("#v=2&s=aaaa&h=bbbb")).toBeNull();
    expect(parsePairingLink(`#v=1&s=${b64u(new Uint8Array(16))}&h=${b64u(new Uint8Array(32))}`)).toBeNull();
    expect(parsePairingLink("#v=1&s=!!&h=!!")).toBeNull();
  });

  it("is a different room for every secret", async () => {
    const a = await pairingKeys(crypto.getRandomValues(new Uint8Array(32)));
    const b = await pairingKeys(crypto.getRandomValues(new Uint8Array(32)));
    expect(a.room).not.toBe(b.room);
    expect(a.room).toMatch(/^p-[0-9a-f]{32}$/);
  });
});

describe("pairing", () => {
  it("pairs a phone, with the same six digits on both screens", async () => {
    const host = await makeHost();
    const paired = await pairDevice(host);
    expect(paired.sas).toBe(paired.request.sas);
    expect(paired.sas).toMatch(/^\d{3} \d{3}$/);
    expect(paired.paired.deviceId).toBe("device-1");
    expect(paired.paired.room).toBe("d-room-1");
    expect([...paired.paired.host.pq]).toEqual([...host.pq]);
    expect(paired.device.hardwareVault).toBe(true);
    expect(paired.device.syncedPasskey).toBe(false);
  });

  it("tells the computer when the passkey syncs and when there is no hardware vault", async () => {
    const host = await makeHost();
    const synced = await pairDevice(host, { backupEligible: true, prf: false });
    expect(synced.device.syncedPasskey).toBe(true);
    expect(synced.device.hardwareVault).toBe(false);
  });

  async function begin() {
    const host = await makeHost();
    const link = generatePairingLink(await hostFingerprint(host));
    const keys = await pairingKeys(link.secret);
    const authenticator = new SoftwareAuthenticator();
    const { vault, registration, hardwareVault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone" });
    const hello = {
      name: "Phone",
      es: vault.record.es,
      cid: vault.record.credentialId,
      pq: vault.record.pq,
      authData: registration.authData,
      clientData: registration.clientData,
      hardwareVault,
    };
    return { host, link, keys, hello };
  }

  it("does not answer someone who did not read the link", async () => {
    const { host, link, hello } = await begin();
    const stranger = generatePairingLink(link.host);
    const { message } = await PairingInitiator.begin(stranger, hello);
    const responder = new PairingResponder(await pairingKeys(link.secret), host, "Mac", [ORIGIN]);
    expect(await responder.receive(message)).toBeNull();
    expect(responder.failures).toBe(1);
  });

  it("answers the first valid message only", async () => {
    const { host, link, keys, hello } = await begin();
    const responder = new PairingResponder(keys, host, "Mac", [ORIGIN]);
    const first = await PairingInitiator.begin(link, hello);
    const second = await PairingInitiator.begin(link, hello);
    expect(await responder.receive(first.message)).not.toBeNull();
    expect(await responder.receive(second.message)).toBeNull();
  });

  it("does not take a message that was changed on the way", async () => {
    const { host, link, keys, hello } = await begin();
    const responder = new PairingResponder(keys, host, "Mac", [ORIGIN]);
    const { message } = await PairingInitiator.begin(link, hello);
    const other = await PairingInitiator.begin(link, hello);
    expect(await responder.receive({ ...message, pq: b64u(dsaGenerate().publicKey) })).toBeNull();
    expect(await responder.receive({ ...message, name: "Evil" })).toBeNull();
    expect(await responder.receive({ ...message, ek: other.message.ek })).toBeNull();
  });

  it("is refused by a phone when a different computer answers", async () => {
    const { host, link, keys, hello } = await begin();
    const impostor = await makeHost();
    const { initiator, message } = await PairingInitiator.begin(link, hello);
    // Someone who read the link (so can make the MAC) but holds other keys.
    const responder = new PairingResponder(keys, impostor, "Mac", [ORIGIN]);
    const request = await responder.receive(message);
    await expect(initiator.receive(request!.reply)).rejects.toThrow(/not the keys the link named/);
    expect(host).toBeDefined();
  });

  it("is refused by a phone when the reply was not made with the link's secret", async () => {
    const { host, link, hello } = await begin();
    const { initiator, message } = await PairingInitiator.begin(link, hello);
    const other = await pairingKeys(crypto.getRandomValues(new Uint8Array(32)));
    const responder = new PairingResponder(other, host, "Mac", [ORIGIN]);
    // The responder with other keys cannot even take the phone's message.
    expect(await responder.receive(message)).toBeNull();
    const real = new PairingResponder(await pairingKeys(link.secret), host, "Mac", [ORIGIN]);
    const request = await real.receive(message);
    const tampered = { ...request!.reply, name: "Other" };
    await expect(initiator.receive(tampered)).rejects.toThrow(/did not match/);
  });

  it("refuses a credential that is for another page, or without the person verified", async () => {
    const host = await makeHost();
    await expect(pairDevice(host, {}, "https://evil.example")).rejects.toThrow();
    const link = generatePairingLink(await hostFingerprint(host));
    const keys = await pairingKeys(link.secret);
    const unverified = new SoftwareAuthenticator({ skipUserVerification: true });
    const { vault, registration, hardwareVault } = await Vault.create({ authenticator: unverified, origin: ORIGIN, name: "Phone" });
    const { message } = await PairingInitiator.begin(link, {
      name: "Phone",
      es: vault.record.es,
      cid: vault.record.credentialId,
      pq: vault.record.pq,
      authData: registration.authData,
      clientData: registration.clientData,
      hardwareVault,
    });
    const responder = new PairingResponder(keys, host, "Mac", [ORIGIN]);
    await expect(responder.receive(message)).rejects.toThrow(/not verified/);
  });

  it("refuses a pairing whose announced ES256 key does not match the COSE key inside authData", async () => {
    const { host, link, keys, hello } = await begin();
    const rogue = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const rogueSpki = new Uint8Array(await crypto.subtle.exportKey("spki", rogue.publicKey)) as Uint8Array<ArrayBuffer>;
    const { message } = await PairingInitiator.begin(link, { ...hello, es: rogueSpki });
    const responder = new PairingResponder(keys, host, "Mac", [ORIGIN]);
    await expect(responder.receive(message)).rejects.toThrow(/does not match authenticator data/);
  });
});

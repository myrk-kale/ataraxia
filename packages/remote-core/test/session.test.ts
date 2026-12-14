import { describe, expect, it } from "vitest";
import { b64u, text, utf8 } from "../src/bytes";
import { CHANNEL, SecureChannel } from "../src/channel";
import { CTX_DEVICE, SessionInitiator, answerHello, type HelloAck } from "../src/handshake";
import { dsaGenerate, dsaSign } from "../src/pq";
import { ORIGIN, connect, makeHost, pairDevice } from "./helpers";

async function setup() {
  const host = await makeHost();
  const paired = await pairDevice(host);
  return { host, ...paired };
}

async function hello(host: Awaited<ReturnType<typeof makeHost>>, device: { id: string }, vault: { assert: (c: Uint8Array) => Promise<never> } | null) {
  const prepared = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
  const assertion = vault ? await vault.assert(prepared.challenge) : null;
  return prepared.attach(assertion);
}

describe("a session", () => {
  it("gives both ends the same keys, and the channel carries a message each way", async () => {
    const { host, device, vault } = await setup();
    const { clientKeys, hostKeys, asserted } = await connect(host, device, vault);
    expect(asserted).toBe(true);
    expect(clientKeys.id).toBe(hostKeys.id);
    const phone = new SecureChannel(CHANNEL.app, clientKeys.app.send, clientKeys.app.recv);
    const computer = new SecureChannel(CHANNEL.app, hostKeys.app.send, hostKeys.app.recv);
    const [frame] = await phone.encode(utf8("hello computer"));
    expect(text((await computer.decode(frame!))!)).toBe("hello computer");
    const [back] = await computer.encode(utf8("hello phone"));
    expect(text((await phone.decode(back!))!)).toBe("hello phone");
    await expect(computer.decode(frame!)).rejects.toThrow(/replayed/);
  });

  it("makes new keys every time", async () => {
    const { host, device, vault } = await setup();
    const a = await connect(host, device, vault);
    const b = await connect(host, device, vault);
    expect(a.clientKeys.id).not.toBe(b.clientKeys.id);
  });

  it("lets a phone reconnect without its person while the computer says the window is open, and asks otherwise", async () => {
    const { host, device, vault } = await setup();
    const quick = await connect(host, device, vault, { assert: false, requireAssertion: false });
    expect(quick.asserted).toBe(false);
    await expect(connect(host, device, vault, { assert: false, requireAssertion: true })).rejects.toThrow(/confirm/);
  });

  it("does not answer a device it does not know", async () => {
    const { host, device } = await setup();
    const { message } = await hello(host, { id: "someone-else" }, null);
    const answer = await answerHello(message, host, (id) => (id === device.id ? device : null), [ORIGIN]);
    expect(answer).toEqual({ k: "no", reason: "unknown-device" });
  });

  it("is refused by the phone when the computer's classical signature is wrong", async () => {
    const { host, device, vault } = await setup();
    const { initiator, message } = await hello(host, device, vault as never);
    const answer = await answerHello(message, host, () => device, [ORIGIN]);
    if ("k" in answer) {
      throw new Error("refused");
    }
    const broken: HelloAck = { ...answer.ack, se: b64u(new Uint8Array(64)) };
    await expect(initiator.receive(broken)).rejects.toThrow(/did not match/);
  });

  it("is refused by the phone when the computer's post-quantum signature is wrong", async () => {
    const { host, device, vault } = await setup();
    const { initiator, message } = await hello(host, device, vault as never);
    const answer = await answerHello(message, host, () => device, [ORIGIN]);
    if ("k" in answer) {
      throw new Error("refused");
    }
    const forged = b64u(dsaSign(dsaGenerate().secretKey, utf8("x"), utf8("y")));
    await expect(initiator.receive({ ...answer.ack, sp: forged })).rejects.toThrow(/did not match/);
  });

  it("is refused by the phone when another computer answers", async () => {
    const { host, device, vault } = await setup();
    const impostor = await makeHost();
    const { initiator, message } = await hello(host, device, vault as never);
    const answer = await answerHello(message, impostor, () => device, [ORIGIN]);
    if ("k" in answer) {
      throw new Error("refused");
    }
    await expect(initiator.receive(answer.ack)).rejects.toThrow(/did not match/);
  });

  async function halfway() {
    const { host, device, vault } = await setup();
    const { initiator, message } = await hello(host, device, vault as never);
    const answer = await answerHello(message, host, () => device, [ORIGIN]);
    if ("k" in answer) {
      throw new Error("refused");
    }
    const step = await initiator.receive(answer.ack);
    return { host, device, vault, answer, step, message };
  }

  it("is refused by the computer when the post-quantum signature is wrong", async () => {
    const { answer, step } = await halfway();
    const done = step.finish({ pq: dsaSign(dsaGenerate().secretKey, step.pqMessage, CTX_DEVICE) });
    await expect(answer.pending.finish(done.message)).rejects.toThrow(/post-quantum/);
  });

  it("is refused by the computer when the post-quantum signature is for another purpose", async () => {
    const { vault, answer, step } = await halfway();
    const pq = await vault.signPq(step.pqMessage, utf8("another purpose"));
    await expect(answer.pending.finish(step.finish({ pq }).message)).rejects.toThrow(/post-quantum/);
  });

  it("is refused by the computer when the hello's assertion answers something else", async () => {
    const { host, device, vault } = await setup();
    const prepared = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
    const assertion = await vault.assert(new Uint8Array(32));
    const { message } = prepared.attach(assertion);
    expect(await answerHello(message, host, () => device, [ORIGIN])).toEqual({ k: "no", reason: "bad-signature" });
  });

  it("is refused by the computer when the hello was changed after the assertion", async () => {
    const { host, device, vault } = await setup();
    const prepared = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
    const { message } = prepared.attach(await vault.assert(prepared.challenge));
    const other = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
    const swapped = { ...message, ek: other.attach(null).message.ek };
    expect(await answerHello(swapped, host, () => device, [ORIGIN])).toEqual({ k: "no", reason: "bad-signature" });
  });

  it("is refused by the computer when the person was not verified", async () => {
    const host = await makeHost();
    const paired = await pairDevice(host);
    const prepared = await SessionInitiator.prepare({ id: paired.device.id }, { ec: host.ec, pq: host.pq });
    // The same passkey, answering without the person.
    const unverified = Object.assign(Object.create(Object.getPrototypeOf(paired.authenticator)), paired.authenticator, {
      options: { skipUserVerification: true },
    });
    const got = await unverified.get({ origin: ORIGIN, credentialId: paired.device.cid, challenge: prepared.challenge, prfSalt: new Uint8Array(32) });
    const { message } = prepared.attach({ authData: got.authData, clientData: got.clientData, signature: got.signature });
    expect(await answerHello(message, host, () => paired.device, [ORIGIN])).toEqual({ k: "no", reason: "bad-signature" });
  });

  it("is refused by the computer when the passkey is from another page", async () => {
    const { host, device, vault, authenticator } = await setup();
    authenticator.overrideOrigin = "https://evil.example";
    const prepared = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
    const { message } = prepared.attach(await vault.assert(prepared.challenge));
    expect(await answerHello(message, host, () => device, [ORIGIN])).toEqual({ k: "no", reason: "bad-signature" });
  });

  it("is refused by the computer when the phone is not the one that was paired", async () => {
    const host = await makeHost();
    const real = await pairDevice(host);
    const other = await pairDevice(host);
    const prepared = await SessionInitiator.prepare({ id: real.device.id }, { ec: host.ec, pq: host.pq });
    // The other phone's passkey, claiming to be the first.
    const { message } = prepared.attach(await other.vault.assert(prepared.challenge));
    expect(await answerHello(message, host, () => real.device, [ORIGIN])).toEqual({ k: "no", reason: "bad-signature" });
    // And without a passkey but with the other phone's ML-DSA key, the final signature fails.
    const bare = await hello(host, real.device, null);
    const answer = await answerHello(bare.message, host, () => real.device, [ORIGIN], false);
    if ("k" in answer) {
      throw new Error("refused");
    }
    const step = await bare.initiator.receive(answer.ack);
    const pq = await other.vault.signPq(step.pqMessage, CTX_DEVICE);
    await expect(answer.pending.finish(step.finish({ pq }).message)).rejects.toThrow(/post-quantum/);
  });

  it("cannot be finished with the answer of another handshake", async () => {
    const { host, device, vault } = await setup();
    const first = await connect(host, device, vault);
    const { initiator, message } = await hello(host, device, vault as never);
    const answer = await answerHello(message, host, () => device, [ORIGIN]);
    if ("k" in answer) {
      throw new Error("refused");
    }
    await initiator.receive(answer.ack);
    await expect(answer.pending.finish(first.finish)).rejects.toThrow();
  });

  it("refuses a malformed hello without work", async () => {
    const { host, device } = await setup();
    const { message } = await hello(host, device, null);
    expect(await answerHello({ ...message, x: "AAAA" }, host, () => device, [ORIGIN], false)).toEqual({ k: "no", reason: "malformed" });
    expect(await answerHello({ ...message, v: 9 }, host, () => device, [ORIGIN], false)).toEqual({ k: "no", reason: "malformed" });
  });

  it("refuses a replayed hello challenge before signing", async () => {
    const { host, device, vault } = await setup();
    const { message } = await hello(host, device, vault as never);
    const seen = new Set<string>();
    const first = await answerHello(message, host, () => device, [ORIGIN], true, (id) => seen.has(id));
    expect("pending" in first).toBe(true);
    if ("pending" in first) {
      seen.add(first.pending.challengeId);
    }
    const replay = await answerHello(message, host, () => device, [ORIGIN], true, (id) => seen.has(id));
    expect(replay).toEqual({ k: "no", reason: "bad-signature" });
  });

  it("refuses a passkey assertion whose signCount moved backwards", async () => {
    const { host, device, vault, authenticator } = await setup();
    const first = await hello(host, device, vault as never);
    const a1 = await answerHello(first.message, host, () => device, [ORIGIN], true);
    expect("pending" in a1).toBe(true);
    if ("pending" in a1) {
      device.signCount = a1.pending.signCount;
    }
    // Roll back the software authenticator counter to simulate a cloned token.
    authenticator.counter = 0;
    const second = await hello(host, device, vault as never);
    expect(await answerHello(second.message, host, () => device, [ORIGIN], true)).toEqual({ k: "no", reason: "bad-signature" });
  });
});

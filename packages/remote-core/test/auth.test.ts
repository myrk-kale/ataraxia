import { describe, expect, it } from "vitest";
import { RequestAuthor, RequestChecker, levelOf, type Auth } from "../src/auth";
import { b64u, utf8 } from "../src/bytes";
import { CTX_REQUEST } from "../src/handshake";
import { dsaGenerate, dsaSign } from "../src/pq";
import { ORIGIN, connect, makeHost, pairDevice } from "./helpers";

async function setup(maxLevel: 0 | 1 | 2 = 2) {
  const host = await makeHost();
  const paired = await pairDevice(host);
  paired.device.maxLevel = maxLevel;
  const { clientKeys } = await connect(host, paired.device, paired.vault);
  const author = new RequestAuthor({
    sessionId: clientKeys.id,
    signPq: (message) => paired.vault.signPq(message, CTX_REQUEST),
    assert: (challenge) => paired.vault.assert(challenge),
  });
  const checker = new RequestChecker(clientKeys.id, () => paired.device, [ORIGIN]);
  return { ...paired, author, checker, sessionId: clientKeys.id };
}

describe("levels", () => {
  it("reads need nothing, writes need a signature, allowing needs the person", () => {
    expect(levelOf("chat.open", "{}")).toBe(0);
    expect(levelOf("overview", "null")).toBe(0);
    expect(levelOf("chat.prompt", "{}")).toBe(1);
    expect(levelOf("chat.cancel", "{}")).toBe(1);
    expect(levelOf("chat.permission", JSON.stringify({ allow: false }))).toBe(1);
    expect(levelOf("chat.permission", JSON.stringify({ allow: true }))).toBe(2);
    expect(levelOf("chat.permission", "not json")).toBe(2);
    expect(levelOf("chat.create", "{}")).toBe(2);
    expect(levelOf("something.new", "{}")).toBe(2);
    expect(levelOf("chat.work", "{}")).toBe(0);
    expect(levelOf("chat.planDiff", "{}")).toBe(0);
    expect(levelOf("chat.setMode", "{}")).toBe(1);
    expect(levelOf("chat.approvePlan", "{}")).toBe(1);
  });
});

describe("requests", () => {
  it("lets a read through without a proof", async () => {
    const { author, checker } = await setup();
    const auth = await author.prove("chat.open", "{}");
    expect(auth).toBeUndefined();
    await expect(checker.check("chat.open", "{}", auth)).resolves.toBeUndefined();
  });

  it("lets a signed write through, and refuses it unsigned", async () => {
    const { author, checker } = await setup();
    const params = JSON.stringify({ sessionId: "s", text: "hi" });
    const auth = await author.prove("chat.prompt", params);
    expect(auth?.sp).toBeDefined();
    expect(auth?.ad).toBeUndefined();
    await expect(checker.check("chat.prompt", params, auth)).resolves.toBeUndefined();
    await expect(checker.check("chat.prompt", params, undefined)).rejects.toThrow(/not signed/);
  });

  it("does not take the same request twice, or an older one", async () => {
    const { author, checker } = await setup();
    const one = JSON.stringify({ text: "one" });
    const two = JSON.stringify({ text: "two" });
    const first = await author.prove("chat.prompt", one);
    const second = await author.prove("chat.prompt", two);
    await checker.check("chat.prompt", two, second);
    await expect(checker.check("chat.prompt", two, second)).rejects.toThrow(/not signed/);
    await expect(checker.check("chat.prompt", one, first)).rejects.toThrow(/not signed/);
  });

  it("does not take a request whose parameters or method were changed", async () => {
    const { author, checker } = await setup();
    const params = JSON.stringify({ text: "hi" });
    const auth = await author.prove("chat.prompt", params);
    await expect(checker.check("chat.prompt", JSON.stringify({ text: "rm -rf /" }), auth)).rejects.toThrow(/signature/);
    await expect(checker.check("chat.queue", params, auth)).rejects.toThrow(/signature/);
  });

  it("does not take a signature made for another session", async () => {
    const { author, device, sessionId } = await setup();
    const params = "{}";
    const auth = await author.prove("chat.cancel", params);
    const elsewhere = new RequestChecker(`${sessionId}x`, () => device, [ORIGIN]);
    await expect(elsewhere.check("chat.cancel", params, auth)).rejects.toThrow(/signature/);
  });

  it("does not take a signature from another key", async () => {
    const { checker, sessionId } = await setup();
    const forged: Auth = { n: 1, sp: b64u(dsaSign(dsaGenerate().secretKey, utf8(sessionId), CTX_REQUEST)) };
    await expect(checker.check("chat.cancel", "{}", forged)).rejects.toThrow(/signature/);
  });

  it("asks for the person's confirmation to allow something, and checks it is for this request", async () => {
    const { author, checker, authenticator } = await setup();
    const uses: string[] = [];
    const get = authenticator.get.bind(authenticator);
    authenticator.get = async (o) => {
      uses.push("get");
      return get(o);
    };
    const params = JSON.stringify({ sessionId: "s", requestId: "r", allow: true });
    const auth = await author.prove("chat.permission", params);
    expect(uses).toHaveLength(1);
    expect(auth?.ad).toBeDefined();
    await expect(checker.check("chat.permission", params, auth)).resolves.toBeUndefined();
  });

  it("refuses an allow without the confirmation, or with a confirmation for another request", async () => {
    const { author, checker, vault, sessionId } = await setup();
    const params = JSON.stringify({ allow: true, requestId: "r" });
    const full = await author.prove("chat.permission", params);
    await expect(checker.check("chat.permission", params, { n: full!.n, sp: full!.sp })).rejects.toThrow(/face or fingerprint/);
    const other = await author.prove("chat.permission", JSON.stringify({ allow: true, requestId: "other" }));
    await expect(
      checker.check("chat.permission", params, { ...full!, ad: other!.ad, cd: other!.cd, se: other!.se, n: full!.n }),
    ).rejects.toThrow();
    expect(sessionId).toBeDefined();
    expect(vault).toBeDefined();
  });

  it("holds a phone to the ceiling the computer set", async () => {
    const readOnly = await setup(0);
    const params = JSON.stringify({ text: "hi" });
    const auth = await readOnly.author.prove("chat.prompt", params);
    await expect(readOnly.checker.check("chat.prompt", params, auth)).rejects.toThrow(/only read/);
    const messages = await setup(1);
    const allow = JSON.stringify({ allow: true });
    const permit = await messages.author.prove("chat.permission", allow);
    await expect(messages.checker.check("chat.permission", allow, permit)).rejects.toThrow(/may not do that/);
    await expect(messages.checker.check("chat.open", "{}", undefined)).resolves.toBeUndefined();
  });

  it("stops a phone that was removed", async () => {
    const { author, sessionId, device } = await setup();
    let current: typeof device | null = device;
    const checker = new RequestChecker(sessionId, () => current, [ORIGIN]);
    const auth = await author.prove("chat.cancel", "{}");
    current = null;
    await expect(checker.check("chat.cancel", "{}", auth)).rejects.toThrow(/removed/);
  });
});

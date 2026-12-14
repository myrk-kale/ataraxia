import { describe, expect, it } from "vitest";
import { utf8 } from "../src/bytes";
import { dsaVerify } from "../src/pq";
import { SoftwareAuthenticator } from "../src/testing";
import { Vault } from "../src/vault";

const ORIGIN = "https://remote.test";

describe("the phone's vault", () => {
  it("keeps the key out of what it stores, and gives it back only through the passkey", async () => {
    const authenticator = new SoftwareAuthenticator();
    const { vault, hardwareVault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone" });
    expect(hardwareVault).toBe(true);
    expect(vault.record.wrap.kind).toBe("prf");
    expect(JSON.stringify(vault.record.wrap)).not.toContain("secretKey");
    vault.lock();
    expect(vault.unlocked).toBe(false);
    const reopened = Vault.load(vault.record, { authenticator, origin: ORIGIN });
    expect(reopened.unlocked).toBe(false);
    const signature = await reopened.signPq(utf8("hello"), utf8("ctx"));
    expect(reopened.unlocked).toBe(true);
    expect(dsaVerify(vault.record.pq, utf8("hello"), signature, utf8("ctx"))).toBe(true);
  });

  it("asks the person once to unlock, however many signatures follow", async () => {
    const uses: string[] = [];
    const authenticator = new SoftwareAuthenticator({ onUse: (what) => uses.push(what) });
    const { vault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone" });
    vault.lock();
    uses.length = 0;
    await Promise.all([vault.signPq(utf8("a"), utf8("c")), vault.signPq(utf8("b"), utf8("c"))]);
    await vault.signPq(utf8("c"), utf8("c"));
    expect(uses).toEqual(["get"]);
  });

  it("cannot be opened by another passkey", async () => {
    const authenticator = new SoftwareAuthenticator();
    const { vault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone" });
    vault.lock();
    const stolen = Vault.load(vault.record, { authenticator: new SoftwareAuthenticator(), origin: ORIGIN });
    await expect(stolen.signPq(utf8("x"), utf8("y"))).rejects.toThrow();
  });

  it("erases the key when it has not been used for a while", async () => {
    const authenticator = new SoftwareAuthenticator();
    const { vault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone", idleMs: 20 });
    expect(vault.unlocked).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(vault.unlocked).toBe(false);
  });

  it("falls back to a key that cannot be read out when the passkey has no PRF, and says so", async () => {
    const authenticator = new SoftwareAuthenticator({ prf: false });
    const { vault, hardwareVault } = await Vault.create({ authenticator, origin: ORIGIN, name: "Phone" });
    expect(hardwareVault).toBe(false);
    expect(vault.record.wrap.kind).toBe("software");
    vault.lock();
    expect(dsaVerify(vault.record.pq, utf8("m"), await vault.signPq(utf8("m"), utf8("c")), utf8("c"))).toBe(true);
  });
});

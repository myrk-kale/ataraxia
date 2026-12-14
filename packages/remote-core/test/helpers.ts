import { b64u } from "../src/bytes";
import { generateIdentity } from "../src/crypto";
import {
  CTX_DEVICE,
  PairingInitiator,
  PairingResponder,
  SessionInitiator,
  answerHello,
  generatePairingLink,
  hostFingerprint,
  pairingKeys,
  type DeviceRecord,
  type HostSecrets,
} from "../src/handshake";
import { dsaGenerate } from "../src/pq";
import { SoftwareAuthenticator, type SoftwareOptions } from "../src/testing";
import { Vault } from "../src/vault";

export const ORIGIN = "https://remote.test";

export async function makeHost(): Promise<HostSecrets> {
  const identity = await generateIdentity();
  const pq = dsaGenerate();
  return { ec: identity.spki, pq: pq.publicKey, identity, pqSecret: pq.secretKey };
}

export async function pairDevice(host: HostSecrets, options: SoftwareOptions = {}, origin = ORIGIN) {
  const authenticator = new SoftwareAuthenticator(options);
  const link = generatePairingLink(await hostFingerprint(host));
  const keys = await pairingKeys(link.secret);
  const { vault, registration, hardwareVault } = await Vault.create({ authenticator, origin, name: "Test phone" });
  const { initiator, message } = await PairingInitiator.begin(link, {
    name: "Test phone",
    es: vault.record.es,
    cid: vault.record.credentialId,
    pq: vault.record.pq,
    authData: registration.authData,
    clientData: registration.clientData,
    hardwareVault,
  });
  const responder = new PairingResponder(keys, host, "My Mac", [ORIGIN]);
  const request = await responder.receive(message);
  if (!request) {
    throw new Error("the responder refused");
  }
  const session = await initiator.receive(request.reply);
  const answer = await request.approve("device-1", "d-room-1");
  const paired = await session.open(answer);
  if (!paired) {
    throw new Error("not paired");
  }
  const device: DeviceRecord = {
    id: paired.deviceId,
    name: request.device.name,
    es: request.device.es,
    cid: request.device.cid,
    pq: request.device.pq,
    hardwareVault: request.device.hardwareVault,
    syncedPasskey: request.device.syncedPasskey,
    room: paired.room,
    pairedAt: Date.now(),
    lastSeenAt: null,
    maxLevel: 2,
  };
  return { authenticator, vault, device, paired, request, sas: session.sas, link, b64u };
}

export async function connect(
  host: HostSecrets,
  device: DeviceRecord,
  vault: Vault,
  options: { origins?: string[]; assert?: boolean; requireAssertion?: boolean } = {},
) {
  const { origins = [ORIGIN], assert = true, requireAssertion = true } = options;
  const prepared = await SessionInitiator.prepare({ id: device.id }, { ec: host.ec, pq: host.pq });
  const assertion = assert ? await vault.assert(prepared.challenge) : null;
  const { initiator, message } = prepared.attach(assertion);
  const answer = await answerHello(message, host, (id) => (id === device.id ? device : null), origins, requireAssertion);
  if ("k" in answer) {
    throw new Error(`refused: ${answer.reason}`);
  }
  const step = await initiator.receive(answer.ack);
  const pq = await vault.signPq(step.pqMessage, CTX_DEVICE);
  const done = step.finish({ pq });
  const hostSide = await answer.pending.finish(done.message);
  const clientKeys = await done.accept(hostSide.confirm);
  return { clientKeys, hostKeys: hostSide.keys, message, ack: answer.ack, finish: done.message, asserted: answer.pending.asserted };
}

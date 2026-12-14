/**
 * Bridges the remote host service to the Rust-owned key vault (`src-tauri/.../remote_keys`).
 * Private keys (ECDSA P-256, ML-DSA-65 seed, and the signaling room HMAC secret) never enter
 * TypeScript or browser storage; only public keys, domain-separated handshake signatures, room
 * tokens, and the paired-device registry cross the Tauri IPC boundary.
 */

import { invoke } from "@tauri-apps/api/core";
import { b64u, fromB64u, type DeviceRecord, type DeviceRegistryState, type HostVault, type KeyStorage } from "@ataraxia/remote-core";

type RustPublicKeys = {
  ec: string;
  pq: string;
  storage: KeyStorage;
};

type RustSignatures = {
  se: string;
  sp: string;
};

type RustStoredDevice = {
  id: string;
  name: string;
  es: string;
  cid: string;
  pq: string;
  hardwareVault: boolean;
  syncedPasskey: boolean;
  room: string;
  pairedAt: number;
  lastSeenAt: number | null;
  maxLevel: 0 | 1 | 2;
  desktop?: boolean;
  signCount?: number | null;
};

type RustRegistry = {
  devices: RustStoredDevice[];
  revoked: { room: string; deviceId: string; at: number }[];
};

function toDeviceRecord(raw: RustStoredDevice): DeviceRecord {
  return {
    id: raw.id,
    name: raw.name,
    es: fromB64u(raw.es),
    cid: fromB64u(raw.cid),
    pq: fromB64u(raw.pq),
    hardwareVault: raw.hardwareVault,
    syncedPasskey: raw.syncedPasskey,
    room: raw.room,
    pairedAt: raw.pairedAt,
    lastSeenAt: raw.lastSeenAt,
    maxLevel: raw.maxLevel,
    desktop: raw.desktop === true,
    ...(typeof raw.signCount === "number" ? { signCount: raw.signCount } : {}),
  };
}

function toRustDevice(device: DeviceRecord): RustStoredDevice {
  return {
    id: device.id,
    name: device.name,
    es: b64u(device.es),
    cid: b64u(device.cid),
    pq: b64u(device.pq),
    hardwareVault: device.hardwareVault,
    syncedPasskey: device.syncedPasskey,
    room: device.room,
    pairedAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt,
    maxLevel: device.maxLevel,
    desktop: device.desktop === true,
    signCount: device.signCount ?? null,
  };
}

/** Removes the legacy webview IndexedDB key store from v0.43.0 now that keys live in Rust/Keychain. */
export function purgeLegacyBrowserKeys(): void {
  try {
    if (typeof indexedDB !== "undefined") {
      indexedDB.deleteDatabase("ataraxia-remote-host");
    }
  } catch {
    // Best-effort cleanup.
  }
}

export const rustHostVault: HostVault = {
  async publicKeys() {
    const keys = await invoke<RustPublicKeys>("remote_host_public");
    return {
      ec: fromB64u(keys.ec),
      pq: fromB64u(keys.pq),
      storage: keys.storage,
    };
  },

  async signHandshake(transcriptHash) {
    const sigs = await invoke<RustSignatures>("remote_host_sign_handshake", {
      transcriptHash: b64u(transcriptHash),
    });
    return {
      se: fromB64u(sigs.se),
      sp: fromB64u(sigs.sp),
    };
  },

  async roomToken(room) {
    return invoke<string>("remote_room_token", { room });
  },

  async loadRegistry(): Promise<DeviceRegistryState> {
    const reg = await invoke<RustRegistry>("remote_registry_load");
    return {
      devices: reg.devices.map(toDeviceRecord),
      revoked: reg.revoked,
    };
  },

  async saveRegistry(registry: DeviceRegistryState): Promise<void> {
    await invoke("remote_registry_save", {
      registry: {
        devices: registry.devices.map(toRustDevice),
        revoked: registry.revoked,
      } satisfies RustRegistry,
    });
  },
};

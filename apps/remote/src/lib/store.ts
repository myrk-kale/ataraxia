/**
 * What the phone keeps between visits, in IndexedDB: which computer it is paired with, and the
 * phone's key, sealed (see the vault in remote-core). Nothing in it is usable without the passkey
 * that the phone's hardware holds; where there is no passkey secret, the seal's key is a
 * non-extractable CryptoKey stored beside it.
 */

import type { ClientRecord, ClientStore } from "@ataraxia/remote-core";

const DB = "ataraxia-remote";
const STORE = "kv";
const KEY = "client";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

/** A record from an earlier version of the app (a different kind of key) is not one this version can use: pair again. */
function usable(value: unknown): value is ClientRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as { deviceName?: unknown; paired?: unknown; host?: unknown; identity?: unknown };
  return typeof record.deviceName === "string" && "paired" in record && !("identity" in record);
}

export const clientStore: ClientStore = {
  async load() {
    const value = await run("readonly", (store) => store.get(KEY));
    return usable(value) ? value : null;
  },
  async save(record) {
    await run("readwrite", (store) => store.put(record, KEY));
  },
};

/** Asks the browser to keep this storage even when the phone is short of space. */
export function keepStorage(): void {
  void navigator.storage?.persist?.();
}

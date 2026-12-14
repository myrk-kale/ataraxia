import type { HostRecord, HostStore } from "@ataraxia/remote-core";

const DB = "ataraxia-remote-host";
const STORE = "kv";
const KEY = "host";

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

/**
 * The computer's identity and the phones it has paired. The private key is a non-extractable
 * CryptoKey: the page can sign with it, nothing can read it back out.
 */
export const hostStore: HostStore = {
  async load() {
    return ((await run("readonly", (store) => store.get(KEY))) as HostRecord | undefined) ?? null;
  },
  async save(record) {
    await run("readwrite", (store) => store.put(record, KEY));
  },
};

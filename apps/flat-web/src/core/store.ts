/**
 * A small key-value store in IndexedDB. It only ever holds what the server holds or sends (encrypted
 * vault, wrapped keys, tokens, encrypted cards for undo) plus settings and device-local choices and checks.
 * Decrypted data and keys stay in memory.
 */
const DB_NAME = "flat-web";
const STORE = "kv";

export class KeyValueStore {
  private db: Promise<IDBDatabase> | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    return this.request<T | undefined>("readonly", (store) => store.get(key));
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.request("readwrite", (store) => store.put(value, key));
  }

  async delete(key: string): Promise<void> {
    await this.request("readwrite", (store) => store.delete(key));
  }

  /** A session and its first snapshot must belong to the same account even after a crash. */
  async saveAccount(session: unknown, vault: unknown, clearKey?: string): Promise<void> {
    await this.request("readwrite", (store) => {
      if (session == null) {
        if (clearKey) {
          store.delete(clearKey);
        }
        store.delete("session");
        return store.delete("vault");
      }
      store.put(session, "session");
      return store.put(vault, "vault");
    });
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error("The app's storage is blocked by another tab"));
    });
    return this.db;
  }

  private async request<T>(
    mode: IDBTransactionMode,
    make: (store: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = make(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error ?? req.error);
      tx.onabort = () => reject(tx.error ?? new Error("Storage write aborted"));
    });
  }
}

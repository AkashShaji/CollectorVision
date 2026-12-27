// IndexedDB storage for scans, card data, overrides and calibration labels.
// Each scan is its own row, so saving one card does not rewrite the list.

const DB_NAME = "playable-scanner";
const DB_VERSION = 1;
const STORES = { scans: "key", cards: "cardId", printings: "oracleId", overrides: "oracleId", labels: "oracleId", meta: "key" };

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const committed = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new Error("storage transaction aborted"));
});

export class Store {
  /** onError is called when something could not be saved. */
  static async open(onError) {
    const store = new Store(onError);
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(STORES)) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath });
        }
      };
      store.db = await done(request);
    } catch (error) {
      onError(error);
    }
    return store;
  }

  constructor(onError) {
    this.db = null;
    this.onError = onError;
    this.pending = [];
    this.flushing = null;
  }

  async loadAll() {
    const names = ["scans", "cards", "printings", "overrides", "labels"];
    if (!this.db) return {};
    try {
      const tx = this.db.transaction(names, "readonly");
      const lists = await Promise.all(names.map((name) => done(tx.objectStore(name).getAll())));
      return Object.fromEntries(names.map((name, i) => [name, lists[i]]));
    } catch (error) {
      this.onError(error);
      return {};
    }
  }

  async getMeta(key) {
    if (!this.db) return null;
    try {
      return (await done(this.db.transaction("meta").objectStore("meta").get(key)))?.value ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Queue a write: { store, put } | { store, delete } | { store, clear: true }.
   * Writes made in the same tick share one transaction and keep their order.
   */
  write(operation) {
    if (!this.db) return Promise.resolve(false);
    // Copy now: records are edited in place after this call.
    this.pending.push(operation.put ? { ...operation, put: structuredClone(operation.put) } : operation);
    this.flushing ??= Promise.resolve().then(() => this.#flush());
    return this.flushing;
  }

  async #flush() {
    const operations = this.pending;
    this.pending = [];
    this.flushing = null;
    try {
      const tx = this.db.transaction([...new Set(operations.map(({ store }) => store))], "readwrite");
      for (const operation of operations) {
        const target = tx.objectStore(operation.store);
        if (operation.clear) target.clear();
        else if (operation.put) target.put(operation.put);
        else target.delete(operation.delete);
      }
      await committed(tx);
      return true;
    } catch (error) {
      this.onError(error);
      return false;
    }
  }
}

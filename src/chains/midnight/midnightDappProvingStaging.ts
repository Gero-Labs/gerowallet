// Extension-only staging for a connected DApp's browser-proving jobs.
//
// The background (service worker) stages a DApp's key material and proof
// preimage here; a module Worker started by the offscreen document (same
// extension origin) takes it. The preimage carries private inputs, so:
// nothing here logs contents, `takeDappJob` reads and deletes in ONE
// transaction, and `sweepDappJobs` drops what nobody collected.
//
// Raw IndexedDB only (no Dexie, no chrome.*, no window, no app stores): it runs
// in a service worker, a document and a dedicated worker, and is bundled into
// a worker, so its imports stay empty. The schema is applied on every open.

const DB_NAME = 'gero-midnight-dapp-proving';
const STORE = 'jobs';
const ORIGIN_INDEX = 'origin';

export interface StagedDappJob {
  origin: string;
  preimage: Uint8Array;
  ir?: Uint8Array;
  proverKey?: Uint8Array;
  verifierKey?: Uint8Array;
  createdAt: number;
}

function ensureSchema(db: IDBDatabase, tx: IDBTransaction | null): void {
  if (!tx) return;
  const store = db.objectStoreNames.contains(STORE) ? tx.objectStore(STORE) : db.createObjectStore(STORE);
  if (!store.indexNames.contains(ORIGIN_INDEX)) store.createIndex(ORIGIN_INDEX, ORIGIN_INDEX);
}

function openAt(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB_NAME) : indexedDB.open(DB_NAME, version);
    req.onupgradeneeded = () => ensureSchema(req.result, req.transaction);
    req.onsuccess = () => {
      const db = req.result;
      // A later upgrade must never wait on a connection we left open.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('staging open failed'));
    // No onblocked handler: the request stays pending and completes once the
    // blocker closes, so it can never succeed with a connection nobody owns.
  });
}

function schemaComplete(db: IDBDatabase): boolean {
  if (!db.objectStoreNames.contains(STORE)) return false;
  const tx = db.transaction(STORE, 'readonly');
  const ok = tx.objectStore(STORE).indexNames.contains(ORIGIN_INDEX);
  tx.abort();
  return ok;
}

// The schema is checked on EVERY open: onupgradeneeded fires only on a version
// change, so a database that exists without the store or the index is
// upgraded to the next version here.
async function openDb(): Promise<IDBDatabase> {
  const db = await openAt();
  if (schemaComplete(db)) return db;
  const next = db.version + 1;
  db.close();
  return openAt(next);
}

// Runs `work` in one readwrite transaction and resolves with its result once
// the transaction has committed.
async function withStore<T>(work: (store: IDBObjectStore, done: (v: T) => void) => void): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('staging transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('staging transaction aborted'));
      work(tx.objectStore(STORE), (v) => { result = v; });
    });
  } finally {
    db.close();
  }
}

function newJobId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let out = '';
  for (const x of b) out += x.toString(16).padStart(2, '0');
  return out;
}

export async function stageDappJob(job: Omit<StagedDappJob, 'createdAt'>, now: number = Date.now()): Promise<string> {
  const id = newJobId();
  const row: StagedDappJob = { ...job, createdAt: now };
  await withStore<void>((store) => { store.put(row, id); });
  return id;
}

export function takeDappJob(jobId: string): Promise<StagedDappJob | undefined> {
  return withStore<StagedDappJob | undefined>((store, done) => {
    const get = store.get(jobId);
    get.onsuccess = () => {
      done(get.result as StagedDappJob | undefined);
      if (get.result !== undefined) store.delete(jobId);
    };
  });
}

export function deleteDappJob(jobId: string): Promise<void> {
  return withStore<void>((store) => { store.delete(jobId); });
}

export function deleteDappJobsForOrigin(origin: string): Promise<number> {
  return withStore<number>((store, done) => {
    let count = 0;
    done(0);
    const cur = store.index(ORIGIN_INDEX).openKeyCursor(IDBKeyRange.only(origin));
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return;
      store.delete(c.primaryKey);
      count += 1;
      done(count);
      c.continue();
    };
  });
}

export function sweepDappJobs(maxAgeMs: number, now: number = Date.now()): Promise<number> {
  const cutoff = now - maxAgeMs;
  return withStore<number>((store, done) => {
    let count = 0;
    done(0);
    const cur = store.openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return;
      if ((c.value as StagedDappJob).createdAt < cutoff) {
        c.delete();
        count += 1;
        done(count);
      }
      c.continue();
    };
  });
}

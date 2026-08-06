/**
 * IndexedDB wrapper for job-derived data that the user owns locally.
 *
 * Why this exists:
 *   Summaries, Q&A history, and suggested questions are now persisted in the
 *   user's browser (IndexedDB) instead of the server. The server no longer
 *   sees these fields — it only owns the job lifecycle (status, transcript
 *   fetch, file ops). That keeps the user's actual content on their device
 *   and drops the server's storage surface.
 *
 * Schema:
 *   DB     `get_transcript` v1
 *   Store  `jobs` keyed by `id`
 *   Index  `createdAt` on `jobs` (for "list newest first")
 *
 * Testability:
 *   Every public function takes an optional `idbFactory` parameter so tests
 *   can inject a Map-backed fake (see `test/db.test.js`). Defaults to
 *   `globalThis.indexedDB` in the browser.
 *
 * Concurrency:
 *   Each patch method does a single read-modify-write transaction. The
 *   write transaction upgrades to `readwrite` and stores the merged object.
 *   In a real IDB, the upgradeneeded event is the only place the object
 *   store can be created; this wrapper handles that on first open.
 */

const DB_NAME = 'get_transcript';
const DB_VERSION = 1;
const STORE = 'jobs';

let _dbPromise = null;

/**
 * Open the DB. First call upgrades to v1 and creates the `jobs` store +
 * `createdAt` index. Subsequent calls reuse the cached promise.
 */
export function openDB(idbFactory = globalThis.indexedDB) {
  if (!idbFactory) {
    return Promise.reject(new Error('No IDBFactory available'));
  }
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = idbFactory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB open failed'));
  });
  return _dbPromise;
}

/**
 * Reset the cached DB promise. Used by tests when they swap factories.
 * Not exported in the user-facing API — only consumed via the explicit
 * `idbFactory` parameter on every function.
 */
export function _reset(idbFactory) {
  _dbPromise = null;
  if (idbFactory) {
    return openDB(idbFactory);
  }
  return Promise.resolve();
}

function tx(db, mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB request failed'));
  });
}

/**
 * Run a callback inside a `readwrite` transaction, awaiting its completion.
 * The callback receives the object store and can issue multiple requests
 * (get/put/delete) — they're all queued on the same transaction so the
 * entire read-modify-write is atomic. The returned Promise resolves on the
 * transaction's `oncomplete` so the next caller can't sneak in before the
 * commit lands.
 */
function runTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let settled = false;
    let result;
    Promise.resolve()
      .then(() => fn(store))
      .then((r) => { result = r; })
      .catch((err) => {
        if (settled) return;
        settled = true;
        reject(err);
        try { t.abort(); } catch {}
      });
    t.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    t.onerror = () => {
      if (settled) return;
      settled = true;
      reject(t.error || new Error('IDB tx failed'));
    };
    t.onabort = () => {
      if (settled) return;
      settled = true;
      reject(t.error || new Error('IDB tx aborted'));
    };
  });
}

export async function getJob(id, idbFactory) {
  const db = await openDB(idbFactory);
  return reqToPromise(tx(db, 'readonly').get(id));
}

export async function putJob(job, idbFactory) {
  const db = await openDB(idbFactory);
  await reqToPromise(tx(db, 'readwrite').put(job));
  return job;
}

export async function deleteJob(id, idbFactory) {
  const db = await openDB(idbFactory);
  await reqToPromise(tx(db, 'readwrite').delete(id));
  return true;
}

export async function listJobs(idbFactory) {
  const db = await openDB(idbFactory);
  const all = await reqToPromise(tx(db, 'readonly').getAll());
  // Newest first; missing createdAt (legacy) sorts to the end.
  return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/**
 * Merge a partial patch into the existing job record (read-modify-write).
 * Creates the record if it doesn't exist yet. Returns the merged record.
 *
 * The get + put run inside one transaction (via `runTx`) so the merge is
 * atomic. Splitting them across separate transactions would risk a race
 * where another tab writes after our get but before our put, losing data.
 */
async function patchJob(id, patch, idbFactory) {
  const db = await openDB(idbFactory);
  return runTx(db, 'readwrite', async (store) => {
    const existing = await reqToPromise(store.get(id));
    const merged = { ...(existing || { id }), ...patch };
    await reqToPromise(store.put(merged));
    return merged;
  });
}

export function patchJobSummary(id, { summary, summaryModel, summaryPrompt, summarizedAt, summaryError }, idbFactory) {
  return patchJob(id, {
    summary,
    summaryModel,
    summaryPrompt,
    summarizedAt,
    summaryError,
  }, idbFactory);
}

export function patchJobQa(id, { qaHistory }, idbFactory) {
  return patchJob(id, { qaHistory }, idbFactory);
}

export function patchJobSuggested(id, { suggestedQuestions }, idbFactory) {
  return patchJob(id, { suggestedQuestions }, idbFactory);
}

/**
 * Remove a list of fields from the stored job record (atomic get + put).
 * Returns the cleaned record, or null if no record was stored.
 */
export async function cleanJob(id, fields, idbFactory) {
  const db = await openDB(idbFactory);
  return runTx(db, 'readwrite', async (store) => {
    const existing = await reqToPromise(store.get(id));
    if (!existing) return null;
    const cleaned = { ...existing };
    for (const k of fields) delete cleaned[k];
    await reqToPromise(store.put(cleaned));
    return cleaned;
  });
}

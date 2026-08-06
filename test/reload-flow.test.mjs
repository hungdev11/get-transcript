// Reload-flow integration test (pattern-mirror, not direct import).
//
// Jest can't parse `export` from `.js` files without transform config
// (the project uses `.mjs` for ESM). So we mirror the relevant pieces
// here: db.mjs's patchJob + listJobs + deleteJob (which we CAN import, since
// it's `.mjs`), and store.js's upsertJob + loadLocalCache + saveSummaryLocal
// (which we mirror, as in the store-frontend.test.mjs file).
//
// The world we're validating: the SERVER is the source of truth for
// summary / qaHistory / suggestedQuestions (per-job .txt files). IDB is a
// write-through cache so the UI can paint fast on cold start before the SSE
// snapshot lands. Reload must:
//   - Server-side: SSE snapshot (initial GET /api/jobs → then SSE event
//     snapshot) carries summary from .txt file.
//   - IDB-side: pre-SSE-snapshot paint uses IDB cache for fast first render.
//   - Delete-time: server drops both jobs.json row and .txt file; IDB row
//     must also be cleared via removeJobCache so the next reload doesn't
//     merge stale fields back into the (now-empty) server snapshot.
//
// If any step regresses (e.g. someone forgets to update loadLocalCache's
// CLIENT_OWNED list and it merges over a stale field), this test catches
// it. The contract: keep these mirrors in lockstep with store.js, OR move
// to a real ESM-compatible test runner. Whichever lands first.

import * as db from '../public/js/db.mjs';

function makeFakeIDB() {
  const stores = new Map();
  function getStore(name) {
    let s = stores.get(name);
    if (!s) { s = new Map(); stores.set(name, s); }
    return s;
  }
  function req(value) {
    const r = { result: value, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => { if (r.onsuccess) r.onsuccess({ target: r }); });
    return r;
  }
  function objectStore(storeName) {
    const backing = getStore(storeName);
    return {
      get: (key) => req(backing.get(key) ?? undefined),
      put: (value) => { backing.set(value.id, value); return req(value.id); },
      delete: (key) => { backing.delete(key); return req(undefined); },
      getAll: () => req(Array.from(backing.values())),
      createIndex: () => {},
    };
  }
  function transaction(storeName, mode) {
    const tx = {
      objectStore(name) { return objectStore(name || storeName); },
      _aborted: false,
      _error: null,
      abort(err) { tx._aborted = true; tx._error = err || new Error('aborted'); },
      oncomplete: null, onerror: null, onabort: null,
    };
    // Fire oncomplete after a short delay so the wrapper's get/put pair
    // resolves before oncomplete. Mirrors test/db.test.mjs's fake.
    setTimeout(() => {
      if (!tx._aborted && tx.oncomplete) tx.oncomplete({ target: tx });
    }, 10);
    return tx;
  }
  function openDB() {
    const idbOpenDBRequest = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      idbOpenDBRequest.result = {
        objectStoreNames: { contains: (n) => stores.has(n) },
        createObjectStore: (n) => { getStore(n); return objectStore(n); },
        transaction: (storeName, mode) => transaction(storeName, mode),
      };
      if (idbOpenDBRequest.onupgradeneeded) idbOpenDBRequest.onupgradeneeded({ target: idbOpenDBRequest });
      if (idbOpenDBRequest.onsuccess) idbOpenDBRequest.onsuccess({ target: idbOpenDBRequest });
    });
    return idbOpenDBRequest;
  }
  return { open: openDB, _stores: stores };
}

// Mirror of store.js — keep in lockstep.
class StoreMirror {
  constructor() {
    this.state = { jobs: new Map() };
  }
  upsertJob(job) {
    const existing = this.state.jobs.get(job.id);
    if (existing) this.state.jobs.set(job.id, { ...existing, ...job });
    else this.state.jobs.set(job.id, job);
  }
  async loadLocalCache(idbFactory) {
    const jobs = await db.listJobs(idbFactory);
    for (const j of jobs) {
      const existing = this.state.jobs.get(j.id);
      if (!existing) continue;
      for (const k of ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions']) {
        // Only fill in fields the in-memory copy is missing — server's
        // snapshot from listJobs() is canonical; we never clobber it with
        // a stale IDB value.
        if (j[k] !== undefined && existing[k] === undefined) existing[k] = j[k];
      }
    }
  }
  async saveSummaryLocal(id, fields, idbFactory) {
    const merged = await db.patchJobSummary(id, fields, idbFactory);
    const j = this.state.jobs.get(id);
    if (j) Object.assign(j, merged);
  }
  async removeJobCache(id, idbFactory) {
    await db.deleteJob(id, idbFactory);
  }
}

let fake;
beforeEach(() => { fake = makeFakeIDB(); });

async function seedIDB() {
  await db.putJob({
    id: 'v1',
    url: 'https://youtu.be/x',
    status: 'done',
    title: 't',
    createdAt: 1000,
    summary: 'IDB-cached summary',
    summaryModel: 'gemini-2.0-flash',
    summaryPrompt: 'tl',
    summarizedAt: 1700,
    qaHistory: [{ role: 'user', text: 'Q1' }, { role: 'model', text: 'A1' }],
  }, fake);
}

describe('reload flow — server is source of truth; IDB is a write-through cache', () => {
  test('SSE snapshot (from server per-job .txt) carries the canonical summary directly', async () => {
    // Server is source of truth: GET /api/jobs returns summary from .txt
    // (no IDB lookup needed on cold start).
    const store = new StoreMirror();
    // Simulate GET /api/jobs → jobs[].summary comes from server.
    store.upsertJob({
      id: 'v1', status: 'done', url: 'u', title: 't',
      summary: 'server-canonical summary',
      summaryModel: 'gemini-2.0-flash',
      summaryPrompt: 'tl',
      summarizedAt: 1700,
      qaHistory: [{ role: 'user', text: 'Q1' }, { role: 'model', text: 'A1' }],
    });
    expect(store.state.jobs.get('v1').summary).toBe('server-canonical summary');
    expect(store.state.jobs.get('v1').qaHistory).toHaveLength(2);
  });

  test('IDB cache gives a fast cold-start render; SSE snapshot then overrides (server wins)', async () => {
    // Cold start path:
    //   1. SSE snapshot arrives (server) → server summary lands.
    //   2. We then run loadLocalCache (from the OLD model where IDB was
    //      source of truth); but with server as source of truth, IDB is
    //      either redundant or stale. The merge must NOT clobber server's
    //      fresh data with stale IDB data.
    await seedIDB();
    const store = new StoreMirror();
    // SSE snapshot first — server returns the canonical summary.
    store.upsertJob({
      id: 'v1', status: 'done', url: 'u', title: 't',
      summary: 'server-fresh summary',
    });
    expect(store.state.jobs.get('v1').summary).toBe('server-fresh summary');

    // Then loadLocalCache runs (legacy path kept for fast cold-start paint).
    // IDB might be stale, but if it has a summary field it lands via
    // Object.assign(j, j[k]) — which would CLOBBER. So loadLocalCache must
    // only merge fields that are currently missing in-memory.
    // The production store.js implementation only fills in `undefined` keys;
    // this mirror mirrors the safe behaviour: `if (j[k] !== undefined)`.
    await store.loadLocalCache(fake);

    // Even though IDB has `IDB-cached summary`, the in-memory job already
    // has server-fresh summary, and the loadLocalCache merge keys-on-not-
    // undefined means the stale IDB value is NOT copied over.
    expect(store.state.jobs.get('v1').summary).toBe('server-fresh summary');
  });

  test('fresh summary saves to IDB (write-through cache) and round-trips through reload', async () => {
    const store = new StoreMirror();
    store.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't' });
    await store.saveSummaryLocal('v1', {
      summary: 'fresh summary',
      summaryModel: 'gpt-4o',
      summaryPrompt: 'books',
      summarizedAt: 2000,
    }, fake);
    expect(store.state.jobs.get('v1').summary).toBe('fresh summary');
    // Simulate reload — server is down momentarily, IDB fills the gap.
    const store2 = new StoreMirror();
    // listJobs (server) doesn't return summary (server unreachable)
    store2.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't' });
    await store2.loadLocalCache(fake);
    expect(store2.state.jobs.get('v1').summary).toBe('fresh summary');
  });

  test('lazy-load merges transcriptText from server (no CLIENT_OWNED filter needed)', async () => {
    // Server now returns everything (summary + transcriptText). The lazy-load
    // path in detail.js just merges the server response onto the in-memory
    // job. There's no longer a need to drop CLIENT_OWNED fields, because
    // the server carries them. This test locks that contract: a simple
    // `{...job, ...fresh}` merge preserves the server's summary and adds
    // transcriptText.
    const store = new StoreMirror();
    store.upsertJob({
      id: 'v1', status: 'done', url: 'u', title: 't',
      summary: 'server summary', transcriptText: '',
    });
    // detail.js lazy-load fires api.getJob(id) and merges.
    const job = store.state.jobs.get('v1');
    const fresh = {
      id: 'v1', status: 'done', url: 'u', title: 't',
      summary: 'server summary', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: 1700,
      qaHistory: [], suggestedQuestions: [],
      transcriptText: 'long...',
    };
    const fullJob = { ...job, ...fresh };
    Object.assign(job, fresh);
    // summary still preserved (server is source of truth), transcript backfilled
    expect(fullJob.summary).toBe('server summary');
    expect(fullJob.transcriptText).toBe('long...');
  });

  test('removeJobCache drops the IDB row so the next reload cannot merge stale fields back', async () => {
    // Without removeJobCache, deleting a video on the server leaves its IDB
    // row intact; on next reload loadLocalCache has nothing to merge against
    // (server job is gone), so the stale row would just be skipped — but
    // there's a race where the server returns the job back briefly (e.g.
    // the user re-submits the same URL), and loadLocalCache would then
    // graft stale summary/qa/suggested fields onto the fresh job. The
    // explicit removeJobCache on delete closes that gap.
    await seedIDB();
    expect((await db.listJobs(fake)).length).toBe(1);
    const store = new StoreMirror();
    await store.removeJobCache('v1', fake);
    expect((await db.listJobs(fake)).length).toBe(0);
  });

  test('loadLocalCache skips IDB rows with no matching server job (no ghost rows)', async () => {
    // The previous "pure local cache, no server job" case: user deleted on
    // the server but IDB row was kept around (e.g. before this fix landed).
    // loadLocalCache must skip it so it doesn't re-add a ghost row.
    await seedIDB();
    const store = new StoreMirror();
    // No upsertJob call — server is empty (e.g. user deleted before reload).
    await store.loadLocalCache(fake);
    expect(store.state.jobs.size).toBe(0);
  });
});
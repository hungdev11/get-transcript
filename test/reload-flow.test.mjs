// Reload-flow integration test (pattern-mirror, not direct import).
//
// Jest can't parse `export` from `.js` files without transform config
// (the project uses `.mjs` for ESM). So we mirror the relevant pieces
// here: db.mjs's patchJob + listJobs (which we CAN import, since it's
// `.mjs`), and store.js's upsertJob + loadLocalCache + saveSummaryLocal
// (which we mirror, as in the store-frontend.test.mjs file).
//
// The wiring we want to validate: IDB has summary → listJobs returns
// server-side jobs without summary → loadLocalCache copies IDB summary
// onto in-memory Map → SSE snapshot fires upsertJob that merges (preserves
// the summary) → UI render reads `job.summary` and shows the summary tab.
//
// If a step incorrectly wipes summary, this test catches it. The contract
// is: keep these mirrors in lockstep with store.js, OR move to a real
// ESM-compatible test runner. Whichever lands first.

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
        if (j[k] !== undefined) existing[k] = j[k];
      }
    }
  }
  async saveSummaryLocal(id, fields, idbFactory) {
    const merged = await db.patchJobSummary(id, fields, idbFactory);
    const j = this.state.jobs.get(id);
    if (j) Object.assign(j, merged);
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
    summary: 'IDB-loaded summary',
    summaryModel: 'gemini-2.0-flash',
    summaryPrompt: 'tl',
    summarizedAt: 1700,
    qaHistory: [{ role: 'user', text: 'Q1' }, { role: 'model', text: 'A1' }],
  }, fake);
}

describe('reload flow — summary survives listJobs → loadLocalCache → SSE snapshot', () => {
  test('listJobs returns server-only fields, then loadLocalCache restores summary', async () => {
    await seedIDB();
    const store = new StoreMirror();
    // Simulate main.js step 1: api.listJobs().
    for (const j of [{ id: 'v1', status: 'done', url: 'u', title: 't', progress: 100 }]) store.upsertJob(j);
    // In-memory right after listJobs has no summary.
    expect(store.state.jobs.get('v1').summary).toBeUndefined();
    // main.js step 1b: loadLocalCache.
    await store.loadLocalCache(fake);
    // Summary is restored.
    const j = store.state.jobs.get('v1');
    expect(j.summary).toBe('IDB-loaded summary');
    expect(j.summaryModel).toBe('gemini-2.0-flash');
    expect(j.qaHistory).toEqual([
      { role: 'user', text: 'Q1' },
      { role: 'model', text: 'A1' },
    ]);
  });

  test('SSE snapshot upsert after loadLocalCache preserves IDB-enriched fields', async () => {
    await seedIDB();
    const store = new StoreMirror();
    for (const j of [{ id: 'v1', status: 'queued' }]) store.upsertJob(j);
    await store.loadLocalCache(fake);
    // SSE snapshot arrives — same job, no summary, no qaHistory.
    store.upsertJob({ id: 'v1', status: 'done', progress: 100 });
    expect(store.state.jobs.get('v1').summary).toBe('IDB-loaded summary');
    expect(store.state.jobs.get('v1').qaHistory).toHaveLength(2);
  });

  test('fresh summary saves to IDB and round-trips through reload', async () => {
    const store = new StoreMirror();
    store.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't' });
    await store.saveSummaryLocal('v1', {
      summary: 'fresh summary',
      summaryModel: 'gpt-4o',
      summaryPrompt: 'books',
      summarizedAt: 2000,
    }, fake);
    expect(store.state.jobs.get('v1').summary).toBe('fresh summary');
    // Simulate reload — only IDB survives.
    const store2 = new StoreMirror();
    store2.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't' });
    await store2.loadLocalCache(fake);
    expect(store2.state.jobs.get('v1').summary).toBe('fresh summary');
  });

  test('lazy-load merge keeps IDB summary even if not yet loaded (server returns summary=null)', async () => {
    // This mirrors the detail.js lazy-load merge fix.
    await seedIDB();
    const store = new StoreMirror();
    store.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't', transcriptText: '' });
    await store.loadLocalCache(fake);
    // Now user clicks the row. detail.js does:
    //   if (!job.transcriptText) { fresh = await api.getJob(id); fullJob = {...job, ...fresh drop CLIENT_OWNED}; }
    const job = store.state.jobs.get('v1');
    const fresh = { id: 'v1', status: 'done', url: 'u', title: 't', transcriptText: 'long...', summary: null };
    const CLIENT_OWNED = ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions'];
    const cleaned = { ...fresh };
    for (const k of CLIENT_OWNED) delete cleaned[k];
    const fullJob = { ...job, ...cleaned };
    // fullJob.summary must be the IDB value, not null.
    expect(fullJob.summary).toBe('IDB-loaded summary');
    expect(fullJob.transcriptText).toBe('long...');
  });

  test('on-demand IDB read recovers summary when loadLocalCache fails at startup', async () => {
    // Mirrors the fallback in detail.js renderState: if the in-memory job
    // is missing any client-owned field (because loadLocalCache silently
    // failed at boot — IDB version race / blocked-by-another-tab / private
    // mode quirks), we ask IDB directly when the user actually views the
    // job. Without this, the user clicks the row, sees "Chưa có bản tóm
    // tắt", and concludes their data was lost — when it's actually still
    // in IDB.
    await seedIDB();
    const store = new StoreMirror();
    // No loadLocalCache call — simulate its failure.
    store.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't', transcriptText: 'present' });
    expect(store.state.jobs.get('v1').summary).toBeUndefined();

    // detail.js's renderState path: needsClientSide = true → read IDB.
    const job = store.state.jobs.get('v1');
    const idbRec = await db.getJob('v1', fake);
    const CLIENT_OWNED = ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions'];
    const recovered = {};
    for (const k of CLIENT_OWNED) {
      if (idbRec && idbRec[k] !== undefined && job[k] === undefined) {
        recovered[k] = idbRec[k];
      }
    }
    Object.assign(job, recovered);
    expect(job.summary).toBe('IDB-loaded summary');
    expect(job.qaHistory).toEqual([
      { role: 'user', text: 'Q1' },
      { role: 'model', text: 'A1' },
    ]);
  });

  test('on-demand IDB read is a no-op when summary already in memory', async () => {
    await seedIDB();
    const store = new StoreMirror();
    store.upsertJob({ id: 'v1', status: 'done', url: 'u', title: 't' });
    await store.loadLocalCache(fake);
    // summary already loaded; subsequent detail-view should NOT touch IDB
    // (we still read it but the diff is empty — test the diff path).
    const job = store.state.jobs.get('v1');
    expect(job.summary).toBe('IDB-loaded summary');
    const idbRec = await db.getJob('v1', fake);
    const CLIENT_OWNED = ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions'];
    const recovered = {};
    for (const k of CLIENT_OWNED) {
      if (idbRec && idbRec[k] !== undefined && job[k] === undefined) {
        recovered[k] = idbRec[k];
      }
    }
    expect(recovered).toEqual({});
  });
});

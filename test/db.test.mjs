// Tests for public/js/db.js — IndexedDB wrapper with injected IDBFactory.
//
// The wrapper accepts an `idbFactory` parameter so we can test it without
// pulling in fake-indexeddb or jsdom. We build a minimal fake that
// implements just enough of the IDBFactory interface (open, objectStore,
// transaction, get/put/delete/getAll) to exercise the wrapper's code paths.
//
// Caveat: the fake is Map-backed and synchronous-ish. We drive every request
// to immediate fulfillment so the wrapper's reqToPromise resolves cleanly.

function makeFakeIDB() {
  const stores = new Map(); // storeName -> Map(key, value)

  function getStore(name) {
    let s = stores.get(name);
    if (!s) {
      s = new Map();
      stores.set(name, s);
    }
    return s;
  }

  // Build a request-like object that resolves on next microtask.
  function req(value) {
    const r = {
      result: value,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    queueMicrotask(() => {
      if (r.onsuccess) r.onsuccess({ target: r });
    });
    return r;
  }

  function reqError(err) {
    const r = {
      result: null,
      error: err,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    queueMicrotask(() => {
      if (r.onerror) r.onerror({ target: r });
    });
    return r;
  }

  function objectStore(storeName) {
    const backing = getStore(storeName);
    return {
      get: (key) => req(backing.get(key) ?? undefined),
      put: (value) => {
        backing.set(value.id, value);
        return req(value.id);
      },
      delete: (key) => {
        backing.delete(key);
        return req(undefined);
      },
      getAll: () => req(Array.from(backing.values())),
      createIndex: () => {},
    };
  }

  function transaction(storeName, mode) {
    const tx = {
      objectStore(name) { return objectStore(name || storeName); },
      // Backing Map so abort() / error can short-circuit pending requests.
      _aborted: false,
      _error: null,
      abort(err) { tx._aborted = true; tx._error = err || new Error('aborted'); },
      oncomplete: null,
      onerror: null,
      onabort: null,
    };
    // Defer oncomplete long enough for the wrapper's get/put pair to
    // resolve. The wrapper's runTx chains:
    //   Promise.resolve().then(fn) → fn awaits get → get.onsuccess →
    //   fn awaits put → put.onsuccess → result set → oncomplete must
    //   fire AFTER result is set.
    // We use setTimeout(10ms) for a clean delay; microtask nesting
    // proved brittle against the wrapper's exact microtask ordering.
    setTimeout(() => {
      if (!tx._aborted && tx.oncomplete) tx.oncomplete({ target: tx });
    }, 10);
    return tx;
  }

  function openDB(name, version) {
    const idbOpenDBRequest = {
      result: null,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    queueMicrotask(() => {
      // Fake db object — wrapper only calls .transaction on it.
      idbOpenDBRequest.result = {
        objectStoreNames: { contains: (n) => stores.has(n) },
        createObjectStore: (n) => {
          getStore(n);
          return objectStore(n);
        },
        transaction: (storeName, mode) => transaction(storeName, mode),
      };
      // Fire upgradeneeded first so the wrapper can create the store.
      if (idbOpenDBRequest.onupgradeneeded) {
        idbOpenDBRequest.onupgradeneeded({ target: idbOpenDBRequest });
      }
      // Then success.
      if (idbOpenDBRequest.onsuccess) {
        idbOpenDBRequest.onsuccess({ target: idbOpenDBRequest });
      }
    });
    return idbOpenDBRequest;
  }

  return { open: openDB, _stores: stores };
}

describe('db.js (IndexedDB wrapper)', () => {
  let fake;
  let db;

  beforeEach(async () => {
    fake = makeFakeIDB();
    const mod = await import('../public/js/db.mjs');
    mod._reset(fake);
    db = mod;
  });

  test('openDB tạo db + store jobs', async () => {
    await db.openDB(fake);
    expect(fake._stores.has('jobs')).toBe(true);
  });

  test('putJob + getJob round-trip', async () => {
    const job = { id: 'a1', url: 'https://youtu.be/x', createdAt: 1 };
    await db.putJob(job, fake);
    const got = await db.getJob('a1', fake);
    expect(got).toEqual(job);
  });

  test('getJob trả undefined khi không có', async () => {
    const got = await db.getJob('missing', fake);
    expect(got).toBeUndefined();
  });

  test('deleteJob xóa bản ghi', async () => {
    await db.putJob({ id: 'a1', url: 'u' }, fake);
    await db.deleteJob('a1', fake);
    expect(await db.getJob('a1', fake)).toBeUndefined();
  });

  test('listJobs trả về tất cả, sắp xếp createdAt desc', async () => {
    await db.putJob({ id: 'a', createdAt: 1 }, fake);
    await db.putJob({ id: 'b', createdAt: 3 }, fake);
    await db.putJob({ id: 'c', createdAt: 2 }, fake);
    const list = await db.listJobs(fake);
    expect(list.map((j) => j.id)).toEqual(['b', 'c', 'a']);
  });

  test('patchJobSummary merge vào bản ghi hiện có', async () => {
    await db.putJob({ id: 'a1', url: 'u', createdAt: 1 }, fake);
    const merged = await db.patchJobSummary('a1', {
      summary: 'hello',
      summaryModel: 'gemini-1.5-flash',
      summaryPrompt: 'tldr',
      summarizedAt: 99,
    }, fake);
    expect(merged.id).toBe('a1');
    expect(merged.url).toBe('u');
    expect(merged.summary).toBe('hello');
    expect(merged.summaryModel).toBe('gemini-1.5-flash');
    expect(merged.summarizedAt).toBe(99);

    const reloaded = await db.getJob('a1', fake);
    expect(reloaded.summary).toBe('hello');
  });

  test('patchJobSummary tạo bản ghi mới nếu chưa có', async () => {
    const merged = await db.patchJobSummary('new', {
      summary: 'first',
      summaryModel: 'gpt-4o',
      summaryPrompt: 'tl',
      summarizedAt: 1,
    }, fake);
    expect(merged.id).toBe('new');
    expect(merged.summary).toBe('first');
  });

  test('patchJobQa lưu qaHistory', async () => {
    await db.putJob({ id: 'a1', createdAt: 1 }, fake);
    const hist = [{ role: 'user', text: 'hi' }, { role: 'model', text: 'yo' }];
    const merged = await db.patchJobQa('a1', { qaHistory: hist }, fake);
    expect(merged.qaHistory).toEqual(hist);
  });

  test('patchJobSuggested lưu suggestedQuestions', async () => {
    await db.putJob({ id: 'a1', createdAt: 1 }, fake);
    const qs = ['q1', 'q2', 'q3'];
    const merged = await db.patchJobSuggested('a1', { suggestedQuestions: qs }, fake);
    expect(merged.suggestedQuestions).toEqual(qs);
  });

  test('patch chỉ merge trường được truyền, giữ nguyên phần còn lại', async () => {
    await db.putJob({
      id: 'a1',
      url: 'u',
      createdAt: 1,
      summary: 'old',
      summaryModel: 'm1',
    }, fake);
    const merged = await db.patchJobQa('a1', { qaHistory: [{ role: 'user', text: 'q' }] }, fake);
    expect(merged.summary).toBe('old');
    expect(merged.summaryModel).toBe('m1');
    expect(merged.qaHistory).toEqual([{ role: 'user', text: 'q' }]);
  });

  test('mỗi patch là độc lập — patchJobQa không xoá summary', async () => {
    await db.putJob({ id: 'a1', createdAt: 1 }, fake);
    await db.patchJobSummary('a1', { summary: 's', summaryModel: 'm1', summaryPrompt: 'p', summarizedAt: 1 }, fake);
    await db.patchJobQa('a1', { qaHistory: [{ role: 'user', text: 'q' }] }, fake);
    const got = await db.getJob('a1', fake);
    expect(got.summary).toBe('s');
    expect(got.qaHistory).toEqual([{ role: 'user', text: 'q' }]);
  });

  test('openDB reject khi idbFactory null', async () => {
    await expect(db.openDB(null)).rejects.toThrow(/No IDBFactory/);
  });
});

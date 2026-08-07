// Task 6 — audio/Whisper quick-win performance fixes.
//
// Pins (via text-grep on source) + a small behavioral test for Fix 2.
//
// Fix 1: src/yt/fetchTranscript.js — CHUNK_THRESHOLD_SEC 60*60 → 20*60
// Fix 2: src/queue/worker.js — bounded parallel pool, driven by maxParallelJobs
// Fix 3: src/yt/fetchTranscript.js — --concurrent-fragments '2' → '4' (2 sites)

const { readFileSync } = require('fs');
const path = require('path');

const fetchTranscriptSrc = readFileSync(path.join(__dirname, '..', 'src', 'yt', 'fetchTranscript.js'), 'utf8');
const workerSrc = readFileSync(path.join(__dirname, '..', 'src', 'queue', 'worker.js'), 'utf8');
const serverSrc = readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

describe('audio/whisper performance quick-wins', () => {
  test('Fix 1: fetchTranscript.js lowers CHUNK_THRESHOLD_SEC from 60 min to 20 min', () => {
    // The threshold constant should now be 20 * 60, NOT 60 * 60.
    expect(fetchTranscriptSrc).toMatch(/CHUNK_THRESHOLD_SEC\s*=\s*20\s*\*\s*60/);
    expect(fetchTranscriptSrc).not.toMatch(/CHUNK_THRESHOLD_SEC\s*=\s*60\s*\*\s*60/);
  });

  test('Fix 3: --concurrent-fragments bumped to 4 in both file-download and pipe path', () => {
    // Both yt-dlp invocations should use '4' as the value.
    const matches = fetchTranscriptSrc.match(/--concurrent-fragments',\s*'4'/g) || [];
    expect(matches.length).toBe(2);
    // And no remaining '2' values.
    const stillTwo = fetchTranscriptSrc.match(/--concurrent-fragments',\s*'2'/g) || [];
    expect(stillTwo.length).toBe(0);
  });

  test('Fix 2: Worker accepts maxParallelJobs from deps', () => {
    // The Worker constructor should accept maxParallelJobs in deps and store it.
    // Match either direct assignment or a coerced wrapper around deps.maxParallelJobs.
    expect(workerSrc).toMatch(/maxParallelJobs[^=]*=\s*[^;]*deps\.maxParallelJobs/);
  });

  test('Fix 2: server.js reads MAX_PARALLEL_JOBS env var and passes to Worker', () => {
    expect(serverSrc).toMatch(/MAX_PARALLEL_JOBS/);
    expect(serverSrc).toMatch(/maxParallelJobs/);
  });

  test('Fix 2: Worker _tick/processNext no longer has a single busy guard', () => {
    // The single-flag pattern (this.busy = true/false) is replaced by a
    // bounded parallel pool. The new shape should not contain the old
    // single-job busy assignment.
    const tickCount = (workerSrc.match(/this\.busy\s*=\s*true/g) || []).length;
    // Was 2 before (processNext + maybe _tick); now we expect < 2 since the
    // single-job guard is gone. Allow up to 1 for legacy comments but flag if
    // it's exactly 2.
    expect(tickCount).toBeLessThan(2);
  });
});

describe('Fix 2: parallel worker pool behavior', () => {
  // Lightweight in-memory store modeled after test/worker.test.js's makeFakeStore.
  // We don't import the real Worker to avoid pulling in node fs / child_process
  // hooks; the constructor reads only the deps we pass.
  function makeFakeStore() {
    const jobs = new Map();
    return {
      async add(partial) {
        const job = { id: 'fake-' + Math.random().toString(36).slice(2, 8), ...partial };
        jobs.set(job.id, job);
        return job;
      },
      async update(id, patch) {
        const job = jobs.get(id);
        if (!job) return null;
        Object.assign(job, patch);
        return job;
      },
      get(id) { return jobs.get(id); },
      list() { return Array.from(jobs.values()); },
      async delete(id) { jobs.delete(id); },
    };
  }

  // Re-import Worker lazily so the test file doesn't bind to any module-level
  // state.
  function loadWorker() {
    // Bust any cache so the latest source is loaded.
    delete require.cache[require.resolve('../src/queue/worker')];
    return require('../src/queue/worker').Worker;
  }

  test('Worker defaults maxParallelJobs to 1 (preserves existing behavior)', () => {
    const Worker = loadWorker();
    const store = makeFakeStore();
    const bus = { emit: () => {}, on: () => {} };
    const w = new Worker({ store, bus, writeFile: async () => {}, fetchTranscript: async () => ({ segments: [], text: '' }), expand: async () => ({ items: [] }) });
    expect(w.maxParallelJobs).toBe(1);
  });

  test('Worker honors maxParallelJobs=2 from deps (parallel pool)', () => {
    const Worker = loadWorker();
    const store = makeFakeStore();
    const bus = { emit: () => {}, on: () => {} };
    const w = new Worker({
      store, bus,
      maxParallelJobs: 2,
      writeFile: async () => {},
      fetchTranscript: async () => ({ segments: [], text: '' }),
      expand: async () => ({ items: [] }),
    });
    expect(w.maxParallelJobs).toBe(2);
  });

  test('Worker coerces invalid maxParallelJobs to 1', () => {
    const Worker = loadWorker();
    const store = makeFakeStore();
    const bus = { emit: () => {}, on: () => {} };
    const w = new Worker({
      store, bus,
      maxParallelJobs: 'banana',
      writeFile: async () => {},
      fetchTranscript: async () => ({ segments: [], text: '' }),
      expand: async () => ({ items: [] }),
    });
    expect(w.maxParallelJobs).toBe(1);
  });
});

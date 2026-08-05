const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const fs = require('fs');
const path = require('path');
const os = require('os');
const EventEmitter = require('events');

describe('Worker', () => {
  let tmpDir, store, bus, events, deps, worker;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
    bus = new SseBus();
    events = [];
    bus.subscribe((evt, data) => events.push({ evt, data }));

    deps = {
      expand: async (input) => ({
        items: [{ videoId: 'abc', title: 'Test Video', playlistName: null, playlistOrder: null, duration: 30 }]
      }),
      fetchTranscript: async (videoId, langs) => ({
        segments: [{ start: 0, duration: 1, text: 'Hello' }],
        text: 'Hello'
      }),
      writeFile: async (p, content) => fs.promises.writeFile(p, content, 'utf8'),
      sleep: async () => {},
    };

    worker = new Worker(store, bus, deps);
  });

  afterEach(async () => {
    await worker.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('processNext chuyển queued -> expanding -> waiting -> fetching -> done', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    const final = store.get(job.id);
    expect(final.status).toBe('done');
    expect(final.transcriptText).toBe('Hello');
    expect(final.transcriptPath).toBeTruthy();
  });

  test('processNext không chạy khi pause', async () => {
    worker.pause();
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id).status).toBe('queued');
  });

  test('error 429 -> status blocked, worker pause', async () => {
    deps.fetchTranscript = async () => {
      const e = new Error('YouTube blocked IP (429)');
      throw e;
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id).status).toBe('blocked');
    expect(worker.paused).toBe(true);
  });

  test('retry 1 lần sau block, vẫn fail -> error', async () => {
    deps.fetchTranscript = async () => {
      throw new Error('YouTube blocked IP (429)');
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext(); // lần 1: blocked + retry
    expect(store.get(job.id).status).toBe('blocked');
    // resume và thử lại
    worker.resume();
    await worker.processNext();
    expect(store.get(job.id).status).toBe('error');
    // Sau khi fail lần 2, worker phải pause lại để queue không drain tiếp
    expect(worker.paused).toBe(true);
  });

  test('emit events qua bus', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    const events2 = events.filter(e => e.data?.id === job.id);
    expect(events2.length).toBeGreaterThan(0);
  });

  test('chỉ xử lý 1 job tại 1 thời điểm', async () => {
    let concurrent = 0, maxConcurrent = 0;
    deps.fetchTranscript = async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise(r => setTimeout(r, 10));
      concurrent--;
      return { segments: [{start:0, duration:1, text:'x'}], text: 'x' };
    };
    worker = new Worker(store, bus, deps);
    await store.add({ url: 'a', videoId: 'a' });
    await store.add({ url: 'b', videoId: 'b' });
    await worker.processNext();
    await worker.processNext();
    expect(maxConcurrent).toBe(1);
  });

  test('không xử lý job có selected:false', async () => {
    const fetchCalls = [];
    deps.fetchTranscript = async (videoId) => {
      fetchCalls.push(videoId);
      return { segments: [{start:0, duration:1, text:'x'}], text: 'x' };
    };
    worker = new Worker(store, bus, deps);
    const a = await store.add({ url: 'a', videoId: 'a' });
    await store.add({ url: 'b', videoId: 'b', selected: false });
    await worker.processNext();
    // Should pick 'a' (selected:true) and skip 'b'
    expect(fetchCalls).toEqual(['a']);
    expect(store.get(a.id).status).toBe('done');
    expect(store.list().find(j => j.videoId === 'b').status).toBe('queued');
  });

  test('private video → bị xóa khỏi store', async () => {
    deps.fetchTranscript = async () => {
      throw new Error('ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access to this video.');
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id)).toBeUndefined();
  });

  test('writeFile ENOENT → revert về queued, không error', async () => {
    deps.writeFile = async () => {
      const err = new Error('ENOENT: no such file or directory');
      err.code = 'ENOENT';
      throw err;
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id).status).toBe('queued');
    expect(store.get(job.id).error).toContain('ENOENT');
    expect(store.get(job.id).progress).toBe(0);
  });
});

// Helper: minimal in-memory fake store for Task 4 streaming-progress tests.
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

describe('Worker tick + chunk streaming', () => {
  test('tick interval emits progress + etaSeconds every 5s while fetching', async () => {
    const bus = new EventEmitter();
    const events = [];
    bus.on('job.updated', (job) => events.push({ id: job.id, progress: job.progress, etaSeconds: job.etaSeconds, hasText: typeof job.transcriptText }));

    const fakeStore = makeFakeStore();
    const deps = {
      bus,
      store: fakeStore,
      writeFile: async () => {},
      pause: { isPaused: () => false },
      fetchTranscript: async (vid, _langs, _onStep, opts) => {
        // Long-running fake: hang until cancelled
        await new Promise((resolve) => setTimeout(resolve, 200));
        // Call onChunkDone to simulate chunk completion
        if (opts && opts.onChunkDone) opts.onChunkDone(0, { segments: [{start:0,end:1,text:'hi'}], text: 'hi', durationMs: 5000 }, 3);
      },
      fetchTitle: async () => 'title',
      jobDoneTimeoutMs: 200,
      tickIntervalMs: 50, // speed up for test
    };
    const w = new Worker(deps);
    const job = { id: 'j1', videoId: 'abc', status: 'queued', chunksTotal: 3, chunkDurations: [], chunkTimings: { startedAt: Date.now(), chunksTotal: 3, chunksDone: 0 } };
    await fakeStore.add(job);
    w.processNext();

    await new Promise(r => setTimeout(r, 250)); // let tick fire at least once

    // Should have at least one tick event with progress + etaSeconds fields
    const ticks = events.filter(e => e.id === 'j1' && typeof e.progress === 'number');
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks[0]).toHaveProperty('etaSeconds');
    expect(['string', 'undefined']).toContain(ticks[0].hasText);
  });

  test('interval cleared on done', async () => {
    const bus = new EventEmitter();
    const events = [];
    bus.on('job.updated', (job) => events.push({ id: job.id, progress: job.progress }));

    const fakeStore = makeFakeStore();
    const deps = {
      bus, store: fakeStore, writeFile: async () => {},
      pause: { isPaused: () => false },
      fetchTranscript: async (vid, _l, _s, opts) => {
        if (opts && opts.onChunkDone) {
          opts.onChunkDone(0, { segments: [{start:0,end:1,text:'x'}], text: 'x', durationMs: 1000 }, 1);
        }
        return { segments: [{start:0,end:1,text:'x'}], text: 'x' };
      },
      fetchTitle: async () => 't',
      jobDoneTimeoutMs: 100,
      tickIntervalMs: 50,
    };
    const w = new Worker(deps);
    const job = { id: 'j1', videoId: 'abc', status: 'queued' };
    await fakeStore.add(job);
    await w.processNext();

    // Snapshot event count immediately after done, then wait for any
    // leaked tick to fire and confirm no new progress < 100 events land.
    const doneEvents = events.filter(e => e.id === 'j1' && e.progress === 100);
    expect(doneEvents.length).toBeGreaterThan(0);
    const countAfterDone = events.length;
    await new Promise(r => setTimeout(r, 150));
    const leakedTicks = events.slice(countAfterDone).filter(e => e.id === 'j1');
    expect(leakedTicks).toEqual([]);
  });

  test('interval cleared on error', async () => {
    const bus = new EventEmitter();
    const events = [];
    bus.on('job.updated', (job) => events.push({ id: job.id, progress: job.progress, status: job.status }));

    const fakeStore = makeFakeStore();
    const deps = {
      bus, store: fakeStore, writeFile: async () => {},
      pause: { isPaused: () => false },
      fetchTranscript: async () => {
        throw new Error('transient fetch failure');
      },
      fetchTitle: async () => 't',
      jobDoneTimeoutMs: 100,
      tickIntervalMs: 50,
    };
    const w = new Worker(deps);
    const job = { id: 'j1', videoId: 'abc', status: 'queued' };
    await fakeStore.add(job);
    await w.processNext();

    // After error path, no further tick (progress < 100) events should fire.
    const errorEvents = events.filter(e => e.id === 'j1' && e.status === 'error');
    expect(errorEvents.length).toBeGreaterThan(0);
    const countAfterError = events.length;
    await new Promise(r => setTimeout(r, 150));
    const leakedTicks = events.slice(countAfterError).filter(e => e.id === 'j1');
    expect(leakedTicks).toEqual([]);
  });

  test('chunk done appends to job.transcriptText and emits updated event', async () => {
    const bus = new EventEmitter();
    const events = [];
    bus.on('job.updated', (j) => events.push({ id: j.id, text: j.transcriptText }));
    const fakeStore = makeFakeStore();
    const deps = {
      bus, store: fakeStore, writeFile: async () => {},
      pause: { isPaused: () => false },
      fetchTranscript: async (vid, _l, _s, opts) => {
        if (opts && opts.onChunkDone) {
          opts.onChunkDone(0, { segments: [{start:0,end:1,text:'A'}], text: 'A ', durationMs: 1000 }, 2);
          opts.onChunkDone(1, { segments: [{start:1,end:2,text:'B'}], text: 'B', durationMs: 1000 }, 2);
        }
        return { segments: [{start:0,end:2,text:'A B'}], text: 'A B' };
      },
      fetchTitle: async () => 't',
      jobDoneTimeoutMs: 100,
    };
    const w = new Worker(deps);
    const job = { id: 'j1', videoId: 'abc', status: 'queued', transcriptText: '' };
    await fakeStore.add(job);
    await w.processNext();
    const texts = events.filter(e => e.id === 'j1').map(e => e.text).filter(Boolean);
    // After chunk 1: text = "A "
    expect(texts).toContain('A ');
    // After chunk 2: text = "A B"
    expect(texts).toContain('A B');
    // After done: text = "A B" (full stitch matches)
    expect(texts[texts.length - 1]).toBe('A B');
  });
});

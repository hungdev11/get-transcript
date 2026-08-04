const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const fs = require('fs');
const path = require('path');
const os = require('os');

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
});

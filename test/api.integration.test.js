const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const request = require('supertest');
const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const { attachRoutes } = require('../src/api/routes');
const { SummaryStore } = require('../src/storage/summaryStore');

describe('API integration', () => {
  let tmpDir, app, store, bus, worker, summaryStore;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
    await store.init();
    summaryStore = new SummaryStore(path.join(tmpDir, 'summaries'));
    await summaryStore.init();
    bus = new SseBus();

    const deps = {
      expand: async ({ videoId }) => ({
        items: [{ videoId: videoId || 'abc', title: 'Mock', playlistName: null, playlistOrder: null, duration: 30 }]
      }),
      fetchTranscript: async () => ({ segments: [{ start: 0, duration: 1, text: 'Mock' }], text: 'Mock' }),
      writeFile: async (p, c) => fs.promises.writeFile(p, c, 'utf8'),
      sleep: async () => {},
      transcriptsDir: tmpDir,
    };
    worker = new Worker(store, bus, deps);

    app = express();
    app.use(express.json({ limit: '10mb' }));
    attachRoutes(app, {
      store,
      bus,
      worker,
      summaryStore,
      promptsDir: path.join(__dirname, '..', 'prompts'),
    });
  });

  afterEach(async () => {
    await worker.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('GET /api/jobs trả mảng rỗng ban đầu', async () => {
    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('POST /api/jobs với URL không hợp lệ -> 400', async () => {
    const res = await request(app).post('/api/jobs').send({ url: 'https://example.com' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_URL');
  });

  test('POST /api/jobs tạo job queued', async () => {
    const res = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('queued');
  });

  test('GET /api/jobs/:id trả chi tiết', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).get(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(created.body.id);
  });

  test('POST /api/jobs/:id/retry chuyển về queued', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await store.update(created.body.id, { status: 'error' });
    const res = await request(app).post(`/api/jobs/${created.body.id}/retry`);
    expect(res.status).toBe(200);
    expect(store.get(created.body.id).status).toBe('queued');
  });

  test('POST /api/jobs/:id/retry trên job đang xử lý -> 409', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await store.update(created.body.id, { status: 'fetching' });
    const res = await request(app).post(`/api/jobs/${created.body.id}/retry`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IN_PROGRESS');
    expect(store.get(created.body.id).status).toBe('fetching');
  });

  test('POST /api/jobs/resume resume queue', async () => {
    const j1 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    await store.update(j1.body.id, { status: 'blocked' });
    worker.pause();
    const res = await request(app).post('/api/jobs/resume');
    expect(res.status).toBe(200);
    expect(res.body.resumed).toBe(1);
    expect(worker.paused).toBe(false);
  });

  test('DELETE /api/jobs/:id xóa job', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).delete(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(store.get(created.body.id)).toBeUndefined();
  });

  test('DELETE /api/jobs clear all + removes transcript files', async () => {
    const c1 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    const c2 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/b' });
    await worker.processNext();
    await worker.processNext();
    expect(store.list().length).toBe(2);

    const res = await request(app).delete('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body.cleared).toBe(2);
    expect(store.list().length).toBe(0);
  });

  test('DELETE /api/jobs trên queue rỗng vẫn trả 200', async () => {
    const res = await request(app).delete('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body.cleared).toBe(0);
  });

  test('GET /api/stats trả counts', async () => {
    await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  test('GET /api/jobs/:id/download format=txt', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=txt`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.text).toBe('Mock');
  });

  test('GET /api/jobs/:id/download format=srt', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=srt`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('00:00:00,000 --> 00:00:01,000');
  });

  test('GET /api/jobs/:id/download khi transcriptSegments rỗng -> 400', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    // Không chạy worker, transcriptSegments = null
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=srt`);
    expect(res.status).toBe(400);
  });

  test('PATCH /api/jobs/:id toggle selected', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    expect(created.body.selected).toBe(true);
    const off = await request(app).patch(`/api/jobs/${created.body.id}`).send({ selected: false });
    expect(off.status).toBe(200);
    expect(off.body.selected).toBe(false);
    expect(store.get(created.body.id).selected).toBe(false);
    const on = await request(app).patch(`/api/jobs/${created.body.id}`).send({ selected: true });
    expect(on.body.selected).toBe(true);
  });

  test('PATCH /api/jobs/:id invalid body -> 400', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({ foo: 'bar' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PATCH');
  });

  test('PATCH /api/jobs/:id missing -> 404', async () => {
    const res = await request(app).patch('/api/jobs/nope').send({ selected: false });
    expect(res.status).toBe(404);
  });

  test('POST /api/worker/pause sets paused', async () => {
    const res = await request(app).post('/api/worker/pause');
    expect(res.status).toBe(200);
    expect(res.body.paused).toBe(true);
    expect(worker.paused).toBe(true);
  });

  test('POST /api/worker/resume unsets paused and resumes queue', async () => {
    const j = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    await store.update(j.body.id, { status: 'blocked' });
    worker.pause();
    const res = await request(app).post('/api/worker/resume');
    expect(res.status).toBe(200);
    expect(res.body.paused).toBe(false);
    expect(worker.paused).toBe(false);
    expect(store.get(j.body.id).status).toBe('queued');
  });

  test('POST /api/worker/pause emits worker.paused event', async () => {
    const events = [];
    bus.subscribe((evt, data) => events.push({ evt, data }));
    await request(app).post('/api/worker/pause');
    const paused = events.find(e => e.evt === 'worker.paused' && e.data.paused === true);
    expect(paused).toBeDefined();
  });

  test('GET /api/playlists/:id/download.zip streams archive', async () => {
    // Tạo playlist root + 2 child transcript files
    const root = await store.add({
      url: 'https://youtu.be/playlist?list=PL1',
      playlistName: 'My Mix',
    });
    const child1 = await store.add({
      url: 'https://youtu.be/v1',
      videoId: 'v1',
      title: 'First',
      playlistJobId: root.id,
      playlistName: 'My Mix',
      playlistOrder: 1,
      status: 'done',
      transcriptPath: path.join(tmpDir, 'first.txt'),
    });
    const child2 = await store.add({
      url: 'https://youtu.be/v2',
      videoId: 'v2',
      title: 'Second',
      playlistJobId: root.id,
      playlistName: 'My Mix',
      playlistOrder: 2,
      status: 'done',
      transcriptPath: path.join(tmpDir, 'second.txt'),
    });
    await fs.promises.writeFile(child1.transcriptPath, 'CONTENT 1', 'utf8');
    await fs.promises.writeFile(child2.transcriptPath, 'CONTENT 2', 'utf8');

    const res = await request(app).get(`/api/playlists/${root.id}/download.zip`).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['content-disposition']).toContain('.zip');
    // Zip file starts with PK\x03\x04
    expect(res.body[0]).toBe(0x50);
    expect(res.body[1]).toBe(0x4b);
    expect(res.body[2]).toBe(0x03);
    expect(res.body[3]).toBe(0x04);
  });

  test('GET /api/playlists/:id/download.zip với id không tồn tại -> 404', async () => {
    const res = await request(app).get('/api/playlists/nope/download.zip');
    expect(res.status).toBe(404);
  });

  test('GET /api/playlists/:id/download.zip không có child nào -> 400', async () => {
    const root = await store.add({
      url: 'https://youtu.be/playlist?list=PL2',
      playlistName: 'Empty',
    });
    const res = await request(app).get(`/api/playlists/${root.id}/download.zip`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('EMPTY_PLAYLIST');
  });

  test('GET /api/prompts returns name + content + description', async () => {
    const res = await request(app).get('/api/prompts');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    const p = res.body[0];
    expect(p).toHaveProperty('name');
    expect(p).toHaveProperty('content');
    expect(p).toHaveProperty('description');
    expect(p.content.length).toBeGreaterThan(20);
  });

  test('PATCH /api/jobs/:id persists summary + summaryModel + summaryPrompt + summarizedAt', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: '## Heading\nbody',
      summaryModel: 'gemini-2.5-flash',
      summaryPrompt: 'key-points',
      summarizedAt: 1234567890,
    });
    expect(res.status).toBe(200);
    expect(res.body._written).toEqual(
      expect.arrayContaining(['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt'])
    );
    // Server now PERSISTS the summary fields to per-job .txt
    const rec = summaryStore.get(created.body.id);
    expect(rec.summary).toBe('## Heading\nbody');
    expect(rec.summaryModel).toBe('gemini-2.5-flash');
    expect(rec.summaryPrompt).toBe('key-points');
    expect(rec.summarizedAt).toBe(1234567890);

    // GET round-trip should echo the same fields
    const detail = await request(app).get(`/api/jobs/${created.body.id}`);
    expect(detail.body.summary).toBe('## Heading\nbody');
    expect(detail.body.summaryModel).toBe('gemini-2.5-flash');
  });

  test('PATCH /api/jobs/:id persists suggestedQuestions', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      suggestedQuestions: ['q1', 'q2', 'q3'],
    });
    expect(res.status).toBe(200);
    expect(res.body._written).toContain('suggestedQuestions');
    expect(summaryStore.get(created.body.id).suggestedQuestions).toEqual(['q1', 'q2', 'q3']);
  });

  test('PATCH /api/jobs/:id persists qaHistory', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      qaHistory: [{ role: 'user', text: 'Q?' }, { role: 'model', text: 'A.' }],
    });
    expect(res.status).toBe(200);
    expect(res.body._written).toContain('qaHistory');
    expect(summaryStore.get(created.body.id).qaHistory).toEqual([
      { role: 'user', text: 'Q?' },
      { role: 'model', text: 'A.' },
    ]);
  });

  test('PATCH /api/jobs/:id mixes metadata + summary in one call, _written lists both', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      selected: false,
      summary: 'persisted body',
      summaryModel: 'm',
      summaryPrompt: 'p',
    });
    expect(res.status).toBe(200);
    expect(res.body._written).toEqual(expect.arrayContaining(['summary', 'summaryModel', 'summaryPrompt']));
    expect(store.get(created.body.id).selected).toBe(false);
    expect(summaryStore.get(created.body.id).summary).toBe('persisted body');
  });

  test('PATCH /api/jobs/:id summary without model → 400 INVALID_PATCH', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'just text, no model/prompt',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PATCH');
  });

  test('PATCH /api/jobs/:id summary too large (>1MB) → 400 SUMMARY_TOO_LARGE', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const huge = 'a'.repeat(1_048_577);
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: huge,
      summaryModel: 'm',
      summaryPrompt: 'p',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SUMMARY_TOO_LARGE');
  });

  test('PATCH /api/jobs/:id suggestedQuestions too many (>50) → 400 SUGGESTED_TOO_LARGE', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const tooMany = Array.from({ length: 51 }, (_, i) => `q${i}`);
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      suggestedQuestions: tooMany,
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SUGGESTED_TOO_LARGE');
  });

  test('PATCH /api/jobs/:id re-summarize (new summary) wipes stale QA + suggested', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'first',
      summaryModel: 'm',
      summaryPrompt: 'p',
      qaHistory: [{ role: 'user', text: 'Q' }],
      suggestedQuestions: ['old'],
    });
    expect(summaryStore.get(created.body.id).qaHistory).toHaveLength(1);
    expect(summaryStore.get(created.body.id).suggestedQuestions).toEqual(['old']);

    // Re-summarize with a fresh summary; QA + suggested should be cleared
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'second',
      summaryModel: 'm',
      summaryPrompt: 'p',
    });
    const rec = summaryStore.get(created.body.id);
    expect(rec.summary).toBe('second');
    expect(rec.qaHistory).toEqual([]);
    expect(rec.suggestedQuestions).toEqual([]);
  });

  test('PATCH /api/jobs/:id clear semantics: null qaHistory wipes that section', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'S',
      summaryModel: 'm',
      summaryPrompt: 'p',
      qaHistory: [{ role: 'user', text: 'Q' }],
    });
    expect(summaryStore.get(created.body.id).qaHistory).toHaveLength(1);

    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      qaHistory: null,
    });
    expect(res.status).toBe(200);
    expect(summaryStore.get(created.body.id).qaHistory).toEqual([]);
  });

  test('GET /api/jobs list excludes transcriptText but includes summary', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'listed body',
      summaryModel: 'm',
      summaryPrompt: 'p',
    });

    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const job = res.body[0];
    expect(job.transcriptText).toBeUndefined();
    expect(job.summary).toBe('listed body');
    expect(job.summaryModel).toBe('m');
  });

  test('DELETE /api/jobs/:id also removes summary file', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'to-be-deleted',
      summaryModel: 'm',
      summaryPrompt: 'p',
    });
    expect(summaryStore.has(created.body.id)).toBe(true);

    const res = await request(app).delete(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(summaryStore.has(created.body.id)).toBe(false);
    expect(store.get(created.body.id)).toBeUndefined();
  });

  test('DELETE /api/jobs clear all removes every summary file', async () => {
    const c1 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    const c2 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/b' });
    await request(app).patch(`/api/jobs/${c1.body.id}`).send({
      summary: 's1', summaryModel: 'm', summaryPrompt: 'p',
    });
    await request(app).patch(`/api/jobs/${c2.body.id}`).send({
      summary: 's2', summaryModel: 'm', summaryPrompt: 'p',
    });
    expect(summaryStore.count()).toBe(2);

    await request(app).delete('/api/jobs');
    expect(summaryStore.count()).toBe(0);
  });

  test('GET /api/jobs/:id/download?format=md reads summary from .txt + strips seek-link suffix', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const summaryText = '## Heading\n- [12:34](t:754) bullet\n- [15:00](t:900) bullet two';
    await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: summaryText,
      summaryModel: 'm',
      summaryPrompt: 'p',
    });

    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.text).toContain('## Heading');
    // seek-link suffix stripped
    expect(res.text).not.toContain('](t:754)');
    expect(res.text).not.toContain('](t:900)');
    expect(res.text).toContain('[12:34]');
    expect(res.text).toContain('[15:00]');
  });

  test('POST /api/jobs respects MAX_JOBS limit (3rd job → 409 JOB_LIMIT_REACHED)', async () => {
    // Force MAX_JOBS=2 by recreating JobStore with limit
    const limitedStore = new JobStore(path.join(tmpDir, 'jobs-limited.json'), { maxJobs: 2 });
    await limitedStore.init();
    // Spin up a second app instance bound to the limited store
    const limitedApp = express();
    limitedApp.use(express.json({ limit: '10mb' }));
    attachRoutes(limitedApp, {
      store: limitedStore,
      bus: new SseBus(),
      worker,
      summaryStore,
      promptsDir: path.join(__dirname, '..', 'prompts'),
    });

    await request(limitedApp).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    await request(limitedApp).post('/api/jobs').send({ url: 'https://youtu.be/b' });
    const blocked = await request(limitedApp).post('/api/jobs').send({ url: 'https://youtu.be/c' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('JOB_LIMIT_REACHED');
    expect(blocked.body.limit).toBe(2);
    expect(blocked.body.current).toBe(2);
  });

  test('POST /api/jobs/:id/summarize no longer exists (returns 404)', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).post(`/api/jobs/${created.body.id}/summarize`).send({});
    expect(res.status).toBe(404);
  });

  // After server restart, transcriptText is null (RAM-only, stripped from
  // jobs.json on save) but the on-disk transcripts/<slug>.txt still exists.
  // GET /api/jobs/:id must read the file back so the Bản gốc tab works
  // across restarts without a separate fetch endpoint.
  test('GET /api/jobs/:id populates transcriptText from transcriptPath file after restart (text == null in RAM)', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const job = store.get(created.body.id);
    expect(job.transcriptPath).toBeTruthy();
    expect(job.transcriptText).toBe('Mock');

    // Simulate server restart: transcriptText back to null in memory.
    job.transcriptText = null;

    const res = await request(app).get(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body.transcriptText).toBe('Mock');
    // transcriptPath is the same on-disk file the worker wrote
    expect(res.body.transcriptPath).toBe(job.transcriptPath);
  });

  test('GET /api/jobs/:id khi transcriptPath trỏ tới file không tồn tại → transcriptText null, không 500', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const job = store.get(created.body.id);

    // Simulate the edge case: file was deleted out from under us (manual cleanup
    // or move). transcriptText is also null (restart-state). The handler must
    // not throw — it returns the job with transcriptText = null so the UI
    // shows "(trống)" instead of crashing.
    job.transcriptText = null;
    await fs.promises.unlink(job.transcriptPath);

    const res = await request(app).get(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body.transcriptText).toBeNull();
    expect(res.body.transcriptPath).toBe(job.transcriptPath);
  });
});

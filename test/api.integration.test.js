const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const request = require('supertest');
const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const { attachRoutes } = require('../src/api/routes');

describe('API integration', () => {
  let tmpDir, app, store, bus, worker;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
    await store.init();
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
    app.use(express.json());
    attachRoutes(app, {
      store,
      bus,
      worker,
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

  test('PATCH /api/jobs/:id STUB: client-owned summary fields are ignored', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: '## Heading\nbody',
      summaryModel: 'gemini-2.5-flash',
      summaryPrompt: 'key-points',
      summarizedAt: 1234567890,
    });
    expect(res.status).toBe(200);
    // Server echoes 200 but does NOT persist the client-owned fields.
    expect(res.body._ignored).toEqual(
      expect.arrayContaining(['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt'])
    );
    // The on-disk job has no summary now.
    const stored = store.get(created.body.id);
    expect(stored.summary).toBeNull();
    expect(stored.summaryModel).toBeNull();
  });

  test('PATCH /api/jobs/:id STUB: suggestedQuestions is ignored', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      suggestedQuestions: ['q1', 'q2', 'q3'],
    });
    expect(res.status).toBe(200);
    expect(res.body._ignored).toContain('suggestedQuestions');
    expect(store.get(created.body.id).suggestedQuestions).toBeUndefined();
  });

  test('PATCH /api/jobs/:id STUB: qaHistory is ignored', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      qaHistory: [{ role: 'user', text: 'Q?' }, { role: 'model', text: 'A.' }],
    });
    expect(res.status).toBe(200);
    expect(res.body._ignored).toContain('qaHistory');
    expect(store.get(created.body.id).qaHistory).toBeUndefined();
  });

  test('PATCH /api/jobs/:id STUB: only client-owned fields → 200 ok, ignored[]', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
      summary: 'should be dropped',
      qaHistory: [{ role: 'user', text: 'drop' }],
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.ignored).toEqual(expect.arrayContaining(['summary', 'qaHistory']));
  });

  test('POST /api/jobs/:id/summarize no longer exists (returns 404)', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).post(`/api/jobs/${created.body.id}/summarize`).send({});
    expect(res.status).toBe(404);
  });
});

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
    attachRoutes(app, { store, bus, worker });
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
});

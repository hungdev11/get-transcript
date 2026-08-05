const fs = require('fs');
const path = require('path');
const os = require('os');
const { JobStore } = require('../src/queue/store');

describe('JobStore', () => {
  let tmpDir, store;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobstore-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('add gán id và status mặc định queued', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    expect(job.id).toBeDefined();
    expect(job.status).toBe('queued');
    expect(job.createdAt).toBeDefined();
  });

  test('update thay đổi status', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, { status: 'fetching' });
    expect(store.get(job.id).status).toBe('fetching');
  });

  test('persist ra file', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    const file = path.join(tmpDir, 'jobs.json');
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(content.find(j => j.id === job.id)).toBeDefined();
  });

  test('_save không persist transcriptText (RAM-only)', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, {
      status: 'done',
      transcriptText: 'should not be persisted',
      transcriptSegments: [{ start: 0, duration: 1, text: 'hi' }],
    });
    const file = path.join(tmpDir, 'jobs.json');
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    const persisted = content.find(j => j.id === job.id);
    expect(persisted).toBeDefined();
    expect(persisted.transcriptText).toBeUndefined();
    // transcriptSegments vẫn persist (chỉ transcriptText bị strip)
    expect(persisted.transcriptSegments).toBeDefined();
    // Vẫn còn trong RAM
    expect(store.get(job.id).transcriptText).toBe('should not be persisted');
  });

  test('init load lại từ file', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    const store2 = new JobStore(store.filePath);
    await store2.init();
    expect(store2.get(job.id).url).toBe('https://youtu.be/abc');
  });

  test('init chuyển job fetching/waiting về queued', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, { status: 'fetching' });
    const store2 = new JobStore(store.filePath);
    await store2.init();
    expect(store2.get(job.id).status).toBe('queued');
  });

  test('delete xóa job', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.delete(job.id);
    expect(store.get(job.id)).toBeUndefined();
  });

  test('list trả về mảng jobs', async () => {
    await store.add({ url: 'https://youtu.be/a' });
    await store.add({ url: 'https://youtu.be/b' });
    expect(store.list().length).toBe(2);
  });

  test('setBlockedResume chuyển blocked và queued về queued', async () => {
    const j1 = await store.add({ url: 'https://youtu.be/a' });
    const j2 = await store.add({ url: 'https://youtu.be/b' });
    await store.update(j1.id, { status: 'blocked' });
    await store.update(j2.id, { status: 'queued' });
    const resumed = await store.setBlockedResume([j1.id, j2.id]);
    expect(resumed).toBe(2);
    expect(store.get(j1.id).status).toBe('queued');
  });

  test('init revert done job về error nếu transcriptPath không tồn tại', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, {
      status: 'done',
      transcriptPath: path.join(tmpDir, 'missing.txt'),
      transcriptText: 'old text',
      transcriptSegments: [{ start: 0, duration: 1, text: 'hi' }],
    });
    expect(store.get(job.id).status).toBe('done');

    const store2 = new JobStore(store.filePath);
    await store2.init();
    const reloaded = store2.get(job.id);
    expect(reloaded.status).toBe('error');
    expect(reloaded.error).toContain('File transcript đã bị mất');
    expect(reloaded.transcriptPath).toBeNull();
    expect(reloaded.transcriptText).toBeNull();
    expect(reloaded.transcriptSegments).toBeNull();
    expect(reloaded.progress).toBe(0);
  });

  test('init giữ nguyên done job nếu transcriptPath còn tồn tại', async () => {
    const realPath = path.join(tmpDir, 'real.txt');
    await fs.promises.writeFile(realPath, 'real content', 'utf8');
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, {
      status: 'done',
      transcriptPath: realPath,
    });

    const store2 = new JobStore(store.filePath);
    await store2.init();
    expect(store2.get(job.id).status).toBe('done');
    expect(store2.get(job.id).transcriptPath).toBe(realPath);
  });

  test('concurrent _save calls serialize without ENOENT (race regression)', async () => {
    // Regression: previously _save() was unsynchronized. Two concurrent
    // updates (e.g. progress tick + onChunkDone during chunked Whisper)
    // would race writeFile→rename and the second rename would fail with
    // ENOENT because the first rename already moved the tmp file away.
    const job = await store.add({ url: 'https://youtu.be/abc' });
    const file = path.join(tmpDir, 'jobs.json');

    // Fire many concurrent updates. Without serialization, this reliably
    // reproduces ENOENT on rename within 2-3 iterations.
    const updates = [];
    for (let i = 0; i < 20; i++) {
      updates.push(store.update(job.id, { progress: i, etaSeconds: i }));
    }
    await expect(Promise.all(updates)).resolves.toBeDefined();

    // File must be valid JSON and contain the job with the last write.
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    const persisted = content.find(j => j.id === job.id);
    expect(persisted).toBeDefined();
    expect(persisted.progress).toBe(19);
    expect(persisted.etaSeconds).toBe(19);
    // No .tmp leftover — rename succeeded cleanly on every call.
    expect(fs.existsSync(file + '.tmp')).toBe(false);
  });
});

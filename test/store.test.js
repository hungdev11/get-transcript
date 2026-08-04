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
});

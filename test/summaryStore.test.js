const fs = require('fs');
const path = require('path');
const os = require('os');
const { SummaryStore } = require('../src/storage/summaryStore');
const { parseSummaryFile, serialiseSummaryFile } = require('../src/storage/parser');

describe('SummaryStore + parser', () => {
  let tmpDir;
  let store;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-'));
    store = new SummaryStore(tmpDir);
    await store.init();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('setSummary writes file and get() returns parsed record', async () => {
    await store.setSummary('abc12345', {
      url: 'https://youtu.be/x',
      title: 'Test title',
      createdAt: '2026-08-01T10:00:00.000Z',
      summary: '# Heading\nbody text',
      summaryModel: 'gemini-2.0-flash',
      summaryPrompt: 'tldr',
      summarizedAt: '2026-08-06T07:14:22.123Z',
    });

    expect(store.has('abc12345')).toBe(true);
    const rec = store.get('abc12345');
    expect(rec.id).toBe('abc12345');
    expect(rec.url).toBe('https://youtu.be/x');
    expect(rec.title).toBe('Test title');
    expect(rec.summary).toBe('# Heading\nbody text');
    expect(rec.summaryModel).toBe('gemini-2.0-flash');
    expect(rec.summaryPrompt).toBe('tldr');
    expect(rec.summarizedAt).toBe('2026-08-06T07:14:22.123Z');
    expect(rec.qaHistory).toEqual([]);
    expect(rec.suggestedQuestions).toEqual([]);

    // File exists on disk and parses back identically
    const onDisk = await fs.promises.readFile(path.join(tmpDir, 'abc12345.txt'), 'utf8');
    const reparsed = parseSummaryFile(onDisk);
    expect(reparsed.summary).toBe('# Heading\nbody text');
    expect(reparsed.title).toBe('Test title');
  });

  test('get returns null for unknown jobId', () => {
    expect(store.get('nope')).toBeNull();
    expect(store.has('nope')).toBe(false);
  });

  test('appendQa preserves order with timestamps and re-reads correctly', async () => {
    await store.setSummary('a1b2c3d4', {
      url: 'u',
      title: 't',
      summary: 'S',
      summaryModel: 'm',
      summaryPrompt: 'p',
      summarizedAt: '2026-08-06T00:00:00.000Z',
    });

    await store.appendQa('a1b2c3d4', {
      user: { role: 'user', text: 'Q1', ts: '2026-08-06T01:00:00.000Z' },
      model: { role: 'model', text: 'A1', ts: '2026-08-06T01:00:02.000Z' },
    });
    await store.appendQa('a1b2c3d4', {
      user: { role: 'user', text: 'Q2', ts: '2026-08-06T02:00:00.000Z' },
      model: { role: 'model', text: 'A2', ts: '2026-08-06T02:00:02.000Z' },
    });

    const rec = store.get('a1b2c3d4');
    expect(rec.qaHistory).toHaveLength(4);
    expect(rec.qaHistory.map((t) => t.role)).toEqual(['user', 'model', 'user', 'model']);
    expect(rec.qaHistory.map((t) => t.text)).toEqual(['Q1', 'A1', 'Q2', 'A2']);

    // Re-parse from disk to verify file integrity
    const onDisk = await fs.promises.readFile(path.join(tmpDir, 'a1b2c3d4.txt'), 'utf8');
    const reparsed = parseSummaryFile(onDisk);
    expect(reparsed.qaHistory).toEqual(rec.qaHistory);
  });

  test('setSuggested replaces the array', async () => {
    await store.setSummary('job0001', {
      url: 'u',
      title: 't',
      summary: 'S',
      summaryModel: 'm',
      summaryPrompt: 'p',
      summarizedAt: '2026-08-06T00:00:00.000Z',
      suggestedQuestions: ['old1', 'old2', 'old3'],
    });
    expect(store.get('job0001').suggestedQuestions).toEqual(['old1', 'old2', 'old3']);

    await store.setSuggested('job0001', ['new1', 'new2']);
    expect(store.get('job0001').suggestedQuestions).toEqual(['new1', 'new2']);

    // Persisted to disk too
    const onDisk = await fs.promises.readFile(path.join(tmpDir, 'job0001.txt'), 'utf8');
    const reparsed = parseSummaryFile(onDisk);
    expect(reparsed.suggestedQuestions).toEqual(['new1', 'new2']);
  });

  test('delete removes the file and the record', async () => {
    await store.setSummary('del0001', { url: 'u', title: 't', summary: 'S', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: '2026-08-06T00:00:00.000Z' });
    expect(store.has('del0001')).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'del0001.txt'))).toBe(true);

    await store.delete('del0001');
    expect(store.has('del0001')).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'del0001.txt'))).toBe(false);
  });

  test('delete is idempotent for missing file', async () => {
    await expect(store.delete('never-existed')).resolves.toBe(true);
  });

  test('count reflects number of files after multiple writes', async () => {
    expect(store.count()).toBe(0);
    await store.setSummary('jobaa01', { url: 'u', title: 't', summary: 'S', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: '2026-08-06T00:00:00.000Z' });
    await store.setSummary('jobaa02', { url: 'u', title: 't', summary: 'S', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: '2026-08-06T00:00:00.000Z' });
    await store.setSummary('jobaa03', { url: 'u', title: 't', summary: 'S', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: '2026-08-06T00:00:00.000Z' });
    expect(store.count()).toBe(3);
  });

  test('concurrent setSummary on the same jobId — file stays parseable, final state is one of the writes', async () => {
    const writes = [];
    for (let i = 0; i < 5; i++) {
      writes.push(store.setSummary('racejob', {
        url: `u-${i}`,
        title: `t-${i}`,
        summary: `summary number ${i}`,
        summaryModel: 'm',
        summaryPrompt: 'p',
        summarizedAt: '2026-08-06T00:00:00.000Z',
      }));
    }
    await Promise.all(writes);

    // File exists and parses cleanly
    expect(fs.existsSync(path.join(tmpDir, 'racejob.txt'))).toBe(true);
    const onDisk = await fs.promises.readFile(path.join(tmpDir, 'racejob.txt'), 'utf8');
    const reparsed = parseSummaryFile(onDisk);
    expect(reparsed).not.toBeNull();
    expect(reparsed.summary).toMatch(/^summary number [0-4]$/);
    // In-memory record matches on-disk state
    expect(store.get('racejob').summary).toBe(reparsed.summary);
  });

  test('concurrent appendQa on the same jobId — all 10 turns persist in submission order', async () => {
    await store.setSummary('qarace1', { url: 'u', title: 't', summary: 'S', summaryModel: 'm', summaryPrompt: 'p', summarizedAt: '2026-08-06T00:00:00.000Z' });

    const appends = [];
    for (let i = 0; i < 10; i++) {
      appends.push(store.appendQa('qarace1', {
        user: { role: 'user', text: `Q${i}`, ts: `2026-08-06T00:00:0${i}.000Z` },
        model: { role: 'model', text: `A${i}`, ts: `2026-08-06T00:00:1${i}.000Z` },
      }));
    }
    await Promise.all(appends);

    const rec = store.get('qarace1');
    expect(rec.qaHistory).toHaveLength(20);
    // Each user turn has its expected number
    const userTurns = rec.qaHistory.filter((t) => t.role === 'user');
    expect(userTurns).toHaveLength(10);
    expect(userTurns.map((t) => t.text)).toEqual([
      'Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9',
    ]);

    // File re-parses to the same record
    const onDisk = await fs.promises.readFile(path.join(tmpDir, 'qarace1.txt'), 'utf8');
    const reparsed = parseSummaryFile(onDisk);
    expect(reparsed.qaHistory).toHaveLength(20);
  });

  test('init() ignores leftover .tmp files and indexes only canonical .txt files', async () => {
    // Pre-populate dir with mixed files
    await fs.promises.writeFile(path.join(tmpDir, 'real0001.txt'), '# get_transcript summary v1\nid: real0001\nurl: u\ntitle: t\ncreatedAt: c\nsummarizedAt: s\nmodel: m\nprompt: p\nschemaVersion: 1\n\n===== SUMMARY =====\nS\n\n===== QA =====\n\n===== SUGGESTED =====\n', 'utf8');
    await fs.promises.writeFile(path.join(tmpDir, 'stale0001.txt.tmp'), 'partial write that never renamed', 'utf8');
    await fs.promises.writeFile(path.join(tmpDir, 'orphan.txt'), 'unrelated', 'utf8');

    const fresh = new SummaryStore(tmpDir);
    const { indexed, skipped } = await fresh.init();
    expect(indexed).toBe(1);
    expect(fresh.has('real0001')).toBe(true);
    expect(fresh.has('stale0001')).toBe(false);
    expect(fresh.count()).toBe(1);
    // skipped includes .tmp + .txt (unrelated) — at least 2
    expect(skipped).toBeGreaterThanOrEqual(2);
  });

  test('parser tolerates missing optional sections (no SUGGESTED, no QA) and trailing whitespace', async () => {
    const minimal = [
      '# get_transcript summary v1',
      'id: tiny0001',
      'url: u',
      'title: t',
      'createdAt: c',
      'summarizedAt: s',
      'model: m',
      'prompt: p',
      'schemaVersion: 1',
      '',
      '===== SUMMARY =====',
      'Just a summary.',
      '', // trailing blank
    ].join('\n');

    const parsed = parseSummaryFile(minimal);
    expect(parsed).not.toBeNull();
    expect(parsed.summary).toBe('Just a summary.');
    expect(parsed.qaHistory).toEqual([]);
    expect(parsed.suggestedQuestions).toEqual([]);
  });

  test('parser tolerates unknown extra header keys and preserves them', async () => {
    const txt = [
      '# get_transcript summary v1',
      'id: extr0001',
      'url: u',
      'title: t',
      'createdAt: c',
      'summarizedAt: s',
      'model: m',
      'prompt: p',
      'schemaVersion: 1',
      'authorNotes: my future self will read this',
      'futureKey: anything',
      '',
      '===== SUMMARY =====',
      'S',
      '',
      '===== QA =====',
      '',
      '===== SUGGESTED =====',
      '',
    ].join('\n');

    const parsed = parseSummaryFile(txt);
    expect(parsed.extra).toEqual({
      authorNotes: 'my future self will read this',
      futureKey: 'anything',
    });
  });

  test('validateJobId rejects path-traversal-ish inputs', () => {
    expect(() => SummaryStore.validateJobId('../etc/passwd')).toThrow(/Invalid jobId/);
    expect(() => SummaryStore.validateJobId('a/b')).toThrow(/Invalid jobId/);
    expect(() => SummaryStore.validateJobId('')).toThrow(/Invalid jobId/);
    expect(() => SummaryStore.validateJobId('a'.repeat(65))).toThrow(/Invalid jobId/);
    expect(() => SummaryStore.validateJobId('valid-id_123')).not.toThrow();
  });

  test('serialise + parse round-trip preserves all sections', () => {
    const record = {
      id: 'rt000001',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: 'Never Gonna Give You Up',
      createdAt: '2026-08-01T10:00:00.000Z',
      summarizedAt: '2026-08-06T07:14:22.123Z',
      summaryModel: 'gemini-2.0-flash',
      summaryPrompt: 'tl',
      schemaVersion: 1,
      extra: { authorNotes: 'future self' },
      summary: '# Heading\n- bullet 1\n- bullet 2',
      qaHistory: [
        { role: 'user', text: 'Q1', ts: '2026-08-06T07:15:01.500Z' },
        { role: 'model', text: 'A1 with\nnewline', ts: '2026-08-06T07:15:04.220Z' },
      ],
      suggestedQuestions: ['q1', 'q2'],
    };

    const txt = serialiseSummaryFile(record);
    const reparsed = parseSummaryFile(txt);
    expect(reparsed.id).toBe(record.id);
    expect(reparsed.summary).toBe(record.summary);
    expect(reparsed.qaHistory).toEqual([
      { role: 'user', text: 'Q1', ts: '2026-08-06T07:15:01.500Z' },
      { role: 'model', text: 'A1 with\nnewline', ts: '2026-08-06T07:15:04.220Z' },
    ]);
    expect(reparsed.suggestedQuestions).toEqual(['q1', 'q2']);
    expect(reparsed.extra).toEqual({ authorNotes: 'future self' });
  });
});
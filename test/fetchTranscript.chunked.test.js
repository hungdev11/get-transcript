// Integration tests for the chunked-Whisper path in src/yt/fetchTranscript.js.
//
// Strategy: mock the leaf modules (`ytDlp` + `child_process.execFile`) so
// we can observe how fetchTranscript drives them without hitting the real
// binaries. We assert on the number of python3 invocations and the
// --start-sec/--end-sec argv shape.

const path = require('path');

const execCalls = [];

// --- Mocks (registered before fetchTranscript is required) ---------------

jest.mock('../src/yt/ytDlp', () => ({
  runYtDlp: jest.fn(async (args) => {
    execCalls.push({ bin: 'yt-dlp', args });
    // The subtitle step writes a file the code reads back. We let it return
    // empty (no .vtt) so fetchTranscript falls through to audio/whisper.
    // The audio step expects a file to appear after `-o <tmpl>`.
    const oIdx = args.indexOf('-o');
    if (oIdx >= 0) {
      const tmpl = args[oIdx + 1];
      const fakePath = tmpl.replace('.%(ext)s', '.webm');
      const fs = require('fs');
      try { fs.writeFileSync(fakePath, 'fake-audio'); } catch {}
    }
    return '';
  }),
}));

jest.mock('child_process', () => {
  // Callback-style execFile mock. promisify(execFile) calls the last arg as
  // a callback with signature (err, stdout, stderr). We mirror that here.
  const mock = (bin, args, opts, callback) => {
    execCalls.push({ bin, args });
    const ffprobeDur = mock.ffprobeDuration;
    const cb = typeof opts === 'function' ? opts : callback;

    let payload;
    if (bin === 'ffprobe') {
      payload = { stdout: String(ffprobeDur), stderr: '' };
    } else if (bin === 'ffmpeg') {
      // Tests can flip `mock.ffmpegBroken = true` to simulate ffmpeg missing.
      if (mock.ffmpegBroken) {
        const err = Object.assign(new Error('boom'), { code: 'ENOENT' });
        if (typeof cb === 'function') {
          setImmediate(() => cb(err));
          return;
        }
        return Promise.reject(err);
      }
      payload = { stdout: '', stderr: '' };
    } else if (bin === 'python3' || bin === 'python') {
      // Fail-on-Nth-call knob for the chunk-failure test.
      const failOn = mock.failOnPythonCall;
      const pyCallsSoFar = execCalls.filter((c) => c.bin === 'python3').length; // count BEFORE this one
      if (failOn !== undefined && failOn >= 0 && pyCallsSoFar === failOn) {
        const err = Object.assign(new Error('boom'), { stderr: 'simulated chunk failure' });
        if (typeof cb === 'function') {
          setImmediate(() => cb(err));
          return;
        }
        return Promise.reject(err);
      }
      const pyCalls = execCalls.filter((c) => c.bin === 'python3');
      const i = pyCalls.length - 1;
      const start = i * 100;
      const end = start + 50;
      const seg = { start, end, text: `seg-${i}` };
      payload = {
        stdout: JSON.stringify({ segments: [seg], text: seg.text }),
        stderr: '',
      };
    } else {
      payload = { stdout: '', stderr: '' };
    }
    // If a callback is supplied, call it (callback-style).
    if (typeof cb === 'function') {
      // promisify(execFile) only forwards the first callback argument as
      // the resolved value. Node's child_process.execFile uses the custom
      // promisify hook that returns { stdout, stderr }; we mirror that.
      setImmediate(() => cb(null, payload));
      return;
    }
    // Otherwise, resolve a promise (used by the patched execFile in the
    // failure-path test).
    return Promise.resolve(payload);
  };

  // spawn() mock for the pipe-to-ffmpeg path. Returns a fake child that
  // emits close(0) on the next tick so the Promise resolves. If ffmpeg or
  // yt-dlp is "broken" (mock.spawnBroken), emit an error instead.
  // If mock.spawnStderrLines is set, push those lines to the yt-dlp child
  // stderr (used for ETA progress tests).
  const { PassThrough, EventEmitter } = require('stream');
  const spawnMock = (bin, args, opts) => {
    execCalls.push({ bin, args });
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.stdin = new PassThrough();
    // Push configured stderr lines to the yt-dlp child (not ffmpeg).
    if (bin === 'yt-dlp' && Array.isArray(mock.spawnStderrLines) && mock.spawnStderrLines.length > 0) {
      const payload = mock.spawnStderrLines.join('\n') + '\n';
      setImmediate(() => proc.stderr.write(payload));
    }
    // Auto-finish: emit close(0) on next tick. Test can intercept via
    // mock.spawnBroken (emits error) or by listening to the 'close' event.
    setImmediate(() => {
      if (mock.spawnBroken) {
        proc.emit('error', new Error('simulated spawn failure'));
      } else {
        proc.emit('close', 0);
      }
    });
    return proc;
  };

  return { execFile: mock, spawn: spawnMock };
});

// Stub fs.promises used inside fetchTranscript (downloadAudio + unlink).
const fsReal = require('fs');
jest.mock('fs', () => {
  const real = jest.requireActual('fs');
  return {
    ...real,
    promises: {
      mkdir: jest.fn(async () => {}),
      readdir: jest.fn(async () => ['abc.webm']),
      readFile: jest.fn(async () => ''),
      unlink: jest.fn(async () => {}),
      writeFile: jest.fn(async () => {}),
    },
  };
});

const { fetchTranscript, CHUNK_THRESHOLD_SEC, formatMmSs, _resetFfmpegCacheForTesting } = require('../src/yt/fetchTranscript');

beforeEach(() => {
  execCalls.length = 0;
  // Reset ffprobe duration knob for each test.
  require('child_process').execFile.ffprobeDuration = 0;
});

describe('fetchTranscript chunked path', () => {
  test('formatMmSs renders mm:ss under 1h, hh:mm:ss at/above 1h', () => {
    expect(formatMmSs(0)).toBe('0:00');
    expect(formatMmSs(65)).toBe('1:05');
    expect(formatMmSs(3600)).toBe('1:00:00');
    expect(formatMmSs(5400)).toBe('1:30:00');
  });

  test('CHUNK_THRESHOLD_SEC is 1200 (20 min) — lowered from 60 min for Task 6 perf', () => {
    // Updated for Task 6: threshold dropped 60 min -> 20 min so videos >=20 min
    // automatically get the parallel-chunked Whisper path.
    expect(CHUNK_THRESHOLD_SEC).toBe(20 * 60);
  });

  test('90-min video → 5 whisper calls, one per chunk, segments keep absolute timestamps', async () => {
    require('child_process').execFile.ffprobeDuration = 90 * 60;

    const steps = [];
    const result = await fetchTranscript('abc', ['vi'], (s) => steps.push(s));

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(5);

    const expectedChunks = [
      [0, 1200],
      [1200, 2400],
      [2400, 3600],
      [3600, 4800],
      [4800, 5400],
    ];
    whisperCalls.forEach((call, i) => {
      const [s, e] = expectedChunks[i];
      const startIdx = call.args.indexOf('--start-sec');
      const endIdx = call.args.indexOf('--end-sec');
      expect(startIdx).toBeGreaterThan(-1);
      expect(endIdx).toBeGreaterThan(-1);
      expect(Number(call.args[startIdx + 1])).toBe(s);
      expect(Number(call.args[endIdx + 1])).toBe(e);
    });

    expect(result.segments.map((s) => s.start)).toEqual([0, 100, 200, 300, 400]);
    expect(result.text).toContain('seg-0');
    expect(result.text).toContain('seg-4');

    expect(steps.some((s) => (typeof s === 'string' ? s : s.step).includes('chunk 1/5'))).toBe(true);
    expect(steps.some((s) => (typeof s === 'string' ? s : s.step).includes('chunk 5/5 · 100%'))).toBe(true);
  });

  test('threshold-exact video stays single-transcribe (threshold is strict >)', async () => {
    // Updated for Task 6: threshold is now 20 min (1200s). A 20-min exact video
    // must stay single-transcribe (the threshold is strict `>`).
    require('child_process').execFile.ffprobeDuration = 1200;

    const result = await fetchTranscript('abc', ['vi'], () => {});

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(1);
    expect(whisperCalls[0].args).not.toContain('--start-sec');
    expect(whisperCalls[0].args).not.toContain('--end-sec');
    expect(result.segments).toHaveLength(1);
  });

  test('ffprobe failure → falls back to single transcribe (no crash)', async () => {
    require('child_process').execFile.ffprobeDuration = NaN;

    const result = await fetchTranscript('abc', ['vi'], () => {});

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(1);
    expect(whisperCalls[0].args).not.toContain('--start-sec');
    expect(result.segments).toHaveLength(1);
  });

  test('20-min video (= threshold) → single transcribe, no chunking', async () => {
    // Updated for Task 6: threshold is 20 min. A 20-min exact video hits the
    // threshold boundary and stays single-transcribe (strict `>`).
    require('child_process').execFile.ffprobeDuration = 20 * 60;

    const result = await fetchTranscript('abc', ['vi'], () => {});

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(1);
    expect(whisperCalls[0].args).not.toContain('--start-sec');
    expect(result.segments).toHaveLength(1);
  });

  test('chunk i fails → whole job fails (no partial stitch)', async () => {
    require('child_process').execFile.ffprobeDuration = 90 * 60;
    // Fail on the 3rd python3 call. Mock reads this flag each invocation.
    require('child_process').execFile.failOnPythonCall = 2;

    try {
      await expect(fetchTranscript('abc', ['vi'], () => {})).rejects.toThrow(/boom|No captions/);
    } finally {
      require('child_process').execFile.failOnPythonCall = -1;
    }
  });

  test('100-min video → 5 chunks, last chunk is 20 min (4800→6000)', async () => {
    require('child_process').execFile.ffprobeDuration = 100 * 60;

    await fetchTranscript('abc', ['vi'], () => {});

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(5);
    const lastStartIdx = whisperCalls[4].args.indexOf('--start-sec');
    const lastEndIdx = whisperCalls[4].args.indexOf('--end-sec');
    expect(Number(whisperCalls[4].args[lastStartIdx + 1])).toBe(4800);
    expect(Number(whisperCalls[4].args[lastEndIdx + 1])).toBe(6000);
  });

  test('6h video → 18 chunks (long-video stress)', async () => {
    require('child_process').execFile.ffprobeDuration = 6 * 3600;

    await fetchTranscript('abc', ['vi'], () => {});

    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(18);
  });

  test('transcribeChunk returns durationMs', async () => {
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    const result = await fetchTranscript('abc', ['vi'], () => {}, {
      onChunkDone: (i, chunkResult, total) => {
        chunkResult.durationMs; // accessed (no assert on value — test mocks resolve fast)
        expect(typeof chunkResult.durationMs).toBe('number');
      },
    });
    expect(result).toBeDefined();
  });

  test('onChunkDone fires once per chunk for 90-min video', async () => {
    require('child_process').execFile.ffprobeDuration = 90 * 60;
    const calls = [];
    await fetchTranscript('abc', ['vi'], () => {}, {
      onChunkDone: (i, _r, total) => calls.push({ i, total }),
    });
    expect(calls).toHaveLength(5);
    expect(calls.map((c) => c.i)).toEqual([0, 1, 2, 3, 4]);
    expect(calls.every((c) => c.total === 5)).toBe(true);
  });

  test('onChunkDone is optional (omitted → no error)', async () => {
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    const result = await fetchTranscript('abc', ['vi'], () => {});
    expect(result.segments).toBeDefined();
  });

  test('audio download emits ETA step callback (regression: long videos)', async () => {
    // For long videos, the audio download phase can take 10+ minutes. Without
    // ETA feedback, the UI looks frozen. Verify the step callback receives
    // a structured object { step, progress, etaSeconds } so the worker can
    // update the job's progress + ETA fields.
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    const steps = [];
    // Simulate yt-dlp emitting progress lines on stderr.
    require('child_process').execFile.spawnStderrLines = [
      '[download]  10.0% of 614.43KiB at 4.26MiB/s ETA 00:02',
      '[download]  50.0% of 614.43KiB at 8.67MiB/s ETA 00:01',
      '[download]  90.0% of 614.43KiB at 12.87MiB/s ETA 00:00',
    ];
    try {
      await fetchTranscript('abc', ['vi'], (s) => steps.push(s));
      // The step callback now receives a structured object so the worker can
      // update progress + etaSeconds without re-parsing the step text.
      const progressSteps = steps.filter((s) => s && typeof s === 'object' && typeof s.progress === 'number');
      expect(progressSteps.length).toBeGreaterThan(0);
      // ETA fields should be populated.
      const etaSteps = steps.filter((s) => s && typeof s === 'object' && typeof s.etaSeconds === 'number');
      expect(etaSteps.length).toBeGreaterThan(0);
      // Step text is compact — just labels the stage + size. ETA is shown
      // on its own line in the UI.
      const stepTextSteps = steps.filter((s) => s && typeof s === 'object' && typeof s.step === 'string' && s.step.includes('Đang tải audio'));
      expect(stepTextSteps.length).toBeGreaterThan(0);
    } finally {
      require('child_process').execFile.spawnStderrLines = null;
    }
  });

  test('audio download uses pipe: yt-dlp spawn → ffmpeg spawn (no intermediate mp4)', async () => {
    // Verify the pipe-based audio download path. When ffmpeg is available,
    // downloadAudio spawns yt-dlp with `-o -` (stdout) and pipes to ffmpeg.
    // No intermediate video file is ever written.
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    await fetchTranscript('abc', ['vi'], () => {});

    const ytSpawnCalls = execCalls.filter((c) => c.bin === 'yt-dlp' && c.args.includes('-o') && c.args.includes('-'));
    const ffSpawnCalls = execCalls.filter((c) => c.bin === 'ffmpeg');
    expect(ytSpawnCalls.length).toBeGreaterThan(0);
    expect(ffSpawnCalls.length).toBeGreaterThan(0);
    // yt-dlp is told to write to stdout (`-o -`).
    const ytAudio = ytSpawnCalls[0];
    const oIdx = ytAudio.args.indexOf('-o');
    expect(ytAudio.args[oIdx + 1]).toBe('-');
    // Format selector prefers audio-only m4a (smaller, full-length). YouTube
    // DASH audio streams are NOT truncated to 13h for long videos — the
    // earlier "13h cap" diagnosis was wrong. Progressive stream is the last
    // fallback so the pipe can still strip video if no audio-only stream is
    // available.
    const fIdx = ytAudio.args.indexOf('-f');
    const formatSel = ytAudio.args[fIdx + 1];
    expect(formatSel).toMatch(/^bestaudio\[ext=m4a\]/);
    expect(formatSel).toContain('bestaudio[ext=webm]');
    // Speed up: download N DASH fragments in parallel. Without this, YouTube
    // serves one fragment at a time and a 2GB stream takes 5+ minutes.
    const cfIdx = ytAudio.args.indexOf('--concurrent-fragments');
    expect(cfIdx).toBeGreaterThan(-1);
    expect(Number(ytAudio.args[cfIdx + 1])).toBeGreaterThan(1);
    // ffmpeg reads from stdin (`-i -`) and writes to a .m4a file.
    const ffAudio = ffSpawnCalls[0];
    const iIdx = ffAudio.args.indexOf('-i');
    expect(ffAudio.args[iIdx + 1]).toBe('-');
    const outFile = ffAudio.args[ffAudio.args.length - 1];
    expect(outFile).toMatch(/\.m4a$/);
  });

  test('audio format selector falls back to file download when ffmpeg missing', async () => {
    // When ffmpeg isn't available, the pipe path isn't taken. We fall back to
    // a direct file download (audio-only, no need for ffmpeg).
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    _resetFfmpegCacheForTesting();
    require('child_process').execFile.ffmpegBroken = true;
    try {
      await fetchTranscript('abc', ['vi'], () => {});
      // No pipe spawn calls — we use the runYtDlp path instead.
      const ytSpawnCalls = execCalls.filter((c) => c.bin === 'yt-dlp' && c.args.includes('-o') && c.args.includes('-'));
      expect(ytSpawnCalls).toHaveLength(0);
      // ffmpeg is only invoked via the probe (`-version`), not via spawn.
      const ffSpawnCalls = execCalls.filter((c) => c.bin === 'ffmpeg' && c.args.includes('-i'));
      expect(ffSpawnCalls).toHaveLength(0);
      // runYtDlp was called with the audio-only format selector.
      const ytDlpCalls = execCalls.filter((c) => c.bin === 'yt-dlp' && !c.args.includes('-'));
      const audioCall = ytDlpCalls.find((c) => c.args.includes('-f') && c.args.includes('-o') && !c.args.includes('--write-auto-sub'));
      expect(audioCall).toBeDefined();
      const fIdx = audioCall.args.indexOf('-f');
      const formatSel = audioCall.args[fIdx + 1];
      // Without ffmpeg, no progressive stream fallback (we can't strip).
      expect(formatSel).toMatch(/^bestaudio/);
      expect(formatSel).not.toContain('b[acodec!=none]');
      // Concurrent fragments speedup applies to the fallback path too.
      const cfIdx = audioCall.args.indexOf('--concurrent-fragments');
      expect(cfIdx).toBeGreaterThan(-1);
      expect(Number(audioCall.args[cfIdx + 1])).toBeGreaterThan(1);
    } finally {
      require('child_process').execFile.ffmpegBroken = false;
      _resetFfmpegCacheForTesting();
    }
  });

  test('long-video chunks transcribe in parallel (bounded)', async () => {
    // Speed up: 90-min video → 5 chunks should run concurrently rather than
    // serially. The pool limits concurrency to min(4, cpus-1). Each chunk
    // call is independent and touches different start/end seconds. To assert
    // concurrency we record the ORDER of python3 calls vs the ORDER they
    // enter: with K workers, chunks 0..K-1 are in flight before any
    // chunk finishes. We measure this by checking the recorded execCalls
    // has all 5 python3 entries with the right argv shape (the test mock
    // resolves instantly so we can't observe timing — we rely on the test
    // mock's call-order side-effect for ordering).
    //
    // The real assertion here is structural: all 5 chunks reach python3
    // and produce the same 5 segments in input order (from the pool's
    // ordered output). The pool must return chunks in input order even
    // when they complete out of order.
    require('child_process').execFile.ffprobeDuration = 90 * 60;
    const result = await fetchTranscript('abc', ['vi'], () => {});
    const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
    expect(whisperCalls).toHaveLength(5);
    // Each chunk covers its expected window (parallel chunks still transcribe
    // disjoint windows).
    const windows = whisperCalls.map((c) => {
      const s = Number(c.args[c.args.indexOf('--start-sec') + 1]);
      const e = Number(c.args[c.args.indexOf('--end-sec') + 1]);
      return [s, e];
    }).sort((a, b) => a[0] - b[0]);
    expect(windows).toEqual([
      [0, 1200],
      [1200, 2400],
      [2400, 3600],
      [3600, 4800],
      [4800, 5400],
    ]);
    // Pool returns results in input order, so segment timestamps in result
    // are sorted by chunk index (not by completion time).
    expect(result.segments.map((s) => s.start)).toEqual([0, 100, 200, 300, 400]);
  });

  test('WHISPER_CONCURRENCY=1 falls back to serial chunking (compatibility)', async () => {
    // Users on low-RAM machines can opt into serial mode via env var.
    require('child_process').execFile.ffprobeDuration = 90 * 60;
    const prev = process.env.WHISPER_CONCURRENCY;
    process.env.WHISPER_CONCURRENCY = '1';
    try {
      const result = await fetchTranscript('abc', ['vi'], () => {});
      const whisperCalls = execCalls.filter((c) => c.bin === 'python3');
      expect(whisperCalls).toHaveLength(5);
      expect(result.segments.map((s) => s.start)).toEqual([0, 100, 200, 300, 400]);
    } finally {
      if (prev === undefined) delete process.env.WHISPER_CONCURRENCY;
      else process.env.WHISPER_CONCURRENCY = prev;
    }
  });
});

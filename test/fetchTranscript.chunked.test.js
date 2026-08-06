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
  return { execFile: mock };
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

  test('CHUNK_THRESHOLD_SEC is 3600 (60 min)', () => {
    expect(CHUNK_THRESHOLD_SEC).toBe(3600);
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

    expect(steps.some((s) => s.includes('chunk 1/5'))).toBe(true);
    expect(steps.some((s) => s.includes('chunk 5/5 · 100%'))).toBe(true);
  });

  test('60-min exact video stays single-transcribe (threshold is strict >)', async () => {
    require('child_process').execFile.ffprobeDuration = 3600;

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

  test('20-min video (≤60min) → single transcribe, no chunking', async () => {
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

  test('audio format selector uses progressive stream first (regression: long videos)', async () => {
    // YouTube caps DASH audio-only streams around 13h. For long videos the
    // pure bestaudio/best selector downloads a truncated manifest. Fix:
    // prefer the progressive (audio+video combined) stream which always
    // covers the full timeline. Strips to audio-only via ffmpeg post-process.
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    await fetchTranscript('abc', ['vi'], () => {});

    const ytDlpCalls = execCalls.filter((c) => c.bin === 'yt-dlp');
    // Audio call = has '-f' AND has '-o' AND does NOT have '--write-auto-sub'.
    const audioCall = ytDlpCalls.find((c) => c.args.includes('-f') && c.args.includes('-o') && !c.args.includes('--write-auto-sub'));
    expect(audioCall).toBeDefined();
    const fIdx = audioCall.args.indexOf('-f');
    const formatSel = audioCall.args[fIdx + 1];
    // Progressive (audio+video combined) MUST come first so long videos don't
    // get a truncated DASH audio-only stream.
    expect(formatSel).toMatch(/^b\[/);
    // Must not start with bare 'bestaudio/best' — that was the bug that
    // truncated long videos to ~13h.
    expect(formatSel).not.toMatch(/^bestaudio\/best$/);
  });

  test('audio format selector falls back to bestaudio when ffmpeg missing', async () => {
    // When ffmpeg isn't available, we can't post-process progressive→audio
    // and downloading the video stream would be wasteful. Fall back to
    // bestaudio (which can truncate very long videos but works for most).
    require('child_process').execFile.ffprobeDuration = 20 * 60;
    // Reset ffmpeg probe cache + force ffmpeg probe to fail.
    _resetFfmpegCacheForTesting();
    require('child_process').execFile.ffmpegBroken = true;
    try {
      await fetchTranscript('abc', ['vi'], () => {});
      const ytDlpCalls = execCalls.filter((c) => c.bin === 'yt-dlp');
      const audioCall = ytDlpCalls.find((c) => c.args.includes('-f') && c.args.includes('-o') && !c.args.includes('--write-auto-sub'));
      expect(audioCall).toBeDefined();
      const formatSel = audioCall.args[audioCall.args.indexOf('-f') + 1];
      // Fallback chain: bestaudio (audio-only, no video bytes wasted).
      expect(formatSel).toMatch(/^bestaudio/);
    } finally {
      require('child_process').execFile.ffmpegBroken = false;
      _resetFfmpegCacheForTesting();
    }
  });
});

const path = require('path');
const fs = require('fs').promises;
const os = require('os');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const { runYtDlp } = require('./ytDlp');
const { chunkPlan } = require('./chunkPlan');

const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const WHISPER_MODEL = process.env.WHISPER_MODEL || 'base';
const WHISPER_COMPUTE_TYPE = process.env.WHISPER_COMPUTE_TYPE || 'int8';
const WHISPER_SCRIPT = path.join(__dirname, '..', '..', 'tools', 'whisper_transcribe.py');
const AUDIO_DIR = path.join(process.cwd(), '.whisper_audio');
const SUB_DIR = path.join(process.cwd(), '.yt_subs');

// Threshold: only chunk when duration exceeds this. 20 minutes exactly stays single.
// Lowered from 60 min so videos >=20 min automatically get the parallel-chunked
// Whisper transcription path (which splits into 20-min chunks internally).
const CHUNK_THRESHOLD_SEC = 20 * 60;

// Parallel chunk transcription. Whisper is CPU-bound (faster-whisper uses
// CTranslate2 with multiple threads per call). For long videos (>60min) we
// split into 20-min chunks and run up to N in parallel. Limit is min(4,
// cpu count - 1) so we don't starve the system. User can override via
// WHISPER_CONCURRENCY env var (1 = serial, the old behavior).
function _defaultConcurrency() {
  const cpus = Math.max(1, (os.cpus() || []).length - 1);
  return Math.min(4, Math.max(1, cpus));
}
function _chunkConcurrency() {
  const env = Number(process.env.WHISPER_CONCURRENCY);
  if (Number.isFinite(env) && env >= 1) return Math.floor(env);
  return _defaultConcurrency();
}

// Bounded-concurrency Promise pool. Run `worker(item)` over each item with
// at most `limit` in flight. Returns results in the same order as `items`.
// Failures short-circuit: the first rejection rejects the whole pool.
function _pool(items, limit, worker) {
  const n = items.length;
  if (n === 0) return Promise.resolve([]);
  const out = new Array(n);
  let next = 0;
  let active = 0;
  let failed = false;
  return new Promise((resolve, reject) => {
    const launch = () => {
      if (failed) return;
      const i = next++;
      if (i >= n) return;
      active++;
      Promise.resolve()
        .then(() => worker(items[i], i))
        .then((v) => {
          out[i] = v;
          active--;
          if (next >= n && active === 0) resolve(out);
          else launch();
        })
        .catch((err) => {
          failed = true;
          reject(err);
        });
    };
    const k = Math.min(limit, n);
    for (let j = 0; j < k; j++) launch();
  });
}

// Parses two timestamp forms: HH:MM:SS.mmm  or  MM:SS.mmm
function parseVttTime(s) {
  const parts = s.split(':');
  let h = 0, m = 0, sec = 0;
  if (parts.length === 3) { [h, m, sec] = parts.map(parseFloat); }
  else if (parts.length === 2) { [m, sec] = parts.map(parseFloat); }
  else { sec = parseFloat(parts[0]); }
  return h * 3600 + m * 60 + sec;
}

// Parse a WebVTT body into {segments, text}. Strips HTML/VTT karaoke tags
// and collapses karaoke duplicates (yt-dlp emits many overlapping cues).
function parseVtt(vtt) {
  const lines = vtt.split(/\r?\n/);
  const cues = [];
  let i = 0;
  // Skip header up to first blank line
  while (i < lines.length && lines[i].trim() !== '') i++;
  while (i < lines.length) {
    while (i < lines.length && lines[i].trim() === '') i++;
    if (i >= lines.length) break;
    // Optional cue identifier line
    if (!/-->/.test(lines[i])) i++;
    if (i >= lines.length) break;
    const m = lines[i].match(/(?:(\d{1,2}):)?(\d{2}):(\d{2}\.\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2}\.\d{3})/);
    if (!m) { i++; continue; }
    const start = parseVttTime(`${m[1] || ''}${m[2]}:${m[3]}`);
    const end = parseVttTime(`${m[4] || ''}${m[5]}:${m[6]}`);
    i++;
    const textLines = [];
    while (i < lines.length && lines[i].trim() !== '') {
      let t = lines[i];
      // Strip karaoke timing tags <00:00:01.000> and <c>...</c> and other VTT tags
      t = t.replace(/<\d{1,2}:\d{2}:\d{2}\.\d{3}>/g, '');
      t = t.replace(/<\/?[^>]+>/g, '');
      // Strip HTML entities
      t = t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      textLines.push(t);
      i++;
    }
    const text = textLines.join(' ').trim();
    if (text) cues.push({ start, end, text });
  }
  // Deduplicate karaoke: if two consecutive cues have overlapping [start, end],
  // keep the one with the longer text (the more complete one).
  const deduped = [];
  for (const c of cues) {
    const last = deduped[deduped.length - 1];
    if (last && c.start < last.end - 0.05) {
      if (c.text.length > last.text.length) deduped[deduped.length - 1] = c;
    } else {
      deduped.push(c);
    }
  }
  const segments = deduped.map(c => ({
    start: c.start,
    duration: Math.max(0, c.end - c.start),
    text: c.text,
  }));
  const text = segments.map(s => s.text).join(' ').trim();
  return { segments, text };
}

async function downloadSubtitles(videoId, language, onStep) {
  if (onStep) onStep('Đang tải captions...');
  await fs.mkdir(SUB_DIR, { recursive: true });
  const outTemplate = path.join(SUB_DIR, `${videoId}.%(ext)s`);
  // Try manual + auto-generated subs. --write-auto-sub is critical for
  // videos that only have ASR (the user's case).
  await runYtDlp([
    '--no-playlist',
    '--skip-download',
    '--write-auto-sub',
    '--write-sub',
    '--sub-format', 'vtt',
    '--sub-langs', language || 'en',
    '--no-warnings',
    '-o', outTemplate,
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);
  // Find the .vtt file for this video
  const entries = await fs.readdir(SUB_DIR);
  for (const entry of entries) {
    if (entry.startsWith(videoId) && entry.endsWith('.vtt')) {
      const vttPath = path.join(SUB_DIR, entry);
      const vtt = await fs.readFile(vttPath, 'utf8');
      // Clean up
      try { await fs.unlink(vttPath); } catch {}
      return parseVtt(vtt);
    }
  }
  return null;
}

async function downloadAudio(videoId, onStep) {
  if (onStep) onStep('Đang tải audio...');
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  const outFile = path.join(AUDIO_DIR, `${videoId}.m4a`);
  // Format selector: prefer audio-only m4a (smaller, full-length). YouTube
  // DASH audio-only streams ARE full-length for all videos (no 13h cap — the
  // earlier "truncation" diagnosis was wrong). If m4a isn't available, fall
  // back to webm (audio-only), then progressive (audio+video combined).
  // With ffmpeg we can pipe the progressive stream and strip video in-flight.
  const hasFfmpeg = await checkFfmpeg();
  const fmt = hasFfmpeg
    // audio-only m4a > audio-only webm > progressive (needs ffmpeg to strip)
    ? 'bestaudio[ext=m4a]/bestaudio[ext=webm]/b[acodec!=none][vcodec!=none]/bestaudio/best'
    // without ffmpeg: audio-only m4a > audio-only webm > bestaudio. The
    // progressive stream would need post-process; just skip it.
    : 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best';
  if (hasFfmpeg) {
    try {
      await pipeToAudio(videoId, fmt, outFile, onStep);
      return outFile;
    } catch (err) {
      console.warn(`pipeToAudio failed for ${videoId}: ${err.message}. Falling back to file download.`);
      // Fall through to file-based path.
    }
  }
  // Fallback: download progressive stream to a file. Whisper can read the
  // mp4/webm container directly. Cleanup happens in fetchTranscript's
  // finally block via the returned path.
  const outTemplate = path.join(AUDIO_DIR, `${videoId}.%(ext)s`);
  await runYtDlp([
    '--no-playlist',
    '-f', fmt,
    '--newline',
    '--progress',
    '--no-warnings',
    '--concurrent-fragments', '4',
    '-o', outTemplate,
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);
  const entries = await fs.readdir(AUDIO_DIR);
  const validExts = ['.webm', '.m4a', '.mp4', '.mp3'];
  for (const entry of entries) {
    const ext = path.extname(entry).toLowerCase();
    if (entry.startsWith(`${videoId}`) && validExts.includes(ext)) {
      return path.join(AUDIO_DIR, entry);
    }
  }
  throw new Error('No audio downloaded');
}

// Parse yt-dlp's progress line for ETA. Line shape (with --newline --progress):
//   [download]  20.7% of 614.43KiB at 12.87MiB/s ETA 00:00
//   [download]  45.0% of 1.20GiB at 8.50MiB/s ETA 02:30
//   [download]  12.0% of 4.10GiB at 5.00MiB/s ETA 1:23:45
// Returns { pct, totalBytes, speed, etaSeconds } or null if not a progress line.
let _progressRe = /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?([\d.]+)(KiB|MiB|GiB)\s+at\s+([\d.]+)(KiB|MiB|GiB)\/s\s+ETA\s+(?:(\d+):)?(\d+):(\d{2})/;
function parseYtDlpProgress(line) {
  const m = _progressRe.exec(line);
  if (!m) return null;
  const unit = { KiB: 1024, MiB: 1024 * 1024, GiB: 1024 * 1024 * 1024 };
  const totalBytes = parseFloat(m[2]) * unit[m[3]];
  const speed = parseFloat(m[4]) * unit[m[5]]; // bytes/sec
  // ETA is HH:MM:SS or MM:SS. m[6] is optional hours; m[7] = MM; m[8] = SS.
  const hours = m[6] ? Number(m[6]) : 0;
  const minutes = Number(m[7]);
  const seconds = Number(m[8]);
  const etaSeconds = hours * 3600 + minutes * 60 + seconds;
  return { pct: parseFloat(m[1]), totalBytes, speed, etaSeconds };
}

// Pipe yt-dlp stdout → ffmpeg stdin → audio-only m4a file.
// This avoids creating an intermediate video file on disk. Without the pipe,
// a 40h video would briefly consume ~50GB of disk (mp4), then strip to ~1.5GB
// (m4a). With the pipe, only the final m4a is ever written.
// onStep callback receives progress updates; throttled to one per 2s to avoid
// spamming the UI. --concurrent-fragments 4 sits at the upper sweet spot:
// 4 fragments in parallel gives a 2-4x speedup on long videos; values >4 tend
// to trigger throttling on shared IPs but 4 is generally safe.
function pipeToAudio(videoId, fmt, outFile, onStep) {
  return new Promise((resolve, reject) => {
    const ytDlpBin = process.env.YT_DLP_BIN || 'yt-dlp';
    const ytArgs = [
      '--no-playlist',
      '-f', fmt,
      '--newline',
      '--progress',
      '--no-warnings',
      // DASH audio streams have many small fragments; download N in parallel
      // for a 2-4x speedup on long videos. yt-dlp uses range requests so
      // this is safe and server-friendly.
      '--concurrent-fragments', '4',
      '-o', '-',
      `https://www.youtube.com/watch?v=${videoId}`,
    ];
    const ffmpegArgs = [
      '-y',
      '-i', '-',
      '-vn',
      '-c:a', 'aac',
      '-b:a', '64k',
      outFile,
    ];
    const yt = spawn(ytDlpBin, ytArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
    let ytStderr = '';
    let ffStderr = '';
    let lastStepMs = 0;
    let lastPct = -1;
    // yt-dlp emits progress on stderr (one line at a time with --newline).
    // Buffer partial lines because stderr chunks may split mid-line.
    let stderrBuf = '';
    yt.stderr.on('data', (d) => {
      const text = stderrBuf + d.toString();
      stderrBuf = '';
      const lines = text.split(/\r?\n/);
      // Last "line" may be incomplete; keep it buffered for next chunk.
      stderrBuf = lines.pop();
      for (const line of lines) {
        ytStderr += line + '\n';
        if (!onStep) continue;
        const p = parseYtDlpProgress(line);
        if (!p) continue;
        // Throttle: emit only on percent change OR every 2s.
        const now = Date.now();
        const pctChanged = Math.floor(p.pct) !== Math.floor(lastPct);
        const timeElapsed = now - lastStepMs > 2000;
        if (!pctChanged && !timeElapsed) continue;
        lastPct = p.pct;
        lastStepMs = now;
        const eta = p.etaSeconds > 0 ? formatMmSs(p.etaSeconds) : '?';
        const mb = (p.totalBytes / 1024 / 1024).toFixed(0);
        // Compact step text — the progress bar already shows % visually, so
        // the line just labels the stage + size. ETA gets its own line below.
        onStep({
          step: `Đang tải audio · ${mb} MB`,
          progress: p.pct,
          etaSeconds: p.etaSeconds,
        });
      }
    });
    ff.stderr.on('data', (d) => { ffStderr += d.toString(); });
    yt.on('error', (err) => reject(new Error(`yt-dlp spawn failed: ${err.message}`)));
    ff.on('error', (err) => reject(new Error(`ffmpeg spawn failed: ${err.message}`)));
    yt.stdout.pipe(ff.stdin);
    ff.on('close', (code) => {
      if (code === 0) resolve(outFile);
      else reject(new Error(`ffmpeg exited with code ${code}: ${ffStderr.slice(-500)}`));
    });
    yt.on('close', (code) => {
      if (code !== 0) {
        // ffmpeg may still be running; it'll fail on EOF or hang.
        reject(new Error(`yt-dlp exited with code ${code}: ${ytStderr.slice(-500)}`));
      }
    });
  });
}

// Probe whether ffmpeg is on PATH. One-shot probe; the result is cached
// implicitly (process spawn is cheap). Used to decide whether to pipe
// to ffmpeg or fall back to a temp file.
let _ffmpegAvailable = null;
async function checkFfmpeg() {
  if (_ffmpegAvailable !== null) return _ffmpegAvailable;
  try {
    await execFileP('ffmpeg', ['-version']);
    _ffmpegAvailable = true;
  } catch {
    _ffmpegAvailable = false;
  }
  return _ffmpegAvailable;
}

// Test-only: reset the ffmpeg probe cache so tests can re-probe after
// mocking ffmpeg availability. Not part of the public API.
function _resetFfmpegCacheForTesting() {
  _ffmpegAvailable = null;
}

async function transcribeChunk(audioPath, language, videoId, onStep, clip) {
  // clip is optional { startSec, endSec }. When set, only that window is transcribed.
  if (onStep) onStep(clip ? `Đang phiên âm ${formatMmSs(clip.startSec)}-${formatMmSs(clip.endSec)}...` : 'Đang phiên âm (whisper)...');
  const args = [
    WHISPER_SCRIPT,
    videoId,
    language || 'en',
    audioPath,
    WHISPER_MODEL,
    WHISPER_COMPUTE_TYPE,
  ];
  if (clip) {
    args.push('--start-sec', String(clip.startSec), '--end-sec', String(clip.endSec));
  }
  const startedAt = Date.now();
  const { stdout } = await execFileP(PYTHON_BIN, args, { maxBuffer: 50 * 1024 * 1024 });
  const durationMs = Date.now() - startedAt;
  const parsed = JSON.parse(stdout);
  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No captions available (whisper produced no segments)');
  }
  return { segments: parsed.segments, text: parsed.text, durationMs };
}

// Backward-compat alias for the single-transcribe public path (used in tests).
async function transcribe(audioPath, language, videoId, onStep) {
  const r = await transcribeChunk(audioPath, language, videoId, onStep, null);
  return { segments: r.segments, text: r.text };
}

// Probe audio duration via ffprobe. Returns seconds (float) or null if
// ffprobe is missing / fails. Caller falls back to single transcribe on null.
async function ffprobeDuration(audioPath) {
  try {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'quiet',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      audioPath,
    ]);
    const v = parseFloat(stdout.trim());
    return Number.isFinite(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

// Format seconds as "M:SS" or "H:MM:SS" for chunk progress messages.
function formatMmSs(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
}

async function fetchTranscript(videoId, languages = ['en'], onStep, opts = {}) {
  const language = languages[0] || 'en';

  // Step 1: try yt-dlp captions (fast, no audio download)
  try {
    const captionResult = await downloadSubtitles(videoId, language, onStep);
    if (captionResult && captionResult.segments.length > 0) {
      return captionResult;
    }
  } catch (err) {
    console.warn(`fetchTranscript: caption path failed for ${videoId}:`, err.message);
  }

  // Step 2: fall back to audio + whisper
  const audioPath = await downloadAudio(videoId, onStep);
  try {
    if (onStep) onStep('Đang probe độ dài...');
    const durationSec = await ffprobeDuration(audioPath);

    if (durationSec !== null && durationSec > CHUNK_THRESHOLD_SEC) {
      const chunks = chunkPlan(durationSec);
      const concurrency = _chunkConcurrency();
      if (onStep) onStep(`Video dài ${formatMmSs(durationSec)} — chia ${chunks.length} đoạn 20 phút, chạy ${concurrency} song song`);
      let doneCount = 0;
      // Run chunks in parallel with bounded concurrency. Each chunk:
      //   - transcribes its window independently
      //   - emits one structured step on completion (so UI progress ticks per chunk)
      //   - fires onChunkDone in completion order
      // The pool returns results in input order, so we can flatten directly.
      const poolResults = await _pool(chunks, concurrency, async ([startSec, endSec], i) => {
        const chunkResult = await transcribeChunk(audioPath, language, videoId, null, { startSec, endSec });
        doneCount++;
        const pct = Math.floor((doneCount / chunks.length) * 100);
        if (onStep) onStep({
          step: `Đang phiên âm ${formatMmSs(startSec)}-${formatMmSs(endSec)} · chunk ${i + 1}/${chunks.length} · ${pct}%`,
          progress: pct,
        });
        if (typeof opts.onChunkDone === 'function') {
          opts.onChunkDone(i, chunkResult, chunks.length);
        }
        return chunkResult;
      });
      const all = poolResults.flatMap((r) => r.segments);
      if (all.length === 0) {
        throw new Error('No captions available (whisper produced no segments)');
      }
      const segments = all.map(s => ({
        start: s.start,
        duration: Math.max(0, (s.end || s.start) - s.start),
        text: s.text,
      }));
      const text = segments.map(s => s.text).join(' ').trim();
      return { segments, text };
    }

    const result = await transcribeChunk(audioPath, language, videoId, onStep, null);
    if (typeof opts.onChunkDone === 'function') {
      opts.onChunkDone(0, result, 1);
    }
    const segments = result.segments.map(s => ({
      start: s.start,
      duration: Math.max(0, (s.end || s.start) - s.start),
      text: s.text,
    }));
    const text = segments.map(s => s.text).join(' ').trim();
    return { segments, text };
  } finally {
    try { await fs.unlink(audioPath); } catch {}
  }
}

module.exports = { fetchTranscript, parseVtt, formatMmSs, ffprobeDuration, CHUNK_THRESHOLD_SEC, transcribeChunk, _resetFfmpegCacheForTesting };

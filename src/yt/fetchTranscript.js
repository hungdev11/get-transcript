const path = require('path');
const fs = require('fs').promises;
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const { runYtDlp } = require('./ytDlp');

const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const WHISPER_MODEL = process.env.WHISPER_MODEL || 'base';
const WHISPER_COMPUTE_TYPE = process.env.WHISPER_COMPUTE_TYPE || 'int8';
const WHISPER_SCRIPT = path.join(__dirname, '..', '..', 'tools', 'whisper_transcribe.py');
const AUDIO_DIR = path.join(process.cwd(), '.whisper_audio');

async function downloadAudio(videoId, onStep) {
  if (onStep) onStep('Đang tải audio...');
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  const outTemplate = path.join(AUDIO_DIR, `${videoId}.%(ext)s`);
  // Pick bestaudio; yt-dlp picks .m4a/.webm directly without ffmpeg postprocess.
  await runYtDlp([
    '--no-playlist',
    '-f', 'bestaudio/best',
    '--no-warnings',
    '-o', outTemplate,
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);
  // Find the actual file (extension is decided by yt-dlp)
  const entries = await fs.readdir(AUDIO_DIR);
  for (const entry of entries) {
    if (entry === `${videoId}.webm` || entry === `${videoId}.m4a` || entry === `${videoId}.mp4` || entry === `${videoId}.mp3`) {
      return path.join(AUDIO_DIR, entry);
    }
  }
  throw new Error('No audio downloaded');
}

async function transcribe(audioPath, language, videoId, onStep) {
  if (onStep) onStep('Đang phiên âm...');
  const { stdout, stderr } = await execFileP(PYTHON_BIN, [
    WHISPER_SCRIPT,
    videoId,
    language || 'en',
    audioPath,
    WHISPER_MODEL,
    WHISPER_COMPUTE_TYPE,
  ], { maxBuffer: 50 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No captions available');
  }
  return parsed;
}

async function fetchTranscript(videoId, languages = ['en'], onStep) {
  const language = languages[0] || 'en';
  const audioPath = await downloadAudio(videoId, onStep);
  try {
    const result = await transcribe(audioPath, language, videoId, onStep);
    const segments = result.segments.map(s => ({
      start: s.start,
      duration: Math.max(0, s.end - s.start),
      text: s.text,
    }));
    const text = segments.map(s => s.text).join(' ').trim();
    return { segments, text };
  } finally {
    // Always clean up audio file
    try {
      await fs.unlink(audioPath);
    } catch {}
  }
}

module.exports = { fetchTranscript };

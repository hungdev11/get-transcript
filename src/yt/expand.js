// Sử dụng yt-dlp CLI qua child_process
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);

async function runYtDlp(args) {
  const bin = process.env.YT_DLP_BIN || 'yt-dlp';
  try {
    const { stdout } = await execFileP(bin, args, { maxBuffer: 50 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('yt-dlp không tìm thấy. Cài đặt: pip install yt-dlp hoặc brew install yt-dlp');
    }
    throw new Error(`yt-dlp failed: ${err.stderr || err.message}`);
  }
}

async function getVideoMeta(videoId) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const json = await runYtDlp(['--dump-json', '--no-warnings', '--no-playlist', url]);
  const meta = JSON.parse(json);
  return {
    videoId: meta.id,
    title: meta.title || videoId,
    duration: meta.duration || null,
  };
}

async function getPlaylistItems(playlistId, initialVideoId) {
  const url = `https://www.youtube.com/playlist?list=${playlistId}`;
  const json = await runYtDlp([
    '--dump-json', '--flat-playlist', '--no-warnings', url
  ]);
  const lines = json.trim().split('\n').filter(Boolean);
  return lines.map((line, idx) => {
    const item = JSON.parse(line);
    return {
      videoId: item.id,
      title: item.title || item.id,
      playlistName: playlistId,
      playlistOrder: idx + 1,
    };
  });
}

async function expand({ videoId, playlistId, isMix }) {
  // Mix playlist: chỉ lấy video đầu
  if (isMix && videoId) {
    const meta = await getVideoMeta(videoId);
    return {
      items: [{
        videoId: meta.videoId,
        title: meta.title,
        playlistName: null,
        playlistOrder: null,
        duration: meta.duration,
      }]
    };
  }

  if (playlistId) {
    const items = await getPlaylistItems(playlistId, videoId);
    return { items };
  }

  if (videoId) {
    const meta = await getVideoMeta(videoId);
    return {
      items: [{
        videoId: meta.videoId,
        title: meta.title,
        playlistName: null,
        playlistOrder: null,
        duration: meta.duration,
      }]
    };
  }

  throw new Error('Cần videoId hoặc playlistId');
}

module.exports = { expand };

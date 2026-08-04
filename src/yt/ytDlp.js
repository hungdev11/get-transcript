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

module.exports = { runYtDlp };

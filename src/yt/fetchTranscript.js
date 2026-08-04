const { Client } = require('youtubei');

async function fetchTranscript(videoId, languages = ['en']) {
  const yt = new Client();
  const captions = await yt.getVideoTranscript(videoId, languages[0]);

  if (!captions || captions.length === 0) {
    throw new Error('No captions available');
  }

  const segments = captions.map(c => ({
    start: c.start / 1000,
    duration: c.duration / 1000,
    text: c.text,
  }));
  const text = segments.map(s => s.text).join(' ').trim();

  return { segments, text };
}

module.exports = { fetchTranscript };

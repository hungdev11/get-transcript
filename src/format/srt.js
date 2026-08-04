function pad(num, size) {
  return String(num).padStart(size, '0');
}

function formatSrtTime(seconds) {
  const total = Math.max(0, seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.round((total % 1) * 1000);
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(ms, 3)}`;
}

function escapeText(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function segmentsToSrt(segments) {
  if (!segments || segments.length === 0) return '';
  return segments
    .map((seg, i) => {
      const start = formatSrtTime(seg.start);
      const end = formatSrtTime(seg.start + (seg.duration || 0));
      return `${i + 1}\n${start} --> ${end}\n${escapeText(seg.text || '')}`;
    })
    .join('\n\n') + '\n';
}

module.exports = { formatSrtTime, segmentsToSrt };

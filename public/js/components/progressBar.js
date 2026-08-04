export function createProgressBar(progress, etaSeconds) {
  const el = document.createElement('div');

  if (etaSeconds) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    meta.textContent = `▓▓░░ ${progress}% · ~${formatEta(etaSeconds)} còn lại`;
    el.appendChild(meta);
  }

  const bar = document.createElement('div');
  bar.className = 'progress-bar';
  const fill = document.createElement('div');
  fill.className = 'progress-bar__fill';
  fill.style.width = `${progress}%`;
  bar.appendChild(fill);
  el.appendChild(bar);

  return el;
}

function formatEta(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

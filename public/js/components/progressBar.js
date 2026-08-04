export function createProgressBar(progress) {
  const el = document.createElement('div');
  el.className = 'progress-bar';

  const fill = document.createElement('div');
  fill.className = 'progress-bar__fill';
  fill.style.width = `${Math.min(100, Math.max(0, progress || 0))}%`;
  el.appendChild(fill);

  return el;
}

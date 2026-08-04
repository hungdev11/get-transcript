import { createProgressBar } from './progressBar.js';

const STATUS_ICON = {
  done: { char: '✓', cls: 'job-item__status-done' },
  fetching: { char: '⟳', cls: 'job-item__status-fetching' },
  expanding: { char: '⟳', cls: 'job-item__status-fetching' },
  waiting: { char: '⏸', cls: 'job-item__status-blocked' },
  queued: { char: '⋯', cls: 'job-item__status-queued' },
  error: { char: '⚠', cls: 'job-item__status-error' },
  blocked: { char: '⏸', cls: 'job-item__status-blocked' },
};

export function createJobItem(job, { selected, onClick }) {
  const li = document.createElement('li');
  li.className = 'job-item' + (selected ? ' job-item--selected' : '');

  const title = document.createElement('div');
  title.className = 'job-item__title';

  const icon = document.createElement('span');
  icon.className = 'job-item__icon ' + (STATUS_ICON[job.status]?.cls || '');
  icon.textContent = STATUS_ICON[job.status]?.char || '·';

  const text = document.createElement('span');
  text.textContent = job.title || job.url || job.id;

  title.appendChild(icon);
  title.appendChild(text);
  li.appendChild(title);

  if (['fetching', 'expanding', 'waiting'].includes(job.status) || (job.progress > 0 && job.progress < 100)) {
    li.appendChild(createProgressBar(job.progress || 0, job.etaSeconds));
  }

  li.addEventListener('click', () => onClick(job.id));
  return li;
}

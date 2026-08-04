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

const STATUS_LABEL = {
  queued: 'Đang chờ',
  expanding: 'Đang mở rộng playlist',
  waiting: 'Đang chờ',
  fetching: 'Đang tải transcript',
  done: 'Hoàn thành',
  error: 'Lỗi',
  blocked: 'Bị chặn (đợi 30s)',
};

export function createJobItem(job, { selected, onClick, onDelete }) {
  const li = document.createElement('li');
  li.className = 'job-item' + (selected ? ' job-item--selected' : '');

  const title = document.createElement('div');
  title.className = 'job-item__title';

  const icon = document.createElement('span');
  icon.className = 'job-item__icon ' + (STATUS_ICON[job.status]?.cls || '');
  icon.textContent = STATUS_ICON[job.status]?.char || '·';

  const text = document.createElement('span');
  text.className = 'job-item__text';
  text.textContent = job.title || job.url || job.id;

  const del = document.createElement('button');
  del.className = 'job-item__delete';
  del.textContent = '×';
  del.title = 'Xóa khỏi hàng đợi';
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    if (confirm(`Xóa "${job.title || job.url || job.id}" khỏi hàng đợi?`)) {
      onDelete(job.id);
    }
  });

  title.appendChild(icon);
  title.appendChild(text);
  title.appendChild(del);
  li.appendChild(title);

  // Step label + progress (always show for active jobs, else step emoji)
  const isActive = ['fetching', 'expanding', 'waiting', 'blocked'].includes(job.status);
  const isTerminal = ['done', 'error'].includes(job.status);
  const showProgress = isActive || (job.progress > 0 && job.progress < 100);

  if (showProgress) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    const step = job.step || STATUS_LABEL[job.status] || job.status;
    meta.textContent = `${step} · ${job.progress || 0}%` +
      (job.etaSeconds ? ` · ~${formatEta(job.etaSeconds)} còn` : '');
    li.appendChild(meta);
    li.appendChild(createProgressBar(job.progress || 0));
  } else if (isTerminal) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    meta.textContent = STATUS_LABEL[job.status] || job.status;
    li.appendChild(meta);
  }

  li.addEventListener('click', () => onClick(job.id));
  return li;
}

function formatEta(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

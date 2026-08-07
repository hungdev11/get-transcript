import { createProgressBar } from './progressBar.js';
import { formatEta } from '../util/formatEta.mjs';
import { t } from '../i18n.mjs';

const STATUS_ICON = {
  done: { char: '✓', cls: 'job-item__status-done' },
  fetching: { char: '⟳', cls: 'job-item__status-fetching' },
  expanding: { char: '⟳', cls: 'job-item__status-fetching' },
  waiting: { char: '⏸', cls: 'job-item__status-blocked' },
  queued: { char: '⋯', cls: 'job-item__status-queued' },
  error: { char: '⚠', cls: 'job-item__status-error' },
  blocked: { char: '⏸', cls: 'job-item__status-blocked' },
};

// Status -> i18n key map. Resolved at render-time so a locale change
// re-translates without rebuilding the component.
const STATUS_KEY = {
  queued: 'jobItem.status.queued',
  expanding: 'jobItem.status.expanding',
  waiting: 'jobItem.status.waiting',
  fetching: 'jobItem.status.fetching',
  done: 'jobItem.status.done',
  error: 'jobItem.status.error',
  blocked: 'jobItem.status.blocked',
};

export function createJobItem(job, { selected, onClick, onDelete, onRetry, onReload }) {
  const li = document.createElement('li');
  li.className = 'job-item' + (selected ? ' job-item--selected' : '');

  // Row 1: icon + title (or url fallback) + action buttons
  const top = document.createElement('div');
  top.className = 'job-item__top';

  const icon = document.createElement('span');
  icon.className = 'job-item__icon ' + (STATUS_ICON[job.status]?.cls || '');
  icon.textContent = STATUS_ICON[job.status]?.char || '·';

  const title = document.createElement('span');
  title.className = 'job-item__title-text';
  title.textContent = job.title || job.videoId || job.id;
  if (job.title) title.title = job.title;

  const actions = document.createElement('div');
  actions.className = 'job-item__actions';

  // Reload: re-queue job để worker re-fetch transcript. Backend sẽ ghi đè file hiện tại.
  // Hiện cho mọi status; backend từ chối (409) nếu đang expanding/waiting/fetching.
  const reload = document.createElement('button');
  reload.className = 'job-item__reload';
  reload.textContent = '↻';
  reload.title = t('jobItem.reloadTitle');
  // Disable khi đang active (worker sẽ 409 nếu click)
  const isBusy = ['expanding', 'waiting', 'fetching', 'blocked'].includes(job.status);
  reload.disabled = isBusy;
  reload.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onReload) onReload(job.id, reload);
  });
  actions.appendChild(reload);

  // Retry (chỉ hiện khi error — cho khớp với tên gốc)
  if (job.status === 'error') {
    const retry = document.createElement('button');
    retry.className = 'job-item__retry';
    retry.textContent = '↻';
    retry.title = t('jobItem.retryTitle');
    retry.addEventListener('click', (e) => {
      e.stopPropagation();
      onRetry(job.id, retry);
    });
    actions.appendChild(retry);
  }

  const del = document.createElement('button');
  del.className = 'job-item__delete';
  del.textContent = '×';
  del.title = t('jobItem.deleteTitle');
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    onDelete(job.id, del);
  });
  actions.appendChild(del);

  top.appendChild(icon);
  top.appendChild(title);
  top.appendChild(actions);
  li.appendChild(top);

  // Row 2: url (truncated)
  if (job.url) {
    const url = document.createElement('a');
    url.className = 'job-item__url';
    url.href = job.url;
    url.target = '_blank';
    url.rel = 'noopener noreferrer';
    url.textContent = job.url;
    url.addEventListener('click', (e) => e.stopPropagation());
    li.appendChild(url);
  }

  // Row 3: step + progress
  const isActive = ['fetching', 'expanding', 'waiting', 'blocked'].includes(job.status);
  const isTerminal = ['done', 'error'].includes(job.status);
  const showProgress = isActive || (job.progress > 0 && job.progress < 100);

  if (showProgress) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    const step = job.step || (STATUS_KEY[job.status] ? t(STATUS_KEY[job.status]) : job.status);
    const text = document.createElement('span');
    text.className = 'job-item__progress-text';
    // The step text already includes percentage + ETA (e.g. "Đang tải
    // audio... 50.0% (2068.5 MB) — còn khoảng 02:30"). Don't append another
    // percentage — that produced "50.0% ... 50.0%" on long videos.
    // Append ETA only when it's NOT already in the step text.
    // Worker step text — server-emitted Vietnamese. These are NOT translated
    // client-side because the server pipeline is currently vi-only. When the
    // server gains multi-language step output, replace these with API-emitted
    // i18n keys.
    const stepHasEta = /còn khoảng|phút còn lại|giây còn lại|Đang ước lượng/i.test(step);
    const etaSuffix = !stepHasEta && job.etaSeconds !== undefined
      ? ` · ${formatEta(job.etaSeconds)}`
      : '';
    text.textContent = `${step}${etaSuffix}`;
    meta.appendChild(text);
    li.appendChild(meta);
    // Spinner on the right side while the job is actively running.
    // Hides for terminal states (done/error) and for blocked (paused).
    const showSpinner = isActive && job.status !== 'blocked';
    if (showSpinner) {
      const spinner = document.createElement('img');
      spinner.className = 'job-item__spinner';
      spinner.src = '/loading/cat-loader.gif';
      spinner.alt = t('jobItem.spinnerAlt');
      spinner.setAttribute('aria-label', t('jobItem.spinnerAlt'));
      meta.appendChild(spinner);
    }
    li.appendChild(createProgressBar(job.progress || 0));
  } else if (isTerminal) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    if (job.status === 'error' && job.error) {
      meta.textContent = `${t('jobItem.errorPrefix')}${truncate(job.error, 80)}`;
      meta.title = job.error;
    } else if (job.status === 'blocked') {
      // Server-emitted substring "đợi 30s" — see WORKER_STEP_PATTERNS note above.
      const waited = job.error && job.error.includes('đợi 30s') ? t('jobItem.blockedWaitSuffix') : '';
      meta.textContent = `${STATUS_KEY[job.status] ? t(STATUS_KEY[job.status]) : job.status}${waited}`;
    } else {
      meta.textContent = STATUS_KEY[job.status] ? t(STATUS_KEY[job.status]) : job.status;
    }
    li.appendChild(meta);
  }

  li.addEventListener('click', () => onClick(job.id));
  return li;
}

function truncate(str, n) {
  if (!str) return '';
  return str.length > n ? str.slice(0, n) + '…' : str;
}

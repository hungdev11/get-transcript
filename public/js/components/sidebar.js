import { store } from '../store.js';
import { api } from '../api.js';
import { createJobItem } from './jobItem.js';

export function mountSidebar() {
  const form = document.getElementById('input-form');
  const input = document.getElementById('url-input');
  const list = document.getElementById('job-list');
  const banner = document.getElementById('block-banner');
  const resumeBtn = document.getElementById('resume-btn');
  const statsEl = document.getElementById('stats');
  const totalBarEl = document.getElementById('total-progress-bar');
  const totalTextEl = document.getElementById('total-progress-text');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) return;
    try {
      await api.submitJob(url);
      input.value = '';
    } catch (err) {
      alert(err.message);
    }
  });

  resumeBtn.addEventListener('click', async () => {
    try { await api.resumeAll(); } catch (err) { alert(err.message); }
  });

  // Header stats + total progress bar
  store.subscribe((state) => {
    if (statsEl) {
      const s = state.stats || {};
      statsEl.textContent = `Tổng: ${s.total ?? 0} · Xong: ${s.done ?? 0} · Lỗi: ${s.error ?? 0} · Đang chờ: ${s.queued ?? 0}`;
    }
    if (totalBarEl && totalTextEl) {
      const total = state.stats?.total ?? 0;
      const done = state.stats?.done ?? 0;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      totalBarEl.style.width = `${pct}%`;
      totalTextEl.textContent = total > 0 ? `${done}/${total} (${pct}%)` : '—';
    }
    // Banner
    banner.classList.toggle('hidden', !state.blocked);
  });

  // Job list
  store.subscribe((state) => {
    const jobs = Array.from(state.jobs.values())
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const prevScrollTop = list.scrollTop;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 50;

    list.innerHTML = '';
    for (const job of jobs) {
      const item = createJobItem(job, {
        selected: state.selectedId === job.id,
        onClick: (id) => store.setSelectedId(id),
        onDelete: async (id) => {
          try { await api.deleteJob(id); } catch (err) { alert(err.message); }
        },
        onRetry: async (id) => {
          try { await api.retryJob(id); } catch (err) { alert(err.message); }
        },
      });
      list.appendChild(item);
    }

    if (nearBottom) list.scrollTop = list.scrollHeight;
    else list.scrollTop = prevScrollTop;
  });

  // Resizable sidebar
  mountResizeHandle();
}

function mountResizeHandle() {
  const handle = document.getElementById('resize-handle');
  const layout = document.querySelector('.layout');
  if (!handle || !layout) return;

  const KEY = 'sidebar-width';
  const DEFAULT = 320;
  const MIN = 220;
  const MAX = 600;

  // Restore from localStorage
  const saved = parseInt(localStorage.getItem(KEY) || '', 10);
  if (saved >= MIN && saved <= MAX) {
    layout.style.setProperty('--sidebar-width', `${saved}px`);
  } else {
    layout.style.setProperty('--sidebar-width', `${DEFAULT}px`);
  }

  let startX = 0;
  let startWidth = DEFAULT;
  let active = false;

  handle.addEventListener('mousedown', (e) => {
    active = true;
    startX = e.clientX;
    const sidebar = document.querySelector('.sidebar');
    startWidth = sidebar.getBoundingClientRect().width;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!active) return;
    const delta = e.clientX - startX;
    const newWidth = Math.max(MIN, Math.min(MAX, startWidth + delta));
    layout.style.setProperty('--sidebar-width', `${newWidth}px`);
  });

  document.addEventListener('mouseup', () => {
    if (!active) return;
    active = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) {
      const w = Math.round(sidebar.getBoundingClientRect().width);
      localStorage.setItem(KEY, String(w));
    }
  });
}

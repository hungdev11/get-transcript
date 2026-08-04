import { store } from '../store.js';
import { api } from '../api.js';
import { createJobItem } from './jobItem.js';

export function mountSidebar() {
  const form = document.getElementById('input-form');
  const input = document.getElementById('url-input');
  const list = document.getElementById('job-list');
  const banner = document.getElementById('block-banner');
  const resumeBtn = document.getElementById('resume-btn');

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

  store.subscribe((state) => {
    // Banner
    banner.classList.toggle('hidden', !state.blocked);
  });

  store.subscribe((state) => {
    // Header stats
    const el = document.getElementById('stats');
    if (!el) return;
    const s = state.stats || {};
    el.textContent = `Tổng: ${s.total ?? 0} · Xong: ${s.done ?? 0} · Lỗi: ${s.error ?? 0} · Đang chờ: ${s.queued ?? 0}`;
  });

  store.subscribe((state) => {
    // Render list
    const jobs = Array.from(state.jobs.values())
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const prevScrollTop = list.scrollTop;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 50;

    list.innerHTML = '';
    for (const job of jobs) {
      const item = createJobItem(job, {
        selected: state.selectedId === job.id,
        onClick: (id) => store.setSelectedId(id),
      });
      list.appendChild(item);
    }

    // Auto-scroll chỉ khi user ở gần bottom
    if (nearBottom) list.scrollTop = list.scrollHeight;
    else list.scrollTop = prevScrollTop;
  });
}

import { store } from '../store.js';
import { api } from '../api.js';
import { withButtonLoading, showOverlay, hideOverlay } from './loading.js';
import { createJobItem } from './jobItem.js';
import { createPlaylistGroup } from './playlistGroup.js';
import { mountSettingsModal } from './settingsModal.js';
import { SAMPLE_VIDEO_URL } from '../constants.js';
import { t, onLocaleChange } from '../i18n.mjs';

export function mountSidebar() {
  const form = document.getElementById('input-form');
  const input = document.getElementById('url-input');
  const list = document.getElementById('job-list');
  const banner = document.getElementById('block-banner');
  const resumeBtn = document.getElementById('resume-btn');
  const clearAllBtn = document.getElementById('clear-all-btn');
  const settingsBtn = document.getElementById('settings-btn');
  const statsEl = document.getElementById('stats');
  const totalBarEl = document.getElementById('total-progress-bar');
  const totalTextEl = document.getElementById('total-progress-text');
  const sampleBtn = document.getElementById('sample-btn');

  const settingsCtl = mountSettingsModal();
  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
      settingsCtl.open().catch(err => alert(err.message));
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) return;
    // Read summary language from dropdown (defaults to 'vi' when missing).
    const langSel = document.getElementById('summary-language');
    const summaryLanguage = langSel ? langSel.value : 'vi';
    showOverlay(t('loading.submit'));
    try {
      await api.submitJob(url, [summaryLanguage]);
      input.value = '';
    } catch (err) {
      const code = err.code || (err.body && err.body.code);
      if (code === 'JOB_LIMIT_REACHED') {
        const limit = (err.body && err.body.limit) || 150;
        alert(t('errors.jobLimitReached', { limit }));
      } else {
        alert(err.message);
      }
    } finally {
      hideOverlay();
    }
  });

  // Sample video button — pre-fills input and submits. Wired here so the
  // existing submit handler runs (single source of truth for validation +
  // error UX). The button lives in index.html below the input form.
  if (sampleBtn) {
    sampleBtn.addEventListener('click', async () => {
      input.value = SAMPLE_VIDEO_URL;
      // Trigger native form submit so we hit the existing handler above.
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
      } else {
        form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    });
  }

  resumeBtn.addEventListener('click', async () => {
    showOverlay(t('loading.resume'));
    try { await api.resumeAll(); } catch (err) { alert(err.message); }
    finally { hideOverlay(); }
  });

  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', async () => {
      const total = store.state.stats?.total ?? 0;
      if (total === 0) return;
      if (!confirm(t('errors.clearAllConfirm', { n: total }))) return;
      showOverlay(t('loading.clearing', { n: total }));
      try {
        await api.clearAll();
      } catch (err) {
        alert(err.message);
      } finally {
        hideOverlay();
      }
    });
  }

  // Header stats + total progress bar
  const renderStats = (state) => {
    if (statsEl) {
      const s = state.stats || {};
      statsEl.textContent = t('sidebar.statsLine', { total: s.total ?? 0, done: s.done ?? 0, error: s.error ?? 0, queued: s.queued ?? 0 });
    }
    if (totalBarEl && totalTextEl) {
      const total = state.stats?.total ?? 0;
      const done = state.stats?.done ?? 0;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      totalBarEl.style.width = `${pct}%`;
      totalTextEl.textContent = total > 0 ? `${done}/${total} (${pct}%)` : '—';
    }
    // Disable clear-all when no jobs
    if (clearAllBtn) {
      clearAllBtn.disabled = (state.stats?.total ?? 0) === 0;
    }
    // Banner
    banner.classList.toggle('hidden', !state.blocked);
  };
  store.subscribe(renderStats);

  // Job list — flat rows; playlist children get a thin label above them
  const renderList = (state) => {
    const prevScrollTop = list.scrollTop;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 50;

    list.innerHTML = '';

    const roots = store.getRoots()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    // DEBUG: surface state to DevTools so we can confirm grouping logic is running
    console.log('[sidebar] roots:', roots.length, roots.map(r => ({
      id: r.id, title: r.title, playlistName: r.playlistName,
      children: store.getChildren(r.id).length,
    })));

    const helpers = {
      api,
      store,
      onClick: (id) => store.setSelectedId(id),
      onDelete: async (id, btn) => {
        await withButtonLoading(btn, async () => {
          try {
            await api.deleteJob(id);
            // Server deleted the job + its per-job .txt. Drop the IDB row
            // so a reload doesn't merge stale fields back into the now-empty
            // server snapshot (which would make the delete look like it
            // didn't take).
            store.removeJobCache(id);
          } catch (err) { alert(err.message); }
        });
      },
      onRetry: async (id, btn) => {
        await withButtonLoading(btn, async () => {
          try { await api.retryJob(id); } catch (err) { alert(err.message); }
        }, { label: t('loading.retry') });
      },
      onReload: async (id, btn) => {
        await withButtonLoading(btn, async () => {
          try { await api.retryJob(id); } catch (err) { alert(err.message); }
        }, { label: t('loading.reload') });
      },
    };

    for (const root of roots) {
      const children = store.getChildren(root.id);
      if (children.length === 0) {
        // Single video
        const item = createJobItem(root, {
          ...helpers,
          selected: state.selectedId === root.id,
        });
        list.appendChild(item);
      } else {
        // Playlist group (expand/collapse)
        const group = createPlaylistGroup(root, children, helpers);
        list.appendChild(group);
      }
    }

    if (nearBottom) list.scrollTop = list.scrollHeight;
    else list.scrollTop = prevScrollTop;
  };
  store.subscribe(renderList);

  // Re-render both panels on locale change. The store subscribers above
  // already call t() with the current locale, but if no store emit follows
  // the locale flip, the DOM stays in the old language. Force a refresh.
  onLocaleChange(() => {
    renderStats(store.state);
    renderList(store.state);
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

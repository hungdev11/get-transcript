import { store } from './store.js';
import { api } from './api.js';
import { mountSidebar } from './components/sidebar.js';
import { mountDetail } from './components/detail.js';
import { mountOnboardingChecklist } from './components/onboardingChecklist.js';
import { initTheme, cyclePreference, getPreference } from './theme.mjs';
import { initI18n, applyTranslations, onLocaleChange } from './i18n.mjs';

async function main() {
  // 0. Init i18n first so initial DOM textContent is translated before
  // components render their own static text.
  await initI18n();
  applyTranslations();

  // Re-apply when locale changes (locale switcher wired in Task 3).
  onLocaleChange(() => applyTranslations());

  // 1. Load initial data
  try {
    const jobs = await api.listJobs();
    for (const job of jobs) store.upsertJob(job);
  } catch (err) {
    console.error('Failed to load jobs:', err);
  }

  // 1b. Enrich each server-known job with locally-cached summary / qa /
  //     suggested questions (IndexedDB). Should never throw — IDB may be
  //     unavailable (private mode) and that's fine.
  await store.loadLocalCache();

  // 2. Connect SSE
  api.connectSse((event, data) => {
    switch (event) {
      case 'snapshot':
        for (const job of data.jobs) store.upsertJob(job);
        store.setState({
          stats: data.stats,
          blocked: (data.stats.blocked || 0) > 0,
        });
        break;
      case 'job.created':
        store.upsertJob(data);
        break;
      case 'job.updated':
        store.upsertJob(data);
        break;
      case 'job.deleted':
        store.removeJob(data.id);
        break;
      case 'stats.changed':
        store.setState({ stats: data, blocked: (data.blocked || 0) > 0 });
        break;
    }
  });

  // 3. Mount components
  mountSidebar();
  mountDetail();
  // Checklist banner — auto-hides when all 4 steps done or dismissed by user.
  // Mounted last so the initial store state (jobs loaded) is already there.
  mountOnboardingChecklist();

  // 4. Wire theme toggle button (after mounting components so DOM is ready).
  // The inline boot script in index.html already set [data-theme] before
  // paint; initTheme() here wires the OS-level listener for 'system' mode.
  initTheme();
  const themeBtn = document.getElementById('theme-toggle-btn');
  if (themeBtn) {
    const ICONS = { system: '🖥', light: '☀', dark: '🌙' };
    const updateIcon = () => {
      const icon = themeBtn.querySelector('.theme-btn__icon');
      if (icon) icon.textContent = ICONS[getPreference()];
    };
    updateIcon();
    themeBtn.addEventListener('click', () => {
      cyclePreference();
      updateIcon();
    });
    document.addEventListener('themechange', updateIcon);
  }
}

main();

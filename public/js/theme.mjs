// Theme management — light/dark/system preference persisted to localStorage.
// Single source of truth for the active theme on <html data-theme>.

const STORAGE_KEY = 'app.theme';
const VALID = new Set(['light', 'dark', 'system']);

export function getPreference() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (VALID.has(v)) return v;
  } catch (err) { /* localStorage disabled */ }
  return 'system';
}

export function setPreference(pref) {
  if (!VALID.has(pref)) return;
  try { localStorage.setItem(STORAGE_KEY, pref); } catch (err) {}
  applyTheme(pref);
  document.dispatchEvent(new CustomEvent('themechange', { detail: { preference: pref } }));
}

export function cyclePreference() {
  const next = { system: 'light', light: 'dark', dark: 'system' }[getPreference()];
  setPreference(next);
  return next;
}

export function applyTheme(pref = getPreference()) {
  let effective = pref;
  if (pref === 'system') {
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    effective = mq && mq.matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', effective);
}

// Boot-time helper — runs once at startup, sets data-theme from saved preference
// without firing the themechange event (avoids reload-loop in listeners).
export function initTheme() {
  const pref = getPreference();
  applyTheme(pref);
  // Listen for OS-level changes when in 'system' mode
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (getPreference() === 'system') applyTheme('system'); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
}

// Lightweight i18n — vi / en. JSON locale files in public/js/locales/.
// t(key, vars?) interpolates {varName} matches. applyTranslations(root)
// walks the DOM and fills [data-i18n], [data-i18n-placeholder], [data-i18n-title].
// setLocale(code) loads + emits localechange so components can refresh.

const SUPPORTED = ['vi', 'en'];
let current = 'vi';
let messages = {};
const listeners = new Set();

async function load(locale) {
  try {
    const res = await fetch(`/js/locales/${locale}.json`);
    if (!res.ok) throw new Error(`load ${locale} -> ${res.status}`);
    messages = await res.json();
    current = locale;
    document.documentElement.lang = locale;
  } catch (err) {
    console.warn(`i18n: failed to load ${locale}:`, err.message);
    if (locale !== 'vi') await load('vi');
  }
}

export function getLocale() { return current; }

export async function setLocale(locale) {
  if (!SUPPORTED.includes(locale)) locale = 'vi';
  await load(locale);
  try { localStorage.setItem('i18n.locale', locale); } catch (err) { /* localStorage disabled */ }
  const event = new CustomEvent('localechange', { detail: { locale } });
  document.dispatchEvent(event);
  listeners.forEach(fn => { try { fn(locale); } catch (err) { console.warn(err); } });
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function interpolate(str, vars) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

export function t(key, vars) {
  const v = key.split('.').reduce((acc, k) => (acc && acc[k] != null ? acc[k] : null), messages);
  if (typeof v !== 'string') return key;
  return interpolate(v, vars);
}

// Walk the DOM, fill data-i18n / data-i18n-placeholder / data-i18n-title
export function applyTranslations(root = document.body) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', t(key));
  });
  if (root && root.hasAttribute && root.hasAttribute('data-i18n')) {
    const key = root.getAttribute('data-i18n');
    if (key) root.textContent = t(key);
  }
}

export async function initI18n({ defaultLocale = 'vi', savedLocale } = {}) {
  let initial = savedLocale;
  if (!initial) {
    try {
      initial = localStorage.getItem('i18n.locale');
    } catch (err) { /* localStorage disabled */ }
  }
  if (!initial || !SUPPORTED.includes(initial)) initial = defaultLocale;
  await load(initial);
  applyTranslations();
}

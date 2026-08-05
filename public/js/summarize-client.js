const TIMESTAMP_FOOTER = `## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
\`[mm:ss](t:N)\` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.`;

function withTimestampRule(promptText) {
  if (!promptText) return promptText;
  const hasMmSs = promptText.includes('[mm:ss]');
  const hasTColon = promptText.includes('(t:');
  if (hasMmSs || hasTColon) return promptText;
  return `${promptText.trim()}\n\n${TIMESTAMP_FOOTER}\n`;
}

const KEY_STORAGE = 'geminiKey';
const CFG_STORAGE = 'summarizeCfg';
const DEFAULT_CFG = { model: 'gemini-2.5-flash', defaultPrompt: 'great-books-summarizer' };

// localStorage is absent in the Node test env — every helper goes through this.
function ls() {
  if (typeof globalThis.localStorage === 'undefined') return null;
  return globalThis.localStorage;
}

function getKey() {
  const store = ls();
  return store ? store.getItem(KEY_STORAGE) : null;
}

function setKey(key) {
  const store = ls();
  if (!store) return;
  if (key) store.setItem(KEY_STORAGE, key);
  else store.removeItem(KEY_STORAGE);
}

function clearKey() {
  setKey(null);
}

function getConfig() {
  const store = ls();
  const raw = store ? store.getItem(CFG_STORAGE) : null;
  if (!raw) return { ...DEFAULT_CFG };
  try {
    return { ...DEFAULT_CFG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CFG };
  }
}

// Only `model` and `defaultPrompt` are whitelisted. Anything else (notably an
// apiKey) is dropped so the browser-side key never round-trips through config.
function setConfig(patch) {
  const next = { ...getConfig() };
  if (patch && typeof patch.model === 'string') next.model = patch.model.trim();
  if (patch && typeof patch.defaultPrompt === 'string') next.defaultPrompt = patch.defaultPrompt.trim();
  const store = ls();
  if (store) store.setItem(CFG_STORAGE, JSON.stringify(next));
  return next;
}

module.exports = {
  withTimestampRule,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
};

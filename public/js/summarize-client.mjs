import { PROVIDERS } from './providers.mjs';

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

const PROVIDER_IDS = Object.keys(PROVIDERS);

const LEGACY_KEY_STORAGE = 'geminiKey';
const KEY_STORAGE = 'llmKeys';
const CFG_STORAGE = 'summarizeCfg';
const DEFAULT_CFG = {
  provider: 'gemini',
  model: 'gemini-2.5-flash',
  baseURL: '',
  customModel: '',
  defaultPrompt: 'books',
  customPrompt: '',
};

// localStorage is absent in the Node test env — every helper goes through this.
function ls() {
  if (typeof globalThis.localStorage === 'undefined') return null;
  return globalThis.localStorage;
}

// One-time upgrade from the single-provider layout: `geminiKey` string →
// `llmKeys.gemini`, and the three new cfg fields backfilled. Idempotent, and
// re-run lazily on every read so a tab opened before the upgrade still heals.
function migrate() {
  const store = ls();
  if (!store) return;

  // a. legacy single key → per-provider slot
  const legacy = store.getItem(LEGACY_KEY_STORAGE);
  if (legacy) {
    let keys = {};
    try { keys = JSON.parse(store.getItem(KEY_STORAGE) || '{}') || {}; } catch { keys = {}; }
    if (!keys.gemini) {
      keys.gemini = legacy;
      store.setItem(KEY_STORAGE, JSON.stringify(keys));
    }
    store.removeItem(LEGACY_KEY_STORAGE);
  }

  // b. backfill the new cfg fields (only when a cfg was actually stored —
  // an absent cfg already reads back as DEFAULT_CFG).
  const raw = store.getItem(CFG_STORAGE);
  if (!raw) return;
  let cfg;
  try { cfg = JSON.parse(raw); } catch { return; }
  if (!cfg || typeof cfg !== 'object') return;
  let changed = false;
  for (const field of ['provider', 'baseURL', 'customModel']) {
    if (!(field in cfg)) {
      cfg[field] = DEFAULT_CFG[field];
      changed = true;
    }
  }
  if (changed) store.setItem(CFG_STORAGE, JSON.stringify(cfg));
}

migrate();

// Always returns all three slots; missing ones are `undefined` (never null) so
// JSON.stringify drops them and the stored blob stays minimal.
function readKeys() {
  migrate();
  const store = ls();
  let parsed = {};
  if (store) {
    try { parsed = JSON.parse(store.getItem(KEY_STORAGE) || '{}') || {}; } catch { parsed = {}; }
  }
  const keys = {};
  for (const id of PROVIDER_IDS) keys[id] = parsed[id] || undefined;
  return keys;
}

function writeKeys(keys) {
  const store = ls();
  if (!store) return;
  store.setItem(KEY_STORAGE, JSON.stringify(keys));
}

function activeProvider() {
  const id = getConfig().provider;
  return PROVIDERS[id] ? id : DEFAULT_CFG.provider;
}

function getKey(providerId) {
  const id = providerId || activeProvider();
  return readKeys()[id] ?? null;
}

function setKey(key) {
  const id = activeProvider();
  const keys = readKeys();
  if (key) keys[id] = key;
  else delete keys[id];
  writeKeys(keys);
}

function clearKey(providerId) {
  const id = providerId || activeProvider();
  const keys = readKeys();
  delete keys[id];
  writeKeys(keys);
}

function getConfig() {
  migrate();
  const store = ls();
  const raw = store ? store.getItem(CFG_STORAGE) : null;
  const base = { ...DEFAULT_CFG };
  if (!raw) return base;
  try {
    return { ...base, ...JSON.parse(raw) };
  } catch {
    return base;
  }
}

// Whitelisted: provider, model, baseURL, customModel, defaultPrompt,
// customPrompt. Anything else (notably an apiKey) is dropped so the
// browser-side key never round-trips through config.
function setConfig(patch) {
  const next = { ...getConfig() };
  if (patch && typeof patch.provider === 'string' && PROVIDERS[patch.provider.trim()]) {
    next.provider = patch.provider.trim();
  }
  if (patch && typeof patch.model === 'string') next.model = patch.model.trim();
  if (patch && typeof patch.baseURL === 'string') next.baseURL = patch.baseURL.trim();
  if (patch && typeof patch.customModel === 'string') next.customModel = patch.customModel.trim();
  if (patch && typeof patch.defaultPrompt === 'string') next.defaultPrompt = patch.defaultPrompt.trim();
  if (patch && typeof patch.customPrompt === 'string') next.customPrompt = patch.customPrompt;
  const store = ls();
  if (store) store.setItem(CFG_STORAGE, JSON.stringify(next));
  return next;
}

// ----- Provider implementations -------------------------------------------------
//
// Each impl returns the raw response text (string). Errors are normalised into
// the same shape the rest of the app already understands:
//   { code: 'NO_API_KEY' }            — missing/empty apiKey (raised by withLLM)
//   { code: 'INVALID_PROVIDER' }      — unknown providerId (raised by callLLM)
//   { code: 'SUMMARIZE_FAILED', status, body }   — non-2xx from the provider
//   { code: 'SUMMARIZE_EMPTY' }       — 2xx but no extractable text

// Shared across all 3 provider impls + listModels + pingConfig. Pulls the most
// useful error message out of a non-2xx Response, regardless of whether the
// provider puts it at `body.error.message` (Gemini) or `body.message` (others).
async function asError(res) {
  let body = {};
  try { body = await res.json(); } catch { /* non-JSON body — fall through */ }
  const msg = body?.error?.message || body?.message || `HTTP ${res.status}`;
  const err = new Error(msg);
  err.status = res.status;
  err.body = body;
  return err;
}

// Anthropic requires these 3 headers for any browser-direct call (the third
// one is the official CORS escape hatch). Centralised so listModels /
// pingConfig / callAnthropicImpl stay in sync.
function anthropicHeaders(apiKey) {
  return {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
}

async function callGeminiImpl({ apiKey, model, baseURL, systemPrompt, userText, history = [] }) {
  if (!model) model = PROVIDERS.gemini.defaultModel;
  const base = baseURL || PROVIDERS.gemini.defaultBaseURL;

  const contents = [];
  if (history.length) {
    for (const h of history) {
      // Gemini uses 'model' as the assistant role — same as our storage.
      contents.push({ role: h.role, parts: [{ text: h.text }] });
    }
  }
  const composed = `${systemPrompt}\n\n---\n\n${userText}`;
  contents.push({ role: 'user', parts: [{ text: composed }] });

  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents,
      generationConfig: { temperature: 0.4 },
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  if (!text) {
    const err = new Error('LLM trả về response rỗng');
    err.code = 'SUMMARIZE_EMPTY';
    throw err;
  }
  return text;
}

async function callAnthropicImpl({ apiKey, model, baseURL, systemPrompt, userText, history = [] }) {
  const base = baseURL || PROVIDERS.anthropic.defaultBaseURL;
  if (!model) model = PROVIDERS.anthropic.defaultModel;

  const messages = [];
  if (history.length) {
    for (const h of history) {
      const role = h.role === 'model' ? 'assistant' : 'user';
      messages.push({ role, content: [{ type: 'text', text: h.text }] });
    }
  }
  messages.push({ role: 'user', content: [{ type: 'text', text: userText }] });

  const url = `${base}/v1/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...anthropicHeaders(apiKey),
    },
    body: JSON.stringify({
      model,
      system: systemPrompt,
      messages,
      max_tokens: 8192,
      temperature: 0.4,
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  const text = data?.content?.filter(b => b.type === 'text').map(b => b.text || '').join('') || '';
  if (!text) {
    const err = new Error('LLM trả về response rỗng');
    err.code = 'SUMMARIZE_EMPTY';
    throw err;
  }
  return text;
}

async function callOpenAIImpl({ apiKey, model, baseURL, systemPrompt, userText, history = [] }) {
  const base = baseURL || PROVIDERS.openai.defaultBaseURL;
  if (!model) model = PROVIDERS.openai.defaultModel;

  const messages = [{ role: 'system', content: systemPrompt }];
  if (history.length) {
    for (const h of history) {
      const role = h.role === 'model' ? 'assistant' : 'user';
      messages.push({ role, content: h.text });
    }
  }
  messages.push({ role: 'user', content: userText });

  const url = `${base}/v1/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.4,
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  if (!text) {
    const err = new Error('LLM trả về response rỗng');
    err.code = 'SUMMARIZE_EMPTY';
    throw err;
  }
  return text;
}

// Single chokepoint for all 3 providers. Adding a fourth = one entry in
// PROVIDERS + one branch here.
async function callLLM({ apiKey, providerId, model, baseURL, systemPrompt, userText, history = [] }) {
  if (!providerId || !PROVIDERS[providerId]) {
    const err = new Error(`Unknown provider: ${providerId}`);
    err.code = 'INVALID_PROVIDER';
    throw err;
  }
  if (!apiKey) {
    const err = new Error('Chưa có API key cho provider này');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const args = { apiKey, model, baseURL, systemPrompt, userText, history };
  if (providerId === 'gemini') return callGeminiImpl(args);
  if (providerId === 'anthropic') return callAnthropicImpl(args);
  if (providerId === 'openai') return callOpenAIImpl(args);
  // Defensive: PROVIDERS validation above should already have caught this.
  const err = new Error(`Unknown provider: ${providerId}`);
  err.code = 'INVALID_PROVIDER';
  throw err;
}

// Centralised NO_API_KEY guard + provider/model plumbing. The 3 public callers
// (summarize / generateSuggestedQuestions / askQuestion) go through here.
async function withLLM({ systemPrompt, userText, history }) {
  const cfg = getConfig();
  const providerId = cfg.provider;
  const apiKey = getKey(providerId);
  if (!apiKey) {
    const err = new Error('Chưa có API key cho provider này');
    err.code = 'NO_API_KEY';
    throw err;
  }
  return callLLM({
    apiKey,
    providerId,
    model: cfg.customModel || cfg.model,
    baseURL: cfg.baseURL,
    systemPrompt,
    userText,
    history,
  });
}

// ----- Public callers ----------------------------------------------------------

async function summarize({ promptContent, transcript }) {
  const cfg = getConfig();
  // customPrompt (user textarea) wins over the server-supplied prompt template
  // when non-empty — gives the user full control without leaving the app.
  const basePrompt = (cfg.customPrompt || '').trim() || (promptContent || '').trim();
  const augmented = withTimestampRule(basePrompt);
  const summary = await withLLM({
    systemPrompt: augmented,
    userText: transcript,
  });
  return {
    summary,
    model: cfg.customModel || cfg.model,
    promptName: (cfg.customPrompt || '').trim() ? '__custom__' : cfg.defaultPrompt,
  };
}

const SUGGEST_PROMPT = `Đọc transcript và đề xuất 3 câu hỏi ngắn (< 12 từ/câu) về các điểm quan trọng nhất. Trả về JSON array.`;

const QA_SYSTEM_PROMPT = `Bạn là trợ lý trả lời câu hỏi về transcript sau. Trả lời ngắn gọn, tiếng Việt.`;

async function generateSuggestedQuestions(transcript) {
  const text = await withLLM({
    systemPrompt: SUGGEST_PROMPT,
    userText: transcript,
  });
  // Strip ```json fences
  const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  const match = cleaned.match(/\[[\s\S]*\]/);
  const json = match ? match[0] : cleaned;
  const arr = JSON.parse(json);
  if (!Array.isArray(arr)) throw new Error('LLM không trả JSON array');
  return arr.slice(0, 3).map(s => String(s).trim()).filter(Boolean);
}

async function askQuestion({ transcript, summary, question, history = [] }) {
  const userText = `${transcript}\n\n---\n\nTÓM TẮT:\n${summary}\n\n---\n\nCÂU HỎI:\n${question}`;
  const newHistory = [...history, { role: 'user', text: userText }];
  const answer = await withLLM({
    systemPrompt: QA_SYSTEM_PROMPT,
    userText,
    history: history, // do NOT include the just-pushed user turn — withLLM appends it
  });
  newHistory.push({ role: 'model', text: answer });
  return { answer, history: newHistory };
}

export {
  withTimestampRule,
  PROVIDERS,
  readKeys,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
  callLLM,
  summarize,
  generateSuggestedQuestions,
  askQuestion,
};
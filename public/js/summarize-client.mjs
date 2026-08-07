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
  // Self-heal flipped entries from the legacy setKey(key, providerId) bug.
  // If a stored entry has a key that is NOT a known provider id but a value
  // that IS, the map is inverted — swap it. Idempotent and tolerant: only
  // fixes entries that match the broken shape, leaves correct entries alone.
  // See summarize-client.mjs setKey(providerId, key) for the rationale.
  const providerIdSet = new Set(PROVIDER_IDS);
  let healed = false;
  for (const k of Object.keys(parsed)) {
    if (providerIdSet.has(k)) continue; // already correct shape
    const v = parsed[k];
    if (typeof v === 'string' && providerIdSet.has(v) && !parsed[v]) {
      parsed[v] = k;
      delete parsed[k];
      healed = true;
    }
  }
  if (healed && store) store.setItem(KEY_STORAGE, JSON.stringify(parsed));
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

// (providerId, key) — same order as clearKey(providerId). The earlier
// (key, providerId) order was counter-intuitive: every call site ended up
// writing `setKey(newProvider, newKey)`, which silently stored the new
// key value under the new provider ID as a literal key. Result was a
// flipped storage map like {"sk-Dz23…": "anthropic"} — the real slot
// never got the key, so re-opening the modal showed "Chưa có key".
function setKey(providerId, key) {
  const id = providerId || activeProvider();
  const keys = readKeys();
  const cleaned = sanitizeKey(key);
  if (cleaned) keys[id] = cleaned;
  else delete keys[id];
  writeKeys(keys);
}

// Strip whitespace, newlines, BOM, and wrapping quotes — common artifacts
// from copying keys out of an email or browser address bar. Leaves real
// content untouched; rejects keys that become empty after cleaning.
function sanitizeKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^﻿/, '')        // BOM
    .replace(/[\s\r\n\t]+/g, '') // all whitespace
    .replace(/^['"`]+|['"`]+$/g, ''); // wrapping quotes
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
      generationConfig: { temperature: 0.4, maxOutputTokens: 65536 },
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  const candidate = data?.candidates?.[0];
  const text = candidate?.content?.parts?.map(p => p.text || '').join('') || '';
  // Gemini truncates silently when the output exceeds maxOutputTokens — the
  // response is 2xx OK with finishReason="MAX_TOKENS" and no error. Without
  // this check, the user sees a summary that ends mid-sentence / mid-word and
  // has no idea why. Surface as a distinct error so the caller can decide
  // (retry with higher cap, or show a "response truncated" toast).
  if (candidate?.finishReason === 'MAX_TOKENS') {
    const err = new Error('LLM trả về response bị cắt (vượt maxOutputTokens)');
    err.code = 'SUMMARIZE_TRUNCATED';
    err.partialText = text;
    throw err;
  }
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
      // Anthropic REQUIRES max_tokens. Older code used 8192 which silently
      // truncated long Vietnamese summaries. claude-sonnet-4-5 and
      // claude-haiku-4-5 both cap at 64000 output tokens — use that so even
      // 4-hour videos finish. finishReason="max_tokens" still catches the
      // rare pathological case (see Gemini equivalent below for the same
      // pattern).
      max_tokens: 64000,
      temperature: 0.4,
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  // Anthropic returns stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' |
  // 'tool_use'. 'max_tokens' = output hit the cap mid-stream; same silent-
  // truncation failure mode as Gemini's finishReason="MAX_TOKENS".
  const text = data?.content?.filter(b => b.type === 'text').map(b => b.text || '').join('') || '';
  if (data?.stop_reason === 'max_tokens') {
    const err = new Error('LLM trả về response bị cắt (vượt max_tokens)');
    err.code = 'SUMMARIZE_TRUNCATED';
    err.partialText = text;
    throw err;
  }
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
      // OpenAI defaults to a model-specific cap (often 4096 for older models,
      // 16384 for gpt-4o family). Setting it explicitly to the gpt-4o family
      // max keeps long summaries complete and matches what we do for Gemini
      // (65536) and Anthropic (64000). OpenAI-compatible proxies (OpenRouter,
      // Ollama, etc.) typically honor the field at face value, so the cap is
      // best-effort there.
      max_tokens: 16384,
    }),
  });

  if (!res.ok) {
    const err = await asError(res);
    err.code = 'SUMMARIZE_FAILED';
    throw err;
  }

  const data = await res.json();
  const choice = data?.choices?.[0];
  const text = choice?.message?.content || '';
  // OpenAI uses finish_reason: 'stop' | 'length' | 'content_filter' |
  // 'tool_calls'. 'length' = output hit the cap mid-stream; same silent-
  // truncation failure mode as the other two providers.
  if (choice?.finish_reason === 'length') {
    const err = new Error('LLM trả về response bị cắt (vượt max_tokens)');
    err.code = 'SUMMARIZE_TRUNCATED';
    err.partialText = text;
    throw err;
  }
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
async function withLLM({ systemPrompt, userText, history, signal }) {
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
    signal,
  });
}

// ----- Public callers ----------------------------------------------------------

async function summarize({ promptContent, transcript, signal }) {
  const cfg = getConfig();
  // customPrompt (user textarea) wins over the server-supplied prompt template
  // when non-empty — gives the user full control without leaving the app.
  const basePrompt = (cfg.customPrompt || '').trim() || (promptContent || '').trim();
  const augmented = withTimestampRule(basePrompt);
  const summary = await withLLM({
    systemPrompt: augmented,
    userText: transcript,
    signal,
  });
  return {
    summary,
    model: cfg.customModel || cfg.model,
    promptName: (cfg.customPrompt || '').trim() ? '__custom__' : cfg.defaultPrompt,
  };
}

const SUGGEST_PROMPT = `Dựa trên tóm tắt video, đề xuất 3 câu hỏi ngắn (< 12 từ/câu) về các điểm quan trọng nhất mà người xem có thể muốn hỏi thêm. Trả về JSON array.`;

const QA_SYSTEM_PROMPT = `Bạn là trợ lý trả lời câu hỏi về nội dung một video YouTube (tiếng Việt).
Trước khi trả lời, đánh giá câu hỏi có liên quan nội dung video không. Nếu không, trả lời đúng câu: "Câu hỏi này không liên quan đến nội dung video." Không giải thích thêm.
Nếu có liên quan, trả lời ngắn gọn dựa trên tóm tắt và đoạn transcript được cung cấp.`;

// Refusal marker — LLM's canonical refusal phrase in the user's language.
// Must match `qa.refusalMarker` in public/js/locales/<locale>.json. We
// hard-code it here (instead of importing the locale file) because:
//   1. summarize-client.mjs runs in the browser before i18n.mjs has loaded
//   2. The LLM only produces refusals in one language per session
// Display fallback uses t('qa.refusal') from i18n.mjs.
const REFUSAL_TEXT = 'tôi không thể trả lời';

function isRefusal(answer) {
  return typeof answer === 'string' && answer.trim().startsWith(REFUSAL_TEXT);
}

async function generateSuggestedQuestions({ summary }) {
  const text = await withLLM({
    systemPrompt: SUGGEST_PROMPT,
    userText: summary,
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
  // Context strategy: send summary + best-overlap chunk of the transcript.
  // Transcript is typically 10× larger than the summary; picking the most
  // relevant paragraph cuts tokens by ~80% on long videos while keeping the
  // LLM grounded in the actual content (not just the summary).
  const chunk = pickChunk(transcript, question);
  const parts = [`TÓM TẮT:\n${summary}`];
  if (chunk) parts.push(`ĐOẠN LIÊN QUAN:\n${chunk}`);
  parts.push(`CÂU HỎI:\n${question}`);
  const userText = parts.join('\n\n---\n\n');

  // History stores ONLY the question, not the full prompt. The bubble UI
  // renders history text directly — leaking `TÓM TẮT:` / `ĐOẠN LIÊN QUAN:`
  // into the chat is noise the user does not want to see.
  const newHistory = [...history, { role: 'user', text: question }];
  const answer = await withLLM({
    systemPrompt: QA_SYSTEM_PROMPT,
    userText,
    history: history, // do NOT include the just-pushed user turn — withLLM appends it
  });
  newHistory.push({ role: 'model', text: answer });
  return { answer, history: newHistory };
}

// ---- Chunk selection ---------------------------------------------------------
//
// `pickChunk` returns the transcript paragraph that overlaps the question most
// (Jaccard on whitespace tokens). Output is capped at `budget` chars so we
// don't blow up the LLM context. Falls back to the first chunk if the
// transcript is short or no overlap is detected.

function tokenize(s) {
  return String(s || '').toLowerCase().split(/\s+/).filter(Boolean);
}

function jaccard(a, b) {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 && setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function splitByParagraph(text, maxChunk = 500) {
  const out = [];
  const paras = String(text || '').split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
  for (const p of paras) {
    if (p.length <= maxChunk) {
      out.push(p);
    } else {
      // Long paragraph — split on sentence boundaries, then hard cap.
      let buf = '';
      for (const sent of p.split(/(?<=[.!?])\s+/)) {
        if (buf.length + sent.length + 1 > maxChunk && buf) {
          out.push(buf);
          buf = sent;
        } else {
          buf = buf ? `${buf} ${sent}` : sent;
        }
      }
      if (buf) out.push(buf);
    }
  }
  return out;
}

function pickChunk(transcript, question, budget = 1500) {
  if (!transcript || typeof transcript !== 'string') return '';
  const chunks = splitByParagraph(transcript);
  if (chunks.length === 0) return '';
  if (chunks.length === 1) return chunks[0].slice(0, budget);

  const qTokens = tokenize(question);
  let best = chunks[0];
  let bestScore = -1;
  for (const c of chunks) {
    const s = jaccard(tokenize(c), qTokens);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  }
  return best.slice(0, budget);
}

// ----- Model listing + config ping ---------------------------------------------
//
// `listModels` returns the set of models a provider currently exposes. Used by
// the Settings modal to populate the Model dropdown dynamically. OpenAI + Gemini
// expose a list endpoint; Anthropic does not, so we fall back to the hardcoded
// `preset.models` and mark the result with `fallback:'preset'` so the UI can
// label it accordingly.
//
// `pingConfig` sends the cheapest possible completion to verify a (key + baseURL
// + model) combo works before the user kicks off a real summarize. Both funcs
// share the same 8s timeout + abort-signal convention.

const PING_TIMEOUT_MS = 8000;

function withTimeout(signal, onTimeout) {
  // Combine caller-provided abort with our own timeout into a single signal.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), PING_TIMEOUT_MS);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', () => ctrl.abort(signal.reason), { once: true });
  }
  onTimeout && onTimeout(timer);
  return ctrl.signal;
}

function classifyAbort(err) {
  if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return { ok: false, error: `Timeout sau ${PING_TIMEOUT_MS / 1000}s` };
  }
  return null;
}

export async function listModels(providerId, opts = {}) {
  const preset = PROVIDERS[providerId];
  if (!preset) return { ok: false, error: `Unknown provider: ${providerId}` };
  const { apiKey, baseURL, signal } = opts;
  // No key → use the preset list silently. Earlier we issued the request
  // anyway and got a 403; the modal now checks for a key first, but this
  // guard catches any other caller (e.g. refresh button) that forgets.
  if (!apiKey) {
    return { ok: true, models: [...preset.models], fallback: 'preset' };
  }
  const base = (baseURL || preset.defaultBaseURL).replace(/\/$/, '');

  let timer;
  const sig = withTimeout(signal, (t) => { timer = t; });
  try {
    if (providerId === 'gemini') {
      const url = `${base}/v1beta/models?key=${encodeURIComponent(apiKey ?? '')}`;
      const res = await fetch(url, { signal: sig });
      if (!res.ok) {
        const err = await asError(res);
        return { ok: false, error: err.message };
      }
      const data = await res.json();
      const models = (data.models ?? [])
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean);
      return { ok: true, models };
    }

    if (providerId === 'openai') {
      const url = `${base}/v1/models`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey ?? ''}` },
        signal: sig,
      });
      if (!res.ok) {
        const err = await asError(res);
        return { ok: false, error: err.message };
      }
      const data = await res.json();
      const models = (data.data ?? []).map((m) => m.id).filter(Boolean);
      return { ok: true, models };
    }

    if (providerId === 'anthropic') {
      // Expected to 404 — Anthropic doesn't expose /v1/models. Fall through to
      // the preset list so the user still has something to pick.
      const url = `${base}/v1/models`;
      try {
        const res = await fetch(url, {
          headers: anthropicHeaders(apiKey ?? ''),
          signal: sig,
        });
        if (res.ok) {
          const data = await res.json();
          const models = (data.data ?? []).map((m) => m.id).filter(Boolean);
          if (models.length) return { ok: true, models };
        }
      } catch { /* fall through to preset */ }
      return { ok: true, models: [...preset.models], fallback: 'preset' };
    }

    return { ok: false, error: `Unknown provider: ${providerId}` };
  } catch (err) {
    const aborted = classifyAbort(err);
    if (aborted) return aborted;
    return { ok: false, error: err.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function pingConfig(opts = {}) {
  const { providerId, apiKey, baseURL, model, signal } = opts;
  const preset = PROVIDERS[providerId];
  if (!preset) return { ok: false, error: `Unknown provider: ${providerId}` };
  const m = model || preset.defaultModel;
  const base = (baseURL || preset.defaultBaseURL).replace(/\/$/, '');
  const t0 = Date.now();

  let timer;
  const sig = withTimeout(signal, (t) => { timer = t; });
  try {
    let res;
    if (providerId === 'gemini') {
      const url = `${base}/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey ?? '')}`;
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
          generationConfig: { maxOutputTokens: 1, temperature: 0 },
        }),
        signal: sig,
      });
    } else if (providerId === 'anthropic') {
      const url = `${base}/v1/messages`;
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...anthropicHeaders(apiKey ?? '') },
        body: JSON.stringify({
          model: m,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        signal: sig,
      });
    } else if (providerId === 'openai') {
      const url = `${base}/v1/chat/completions`;
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey ?? ''}` },
        body: JSON.stringify({
          model: m,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        signal: sig,
      });
    } else {
      return { ok: false, error: `Unknown provider: ${providerId}` };
    }

    if (!res.ok) {
      const err = await asError(res);
      return { ok: false, error: err.message, status: res.status };
    }
    return { ok: true, latencyMs: Date.now() - t0 };
  } catch (err) {
    const aborted = classifyAbort(err);
    if (aborted) return aborted;
    return { ok: false, error: err.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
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
  REFUSAL_TEXT,
  isRefusal,
  pickChunk,
};
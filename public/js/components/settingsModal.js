import { setKey, getKey, setConfig, getConfig, PROVIDERS, readKeys, listModels, pingConfig } from '../summarize-client.mjs';
import { showToast } from './toast.js';
import { withButtonLoading } from './loading.js';

/**
 * Settings modal: provider + API key + model (Basic section, always visible)
 * and baseURL (Advanced section, collapsed).
 *
 * Prompt config (defaultPrompt + customPrompt) lives in a SEPARATE modal —
 * see `promptSettingsModal.js`. This one stays focused on AI provider setup.
 *
 * Save flow: validate → setConfig + setKey → pingConfig → on success close +
 * showToast(success) / on failure keep modal open with inline error + retry.
 *
 * Model list: auto-fetched on modal open via listModels(); cached per
 * providerId so re-opens are instant. Refresh button bypasses cache.
 */

const CUSTOM_MODEL_SENTINEL = '__custom__';
const PING_TIMEOUT_MS = 8000;

// Per-provider model list cache. Key = providerId; value = { models, baseURL,
// fetchedAt } so we can invalidate when the user changes baseURL.
const modelCache = new Map();

// Module-level singleton. Earlier, `mountSettingsModal()` was called from
// both sidebar.js and detail.js — that ran TWO independent closures, each
// with its own `modelCache` and `pingController`. When a user opened the
// modal from sidebar, saved, then re-opened from detail (or vice versa),
// the second `open()` could clear the form mid-save or stomp the in-flight
// ping's controller. The single, shared singleton below keeps one source of
// truth for both the cache and the active controller.
let _mounted = false;
let _singleton = null;

function getSingleton() {
  if (_singleton) return _singleton;
  const modal = document.getElementById('settings-modal');
  if (!modal) {
    _singleton = { open: async () => {} };
    return _singleton;
  }
  _singleton = buildModal(modal);
  _mounted = true;
  return _singleton;
}

export function mountSettingsModal() {
  return getSingleton();
}

function buildModal(modal) {

  // Module-scoped so Cancel + re-Retry share the same controller across re-renders.
  let pingController = null;

  async function renderForm(form, onCancel) {
    const cfg = getConfig();
    const keys = readKeys();
    const providerId = PROVIDERS[cfg.provider] ? cfg.provider : 'gemini';
    const preset = PROVIDERS[providerId];
    const currentKey = getKey(providerId);
    const hasKey = Boolean(currentKey);

    const providerOptionsHtml = Object.values(PROVIDERS).map((p) => {
      const sel = p.id === providerId ? 'selected' : '';
      return `<option value="${escapeHtml(p.id)}" ${sel}>${escapeHtml(p.label)}</option>`;
    }).join('');

    const cached = modelCache.get(providerId);
    const cachedBaseURL = cached?.baseURL ?? '';
    const isCacheFresh = cached && cached.baseURL === (cfg.baseURL || '');

    const modelList = isCacheFresh
      ? cached.models
      : preset.models;
    const modelChoice = (cfg.model && !modelList.includes(cfg.model))
      ? CUSTOM_MODEL_SENTINEL
      : (cfg.model || preset.defaultModel);
    const isCustomModel = modelChoice === CUSTOM_MODEL_SENTINEL;
    const customModelValue = isCustomModel
      ? (cfg.model || '')
      : (cfg.customModel || cfg.model || '');

    const modelOptionsHtml = modelList.map((m) => {
      const sel = !isCustomModel && m === cfg.model ? 'selected' : '';
      return `<option value="${escapeHtml(m)}" ${sel}>${escapeHtml(m)}</option>`;
    }).join('');
    const customSelected = isCustomModel ? 'selected' : '';

    const statusLabel = isCacheFresh
      ? `Model (${modelList.length} đã cache)`
      : `Model (${modelList.length} mặc định)`;

    form.innerHTML = `
      <div class="settings-section settings-section--basic">
        <div class="settings-section-header">
          <span>Cơ bản</span>
          <span class="settings-badge ${hasKey ? 'settings-badge--active' : 'settings-badge--muted'}" id="provider-key-badge">
            ${hasKey ? 'Đã có key' : 'Chưa có key'}
          </span>
        </div>

        <label>
          <span>Provider</span>
          <select name="provider" id="settings-provider">
            ${providerOptionsHtml}
          </select>
        </label>

        <label>
          <span>
            API key (${escapeHtml(preset.label)})
            ${hasKey ? '<span class="settings-badge settings-badge--active" id="settings-key-state">Đã lưu</span>' : ''}
          </span>
          <input type="password" name="apiKey" autocomplete="off" placeholder="${hasKey ? '•••••• (đã lưu — để trống nếu không muốn đổi)' : escapeHtml(preset.keyPlaceholder)}" />
          <small>${escapeHtml(preset.keyHint)}. Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
          ${hasKey ? `
          <button type="button" class="settings-btn-inline settings-btn-danger" id="settings-clear-key" title="Xoá key đã lưu cho ${escapeHtml(preset.label)}">
            🗑 Xoá key đã lưu
          </button>
          ` : `
          <div class="settings-get-key">
            Chưa có key? <a href="${escapeHtml(preset.keyURL)}" target="_blank" rel="noopener noreferrer">Lấy API key miễn phí tại ${escapeHtml(preset.label)} →</a>
          </div>
          `}
        </label>

        <label>
          <span class="settings-model-row">
            <span>Model</span>
            <button type="button" class="settings-btn-inline" id="settings-refresh-models" title="Tải lại danh sách model từ API">
              🔄 Refresh
            </button>
          </span>
          <select name="model" id="settings-model">
            ${modelOptionsHtml}
            <option value="${CUSTOM_MODEL_SENTINEL}" ${customSelected}>Khác (nhập tay)...</option>
          </select>
          <small class="settings-model-status" id="settings-model-status">${escapeHtml(statusLabel)}</small>
        </label>

        <label id="settings-custom-model-wrap" style="${isCustomModel ? '' : 'display: none;'}">
          <span>Tên model tuỳ chỉnh</span>
          <input type="text" name="customModelInput" id="settings-custom-model-input" value="${escapeHtml(customModelValue)}" placeholder="vd: gpt-4-turbo, claude-3-5-sonnet-latest, gemini-1.5-pro" />
          <small>Điền đúng model id mà provider của bạn hỗ trợ.</small>
        </label>

        <div class="settings-ping-result" id="settings-ping-result" hidden></div>
      </div>

      <details class="settings-section settings-section--advanced">
        <summary class="settings-section-header">
          <span>Nâng cao</span>
          <span class="settings-section-chevron">▾</span>
        </summary>

        ${preset.supportsBaseURL === false ? `
        <label class="settings-toggle">
          <input type="checkbox" id="settings-enable-baseurl" />
          <span>Dùng Base URL tuỳ chỉnh (proxy / OpenAI-compatible gateway)</span>
        </label>
        <label id="settings-baseurl-wrap" style="display: none;">
          <span>Base URL</span>
          <input type="text" name="baseURL" value="${escapeHtml(cfg.baseURL || '')}" placeholder="${escapeHtml(preset.defaultBaseURL)}" />
          <small>Mặc định của ${escapeHtml(preset.label)} là <code>${escapeHtml(preset.defaultBaseURL)}</code>. Chỉ đổi khi dùng proxy hoặc gateway tương thích.</small>
        </label>
        ` : `
        <label>
          <span>Base URL</span>
          <input type="text" name="baseURL" value="${escapeHtml(cfg.baseURL || '')}" placeholder="${escapeHtml(preset.defaultBaseURL)}" />
          <small>Dùng cho OpenAI-compatible (OpenRouter, Azure, Ollama...). Để trống = mặc định của provider.</small>
        </label>
        `}
      </details>

      <div class="settings-buttons">
        <button type="button" class="btn" id="settings-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary" id="settings-save">💾 Lưu &amp; kiểm tra</button>
      </div>
    `;

    const providerSelect = form.querySelector('#settings-provider');
    const modelSelect = form.querySelector('#settings-model');
    const customWrap = form.querySelector('#settings-custom-model-wrap');
    const refreshBtn = form.querySelector('#settings-refresh-models');
    const statusEl = form.querySelector('#settings-model-status');
    const pingPanel = form.querySelector('#settings-ping-result');
    const saveBtn = form.querySelector('#settings-save');

    // ---- Provider change: switch preset, invalidate cache, fetch new list
    providerSelect.addEventListener('change', async () => {
      const newProviderId = providerSelect.value;
      if (!PROVIDERS[newProviderId]) return;
      // Reset baseURL on provider switch. Without this, switching from
      // OpenAI (baseURL = api.openai.com) to Gemini would keep the OpenAI
      // URL — fetchModelsForForm would hit OpenAI's endpoint with a Gemini
      // key and return 401 "API key not valid", even though the user's key
      // is fine. Provider defaults already know their own endpoint.
      const priorCfg = getConfig();
      const newProviderPreset = PROVIDERS[newProviderId];
      const shouldResetBaseURL = newProviderPreset && newProviderPreset.supportsBaseURL === false;
      setConfig({
        provider: newProviderId,
        baseURL: shouldResetBaseURL ? '' : priorCfg.baseURL,
      });
      // Show inline warning if the new slot has no key — answers the
      // "Thiếu API key" question before the user even hits save.
      const newSlotHasKey = Boolean(getKey(newProviderId));
      if (!newSlotHasKey) {
        const otherProviders = Object.keys(PROVIDERS).filter((p) => p !== newProviderId && getKey(p));
        const hint = otherProviders.length
          ? ` (bạn đã có key cho ${otherProviders.map((p) => PROVIDERS[p].label).join(', ')} — không dùng chung được)`
          : '';
        pingPanel.hidden = false;
        pingPanel.innerHTML = `
          <div class="settings-ping-result__warn">
            ⚠ ${escapeHtml(newProviderPreset.label)} chưa có API key${hint}. Dán key vào ô phía trên rồi bấm Lưu.
          </div>`;
      }
      await renderForm(form, onCancel);
      // Re-render wipes form contents, so kick off fetch after re-render:
      fetchModelsForForm(form, newProviderId);
    });

    // ---- Model change: show/hide custom input without re-render
    modelSelect.addEventListener('change', () => {
      if (modelSelect.value === CUSTOM_MODEL_SENTINEL) {
        customWrap.style.display = '';
      } else {
        customWrap.style.display = 'none';
      }
    });

    // ---- Refresh button: force-fetch model list
    refreshBtn.addEventListener('click', async () => {
      const pid = providerSelect.value;
      await withButtonLoading(refreshBtn, async () => {
        modelCache.delete(pid); // force-refresh
        await fetchModelsForForm(form, pid);
      }, { label: 'Đang tải model...' });
    });

    // ---- Clear-key button: drops the stored key for this provider only.
    // The other 2 slots stay intact. Re-renders the form so the "Đã lưu"
    // badge disappears and the "Lấy API key" helper link returns.
    const clearKeyBtn = form.querySelector('#settings-clear-key');
    if (clearKeyBtn) {
      clearKeyBtn.addEventListener('click', async () => {
        const pid = providerSelect.value;
        if (!confirm(`Xoá API key đã lưu cho ${PROVIDERS[pid]?.label || pid}?`)) return;
        const { clearKey } = await import('../summarize-client.mjs');
        clearKey(pid);
        await renderForm(form, onCancel);
        fetchModelsForForm(form, pid);
        showToast('Đã xoá key', 'info');
      });
    }

    // ---- BaseURL toggle (for providers that don't need it by default)
    const enableBaseurl = form.querySelector('#settings-enable-baseurl');
    const baseurlWrap = form.querySelector('#settings-baseurl-wrap');
    if (enableBaseurl && baseurlWrap) {
      enableBaseurl.addEventListener('change', () => {
        baseurlWrap.style.display = enableBaseurl.checked ? '' : 'none';
      });
    }

    // ---- Cancel
    form.querySelector('#settings-cancel').addEventListener('click', () => {
      if (pingController) {
        pingController.abort();
        pingController = null;
      }
      if (onCancel) onCancel();
    });

    // ---- Save (async — calls pingConfig)
    form.onsubmit = async (e) => {
      e.preventDefault();
      await handleSave(form, { pingController, pingPanel, saveBtn, onCancel, afterSubmit: (controller) => { pingController = controller; } });
    };

    // Kick off an initial fetch for the current provider if no cache yet.
    if (!isCacheFresh) {
      fetchModelsForForm(form, providerId);
    }
  }

  /**
   * Fetch model list for a given provider and update the form's <select> in place.
   * No re-render — preserves user focus on other fields.
   */
  async function fetchModelsForForm(form, providerId) {
    const select = form.querySelector('#settings-model');
    const statusEl = form.querySelector('#settings-model-status');
    if (!select || !statusEl) return;

    const cfg = getConfig();
    const preset = PROVIDERS[providerId];
    const apiKey = getKey(providerId);

    // Skip the network call when no key is stored — without this guard, an
    // empty-key request hits the provider and returns 403, polluting the
    // console and the status line. The user just sees a friendly "no key"
    // hint instead.
    if (!apiKey) {
      statusEl.textContent = `Model (${preset.models.length} mặc định — dán API key để tải danh sách)`;
      return;
    }

    statusEl.textContent = 'Đang tải model...';

    const result = await listModels(providerId, {
      apiKey,
      baseURL: cfg.baseURL || '',
    });

    if (result.fallback === 'preset') {
      // Anthropic (or any future provider without a list endpoint): use preset
      // + cache so the user sees the same list next time without re-fetching.
      modelCache.set(providerId, {
        models: result.models,
        baseURL: cfg.baseURL || '',
      });
      statusEl.textContent = `Model (${result.models.length} mặc định — không fetch được)`;
      return;
    }

    if (!result.ok) {
      statusEl.textContent = `Lỗi fetch: ${result.error} — dùng ${preset.models.length} mặc định`;
      return;
    }

    modelCache.set(providerId, {
      models: result.models,
      baseURL: cfg.baseURL || '',
    });
    statusEl.textContent = `Model (${result.models.length} từ API)`;

    // Rebuild <option> list, preserving the user's current selection if still valid.
    const currentValue = select.value;
    const sentinelOption = `<option value="${CUSTOM_MODEL_SENTINEL}">Khác (nhập tay)...</option>`;
    const newOptions = result.models.map((m) => {
      const sel = m === currentValue ? 'selected' : '';
      return `<option value="${escapeHtml(m)}" ${sel}>${escapeHtml(m)}</option>`;
    }).join('');
    select.innerHTML = newOptions + sentinelOption;
  }

  /**
   * Save handler — validates, persists, runs pingConfig, and either closes +
   * shows success toast OR keeps modal open with inline error.
   */
  async function handleSave(form, { pingController, pingPanel, saveBtn, onCancel, afterSubmit }) {
    const data = new FormData(form);
    const newProvider = String(data.get('provider') || 'gemini');
    const modelChoice = String(data.get('model') || '');
    let newModel = modelChoice;
    let newCustomModel = '';
    if (modelChoice === CUSTOM_MODEL_SENTINEL) {
      newModel = String(data.get('customModelInput') || '').trim();
      newCustomModel = newModel;
    }
    const newBaseURL = String(data.get('baseURL') || '').trim();
    // For providers that don't support BaseURL by default, only honour the
    // field if the user explicitly opted in via the toggle checkbox.
    const preset = PROVIDERS[newProvider];
    const toggle = form.querySelector('#settings-enable-baseurl');
    const baseurlEnabled = !preset || preset.supportsBaseURL !== false || (toggle && toggle.checked);
    const effectiveBaseURL = baseurlEnabled ? newBaseURL : '';
    const newKey = String(data.get('apiKey') || '').trim();
    // Sanitize early so the ping AND the saved value are consistent. Earlier
    // versions only sanitized inside setKey — the raw key went to the ping,
    // so a paste with BOM/wrapping quotes made ping fail with
    // "API key not valid" while the stored value was clean. Sanitize here so
    // both paths see the same string.
    const cleanedNewKey = sanitizeKeyInline(newKey);

    // Validate key: must be in form input OR already saved for this provider.
    const effectiveKey = cleanedNewKey || getKey(newProvider);
    if (!effectiveKey) {
      // Detect the "I just switched providers and haven't pasted the new key"
      // case so the message points at the actual mismatch. Without this, users
      // see a bare "Thiếu API key" and don't realise the key they saved a
      // minute ago is for a different provider slot.
      const oldProvider = getConfig().provider;
      const otherSavedKeys = Object.entries(readKeys())
        .filter(([pid, k]) => k && pid !== newProvider)
        .map(([pid]) => PROVIDERS[pid]?.label || pid);
      const hint = (oldProvider !== newProvider && otherSavedKeys.length)
        ? `<br><small>Bạn đã có key cho ${otherSavedKeys.join(', ')} — key này không dùng được cho ${escapeHtml(preset.label)}. Lấy key mới tại <a href="${escapeHtml(preset.keyURL)}" target="_blank" rel="noopener noreferrer">${escapeHtml(preset.label)}</a>.</small>`
        : '';
      pingPanel.hidden = false;
      pingPanel.innerHTML = `
        <div class="settings-ping-result__error">
          ❌ Thiếu API key cho ${escapeHtml(preset.label)}. Dán key vào ô phía trên trước khi lưu.${hint}
        </div>`;
      return;
    }

    // Soft-check the key prefix against the chosen provider. Catches the
    // common "I pasted my OpenAI key into Gemini" mistake before burning a
    // roundtrip. Non-blocking — just a warning + still proceeds to ping.
    if (cleanedNewKey) {
      const preset = PROVIDERS[newProvider];
      const expectedPrefix = preset?.keyPrefix;
      if (expectedPrefix && !cleanedNewKey.startsWith(expectedPrefix)) {
        pingPanel.hidden = false;
        pingPanel.innerHTML = `
          <div class="settings-ping-result__warn">
            ⚠ Key <code>${escapeHtml(cleanedNewKey.slice(0, 8))}…</code> không bắt đầu bằng
            <code>${escapeHtml(expectedPrefix)}</code> — đây là key của ${escapeHtml(preset.label)} chứ?
            Vẫn lưu và thử ping...
          </div>`;
        // Don't return — continue to persist + ping so the user gets the
        // real server verdict.
      }
    }

    // Persist first — user wants this config to stick even if ping fails.
    setConfig({
      provider: newProvider,
      model: newModel,
      baseURL: effectiveBaseURL,
      customModel: newCustomModel,
    });
    if (cleanedNewKey) setKey(newProvider, cleanedNewKey);

    // Run ping with our own AbortController so Cancel works.
    const controller = new AbortController();
    afterSubmit(controller);
    const timer = setTimeout(() => controller.abort(new Error('timeout')), PING_TIMEOUT_MS);
    saveBtn.disabled = true;
    pingPanel.hidden = false;
    pingPanel.innerHTML = `<div class="settings-ping-result__loading"><img class="spinner" src="/loading/cat-loader.gif" alt=""> Đang kiểm tra cấu hình...</div>`;

    const result = await pingConfig({
      providerId: newProvider,
      apiKey: effectiveKey,
      baseURL: effectiveBaseURL,
      model: newCustomModel || newModel,
      signal: controller.signal,
    });
    clearTimeout(timer);
    saveBtn.disabled = false;

    if (result.ok) {
      pingPanel.hidden = true;
      showToast(`Cấu hình OK (~${result.latencyMs}ms)`, 'success');
      // Invalidate model cache if baseURL changed — re-fetch next time.
      const cached = modelCache.get(newProvider);
      if (cached && cached.baseURL !== (newBaseURL || '')) {
        modelCache.delete(newProvider);
      }
      modal.classList.add('hidden');
      return;
    }

    // Failure: keep modal open, show error + retry.
    const errMsg = result.error || 'Lỗi không xác định';
    const errStatus = result.status ? ` [HTTP ${result.status}]` : '';
    pingPanel.innerHTML = `
      <div class="settings-ping-result__error">
        ❌ Ping thất bại${errStatus}: ${escapeHtml(errMsg)}
      </div>
      <button type="button" class="btn" id="settings-ping-retry">🔄 Thử lại</button>
    `;
    const retryBtn = form.querySelector('#settings-ping-retry');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        // Re-trigger the form submit, which re-runs handleSave end-to-end.
        form.requestSubmit(saveBtn);
      });
    }
  }

  return {
    async open() {
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';

      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => {
        if (pingController) {
          pingController.abort();
          pingController = null;
        }
        modal.classList.add('hidden');
      });
      content.appendChild(close);

      const h2 = document.createElement('h2');
      h2.textContent = '⚙ Cấu hình tóm tắt';
      content.appendChild(h2);

      const help = document.createElement('p');
      help.className = 'settings-help';
      help.textContent = 'Mẹo: lấy API key miễn phí cho provider bạn chọn. FAQ có hướng dẫn từng loại.';
      content.appendChild(help);

      const faqLink = document.createElement('p');
      faqLink.className = 'settings-faq-link';
      faqLink.innerHTML = `❓ Có thắc mắc? <a href="/faq" target="_blank" rel="noopener noreferrer">Xem câu hỏi thường gặp</a> (mở tab mới)`;
      content.appendChild(faqLink);

      const form = document.createElement('form');
      form.className = 'settings-form';
      content.appendChild(form);
      modal.appendChild(content);

      await renderForm(form, () => { modal.classList.add('hidden'); });

      modal.classList.remove('hidden');
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (pingController) {
            pingController.abort();
            pingController = null;
          }
          modal.classList.add('hidden');
        }
      });
    },
  };
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Mirror of `sanitizeKey` in summarize-client.mjs, kept here so the form's
// pre-ping preview matches what will actually be persisted. Without this,
// a paste with BOM/wrapping quotes made the ping fail ("API key not valid")
// while the stored value was clean — rebuilding a phantom key rejection.
function sanitizeKeyInline(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^﻿/, '')
    .replace(/[\s\r\n\t]+/g, '')
    .replace(/^['"`]+|['"`]+$/g, '');
}
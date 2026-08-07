import { setKey, getKey, setConfig, getConfig, PROVIDERS, readKeys, listModels, pingConfig } from '../summarize-client.mjs';
import { api } from '../api.js';
import { showToast } from './toast.js';
import { withButtonLoading } from './loading.js';
import { t, onLocaleChange } from '../i18n.mjs';

/**
 * Settings modal — single tabbed dialog owning BOTH AI config and prompt
 * config. Replaces the two separate modals (settingsModal + promptSettingsModal)
 * that previously shared the same row in the sidebar.
 *
 * Tabs:
 *   1. 🤖 AI      — provider, key, model, baseURL (Advanced open by default
 *                   per user feedback — power users / proxy / OpenRouter)
 *   2. 📝 Prompt  — default prompt dropdown + custom prompt textarea (open
 *                   by default, mirrors AI's Advanced)
 *
 * Save flow: validate → setConfig + setKey → pingConfig → on success close +
 * showToast(success) / on failure keep modal open with inline error + retry.
 *
 * Model list: auto-fetched when the AI tab first opens via listModels();
 * cached per providerId so tab switches are instant. Refresh button bypasses
 * cache.
 *
 * Lazy-render: each tab pane is built the first time it's activated, not
 * when the modal opens. Opening stays snappy even if listPrompts / listModels
 * is slow.
 */

const CUSTOM_MODEL_SENTINEL = '__custom__';
const PING_TIMEOUT_MS = 8000;

// Per-provider model list cache. Key = providerId; value = { models, baseURL,
// fetchedAt } so we can invalidate when the user changes baseURL.
const modelCache = new Map();

// Singleton — `mountSettingsModal()` is called from both sidebar.js and
// detail.js. Without this, two independent closures would stomp each other's
// modelCache + active ping controller.
let _singleton = null;

const TAB_KEYS = {
  ai: 'settings.tabAi',
  prompt: 'settings.tabPrompt',
};

// Tab list — ordered. Used by renderShell (tab bar), open({initialTab})
// (validation), and switchTab (id validation). Labels are i18n-resolved
// per-tab via TAB_KEYS so the names below stay stable identifiers.
const TABS = [
  { id: 'ai' },
  { id: 'prompt' },
];

function getSingleton() {
  if (_singleton) return _singleton;
  const modal = document.getElementById('settings-modal');
  if (!modal) {
    _singleton = { open: async () => {} };
    return _singleton;
  }
  _singleton = buildModal(modal);
  return _singleton;
}

export function mountSettingsModal() {
  return getSingleton();
}

function buildModal(modal) {
  // Module-scoped so Cancel + re-Retry share the same controller across
  // re-renders and tab switches.
  let pingController = null;
  // Single mutable reference for the shell-level feedback panel. Created
  // by renderShell, read by handleSave. Using a const wrapper so handleSave
  // sees the latest assignment without a separate setter function.
  const feedbackHolder = { el: null };
  // Last-active tab. Survives modal close/reopen so users return where they
  // left off. Default to AI tab on first ever open.
  let activeTab = 'ai';
  // Lazy-rendered tab panes. Key = tab id; value = HTML string. Filled in on
  // first tab activation, then reused.
  const renderedPane = new Map();
  // Track whether each tab has been "primed" (wiring attached). Separate from
  // renderedPane because the form HTML can be the same but event handlers
  // need re-attaching after a tab is re-rendered.
  const primedPane = new Set();

  /**
   * Open the modal.
   * @param {{ initialTab?: 'ai'|'prompt' }} [opts]
   */
  async function open(opts = {}) {
    if (opts.initialTab && TABS.some((tabSpec) => tabSpec.id === opts.initialTab)) {
      activeTab = opts.initialTab;
    }
    renderShell();
    // Make sure the active tab is rendered + primed before showing, so the
    // user doesn't see an empty pane flicker.
    await ensureTabReady(activeTab);
    modal.classList.remove('hidden');
  }

  function close() {
    if (pingController) {
      pingController.abort();
      pingController = null;
    }
    modal.classList.add('hidden');
  }

  function renderShell() {
    // Only build shell + tab bar once per modal open. Re-opening should keep
    // the previously-rendered panes (so AI → close → reopen doesn't refetch
    // model list).
    if (modal.querySelector('.settings-shell')) return;

    const shell = document.createElement('div');
    shell.className = 'modal__content settings-shell';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'modal__close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', close);
    shell.appendChild(closeBtn);

    const title = document.createElement('h2');
    title.id = 'settings-modal-title';
    title.textContent = t('settings.title');
    shell.appendChild(title);

    const tabBar = document.createElement('div');
    tabBar.className = 'settings-tabs';
    tabBar.setAttribute('role', 'tablist');
    for (const tabSpec of TABS) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'settings-tab';
      tab.dataset.tabId = tabSpec.id;
      tab.setAttribute('role', 'tab');
      tab.textContent = t(TAB_KEYS[tabSpec.id]);
      if (tabSpec.id === activeTab) tab.classList.add('settings-tab--active');
      tab.addEventListener('click', () => switchTab(tabSpec.id));
      tabBar.appendChild(tab);
    }
    shell.appendChild(tabBar);

    // Shell-level feedback panel — lives ABOVE the tab body so errors and
    // ping status are visible regardless of which tab is active. The
    // AI form still has its own #settings-ping-result for in-form context,
    // but anything modal-wide (validation rejection on the Prompt tab,
    // ping failure) goes here.
    const feedbackEl = document.createElement('div');
    feedbackEl.className = 'settings-feedback';
    feedbackEl.id = 'settings-feedback';
    feedbackEl.hidden = true;
    shell.appendChild(feedbackEl);
    feedbackHolder.el = feedbackEl;

    const tabBody = document.createElement('div');
    tabBody.className = 'settings-tab-body';
    tabBody.dataset.tabBody = 'true';
    shell.appendChild(tabBody);

    const buttons = document.createElement('div');
    buttons.className = 'settings-buttons';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = t('settings.cancel');
    cancelBtn.addEventListener('click', close);
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn btn--primary';
    saveBtn.id = 'settings-save';
    saveBtn.textContent = t('settings.save');
    buttons.appendChild(cancelBtn);
    buttons.appendChild(saveBtn);
    shell.appendChild(buttons);

    // Single hidden form spanning both tabs. The save handler reads FormData
    // across whichever panes are currently in the DOM, so we re-build the
    // form fragment on every tab switch by re-rendering the active pane
    // inside a wrapper <form>. See ensureTabReady().
    modal.appendChild(shell);

    // Save handler — calls handleSave directly rather than going through
    // form.requestSubmit. The save button lives in the shell, OUTSIDE the
    // form (which lives in .settings-tab-body), so requestSubmit works but
    // a direct call removes the form-association question entirely. The
    // form's onsubmit still wires up handleSave so pressing Enter inside
    // an input also saves.
    saveBtn.addEventListener('click', () => { handleSave(); });

    // Backdrop click closes (mirrors preview modal pattern).
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });
  }

  async function switchTab(tabId) {
    if (!TABS.some((tabSpec) => tabSpec.id === tabId)) return;
    activeTab = tabId;
    // Update tab bar visuals.
    for (const btn of modal.querySelectorAll('.settings-tab')) {
      btn.classList.toggle('settings-tab--active', btn.dataset.tabId === tabId);
    }
    await ensureTabReady(tabId);
  }

  async function ensureTabReady(tabId) {
    const body = modal.querySelector('.settings-tab-body');
    if (!body) return;

    // Build the form on first activation (or re-build after a refresh).
    if (!renderedPane.has(tabId)) {
      const form = document.createElement('form');
      form.className = 'settings-form';
      form.dataset.tab = tabId;
      if (tabId === 'ai') {
        renderAiForm(form);
      } else {
        await renderPromptForm(form);
      }
      renderedPane.set(tabId, form);
      primedPane.delete(tabId);
    }

    // Re-attach event handlers (form.innerHTML changes via tab content)
    // before swapping the pane in.
    if (!primedPane.has(tabId)) {
      const form = renderedPane.get(tabId);
      if (tabId === 'ai') {
        primeAiForm(form);
      } else {
        primePromptForm(form);
      }
      primedPane.add(tabId);
    }

    // Swap in the active pane. Replace the previous form entirely so the
    // single save button at the shell level picks up the right FormData.
    body.innerHTML = '';
    body.appendChild(renderedPane.get(tabId));
  }

  // Locale change → drop cached shell + panes so the next open re-renders
  // every label (title, tab bar, save/cancel, AI form, Prompt form). The
  // shell's renderShell() is gated by a class presence check, so we wipe
  // the shell + panes here.
  onLocaleChange(() => {
    if (!modal.classList.contains('hidden')) {
      // Modal currently visible — close + reopen so labels refresh.
      modal.classList.add('hidden');
    }
    const shell = modal.querySelector('.settings-shell');
    if (shell) shell.remove();
    renderedPane.clear();
    primedPane.clear();
  });

  // ---- AI tab ----------------------------------------------------------
  // Same shape as the original settingsModal — provider / API key / model /
  // baseURL + ping panel. Wrapped in a tab pane.

  function renderAiForm(form) {
    const cfg = getConfig();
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
        ? t('settings.ai.modelStatusCached', { n: modelList.length })
        : t('settings.ai.modelStatusDefault', { n: modelList.length });

    form.innerHTML = `
      <div class="settings-section settings-section--basic">
        <div class="settings-section-header">
          <span>${t('settings.ai.summaryBadge')}</span>
          <span class="settings-badge ${hasKey ? 'settings-badge--active' : 'settings-badge--muted'}" id="provider-key-badge">
            ${hasKey ? t('settings.ai.hasKey') : t('settings.ai.noKey')}
          </span>
        </div>

        <p class="settings-help">
          ${t('settings.ai.help')}
        </p>

        <label>
          <span>Provider</span>
          <select name="provider" id="settings-provider">
            ${providerOptionsHtml}
          </select>
        </label>

        <label>
          <span>
            ${t('settings.ai.apiKeyLabel', { label: escapeHtml(preset.label) })}
            ${hasKey ? `<span class="settings-badge settings-badge--active" id="settings-key-state">${t('settings.ai.keySaved')}</span>` : ''}
          </span>
          <input type="password" name="apiKey" autocomplete="off" placeholder="${hasKey ? t('settings.ai.apiKeyPlaceholder') : escapeHtml(preset.keyPlaceholder)}" />
          <small>${escapeHtml(preset.keyHint)}.</small>
          ${hasKey ? `
          <button type="button" class="settings-btn-inline settings-btn-danger" id="settings-clear-key" title="${t('settings.ai.clearKeyTitle', { label: escapeHtml(preset.label) })}">
            ${t('settings.ai.clearKey')}
          </button>
          ` : `
          <div class="settings-get-key">
            ${t('settings.ai.getKeyPrompt')} <a href="${escapeHtml(preset.keyURL)}" target="_blank" rel="noopener noreferrer">${t('settings.ai.getKeyLink', { label: escapeHtml(preset.label) })}</a>
          </div>
          `}
        </label>

        <label>
          <span class="settings-model-row">
            <span>Model</span>
            <button type="button" class="settings-btn-inline" id="settings-refresh-models" title="${t('settings.ai.modelRefreshTitle')}">
              ${t('settings.ai.modelRefresh')}
            </button>
          </span>
          <select name="model" id="settings-model">
            ${modelOptionsHtml}
            <option value="${CUSTOM_MODEL_SENTINEL}" ${customSelected}>${t('settings.ai.customOption')}</option>
          </select>
          <small class="settings-model-status" id="settings-model-status">${escapeHtml(statusLabel)}</small>
        </label>

        <label id="settings-custom-model-wrap" style="${isCustomModel ? '' : 'display: none;'}">
          <span>${t('settings.ai.customLabel')}</span>
          <input type="text" name="customModelInput" id="settings-custom-model-input" value="${escapeHtml(customModelValue)}" placeholder="vd: gpt-4-turbo, claude-3-5-sonnet-latest, gemini-1.5-pro" />
          <small>${t('settings.ai.customHint')}</small>
        </label>

        <div class="settings-ping-result" id="settings-ping-result" hidden></div>
      </div>

      <details class="settings-section settings-section--advanced" open>
        <summary class="settings-section-header">
          <span>${t('settings.ai.advancedBaseUrl')}</span>
          <span class="settings-section-chevron">▾</span>
        </summary>

        ${preset.supportsBaseURL === false ? `
        <label class="settings-toggle">
          <input type="checkbox" id="settings-enable-baseurl" />
          <span>${t('settings.ai.useCustomBaseUrl')}</span>
        </label>
        <label id="settings-baseurl-wrap" style="display: none;">
          <span>${t('settings.ai.baseUrlLabel')}</span>
          <input type="text" name="baseURL" value="${escapeHtml(cfg.baseURL || '')}" placeholder="${escapeHtml(preset.defaultBaseURL)}" />
          <small>${t('settings.ai.baseUrlDefaultHint', { label: escapeHtml(preset.label), url: escapeHtml(preset.defaultBaseURL) })}</small>
        </label>
        ` : `
        <label>
          <span>${t('settings.ai.baseUrlLabel')}</span>
          <input type="text" name="baseURL" value="${escapeHtml(cfg.baseURL || '')}" placeholder="${escapeHtml(preset.defaultBaseURL)}" />
          <small>${t('settings.ai.baseUrlOpenAIHint')}</small>
        </label>
        `}
      </details>
    `;

    // After AI form re-renders (e.g. on provider change), prime again so
    // event handlers are re-attached. The first prime happens via
    // ensureTabReady; we also re-prime when the form is rebuilt inline by
    // the provider-change handler.
  }

  function primeAiForm(form) {
    // Dirty flag — set on any AI input change so handleSave can skip the
    // API-key validation + ping round-trip when the user only edited the
    // Prompt tab. Without this, "lưu prompt" forces the user to also set
    // an API key even when they're not changing any AI config.
    form._aiDirty = false;
    const markAiDirty = () => { form._aiDirty = true; };

    const providerSelect = form.querySelector('#settings-provider');
    const modelSelect = form.querySelector('#settings-model');
    const customWrap = form.querySelector('#settings-custom-model-wrap');
    const refreshBtn = form.querySelector('#settings-refresh-models');
    const statusEl = form.querySelector('#settings-model-status');
    const enableBaseurl = form.querySelector('#settings-enable-baseurl');
    const baseurlWrap = form.querySelector('#settings-baseurl-wrap');
    const apiKeyInput = form.querySelector('input[name="apiKey"]');
    const baseURLInput = form.querySelector('input[name="baseURL"]');
    const customModelInput = form.querySelector('input[name="customModelInput"]');

    // Any keystroke on an AI input marks the form dirty. Key change also
    // marks dirty so a fresh paste-then-save path requires ping.
    providerSelect.addEventListener('change', () => markAiDirty());
    modelSelect.addEventListener('change', () => markAiDirty());
    if (apiKeyInput) apiKeyInput.addEventListener('input', () => markAiDirty());
    if (baseURLInput) baseURLInput.addEventListener('input', () => markAiDirty());
    if (customModelInput) customModelInput.addEventListener('input', () => markAiDirty());
    if (enableBaseurl) enableBaseurl.addEventListener('change', () => markAiDirty());

    providerSelect.addEventListener('change', async () => {
      const newProviderId = providerSelect.value;
      if (!PROVIDERS[newProviderId]) return;
      // Reset baseURL on provider switch so we don't hit OpenAI's endpoint
      // with a Gemini key (401 "API key not valid"). Provider defaults
      // already know their own endpoint.
      const priorCfg = getConfig();
      const newProviderPreset = PROVIDERS[newProviderId];
      const shouldResetBaseURL = newProviderPreset && newProviderPreset.supportsBaseURL === false;
      setConfig({
        provider: newProviderId,
        baseURL: shouldResetBaseURL ? '' : priorCfg.baseURL,
      });
      const newSlotHasKey = Boolean(getKey(newProviderId));
      if (!newSlotHasKey) {
        const otherProviders = Object.keys(PROVIDERS).filter((p) => p !== newProviderId && getKey(p));
        const hint = otherProviders.length
          ? t('settings.ai.switchNoKeyHint', { labels: otherProviders.map((p) => PROVIDERS[p].label).join(', ') })
          : '';
        const pingPanel = form.querySelector('#settings-ping-result');
        pingPanel.hidden = false;
        pingPanel.innerHTML = `
          <div class="settings-ping-result__warn">
            ${t('settings.ai.switchNoKeyWarn', { label: escapeHtml(newProviderPreset.label), hint })}
          </div>`;
      }
      // Rebuild AI pane to reflect the new provider's defaults + presets.
      renderedPane.delete('ai');
      primedPane.delete('ai');
      await ensureTabReady('ai');
      // Kick off model list fetch for the new provider.
      const freshForm = renderedPane.get('ai');
      fetchModelsForForm(freshForm, newProviderId);
    });

    modelSelect.addEventListener('change', () => {
      if (modelSelect.value === CUSTOM_MODEL_SENTINEL) {
        customWrap.style.display = '';
      } else {
        customWrap.style.display = 'none';
      }
    });

    refreshBtn.addEventListener('click', async () => {
      const pid = providerSelect.value;
      await withButtonLoading(refreshBtn, async () => {
        modelCache.delete(pid);
        await fetchModelsForForm(form, pid);
      }, { label: t('settings.ai.modelStatusLoading') });
    });

    const clearKeyBtn = form.querySelector('#settings-clear-key');
    if (clearKeyBtn) {
      clearKeyBtn.addEventListener('click', async () => {
        const pid = providerSelect.value;
        if (!confirm(t('settings.ai.clearKeyTitle', { label: PROVIDERS[pid]?.label || pid }))) return;
        const { clearKey } = await import('../summarize-client.mjs');
        clearKey(pid);
        renderedPane.delete('ai');
        primedPane.delete('ai');
        await ensureTabReady('ai');
        const freshForm = renderedPane.get('ai');
        fetchModelsForForm(freshForm, pid);
        showToast(t('settings.ai.keyRemoved'), 'info');
      });
    }

    if (enableBaseurl && baseurlWrap) {
      enableBaseurl.addEventListener('change', () => {
        baseurlWrap.style.display = enableBaseurl.checked ? '' : 'none';
      });
    }

    // Form-level submit. The shell-level saveBtn dispatches requestSubmit,
    // so this fires once even though we have two tabs of fields. Prompt
    // tab fields aren't on this form; they're saved alongside from the
    // pane cache. See handleSave.
    form.onsubmit = async (e) => {
      e.preventDefault();
      await handleSave();
    };

    // Kick off initial fetch for the current provider if no cache yet.
    const cfg = getConfig();
    const providerId = PROVIDERS[cfg.provider] ? cfg.provider : 'gemini';
    const cached = modelCache.get(providerId);
    const isCacheFresh = cached && cached.baseURL === (cfg.baseURL || '');
    if (!isCacheFresh) {
      fetchModelsForForm(form, providerId);
    }
  }

  /**
   * Fetch model list for a given provider and update the form's <select> in
   * place. No re-render — preserves user focus on other fields.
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
    // console and the status line.
    if (!apiKey) {
      statusEl.textContent = t('settings.ai.modelStatusDefaultNoKey', { n: preset.models.length });
      return;
    }

    statusEl.textContent = t('settings.ai.modelStatusLoading');

    const result = await listModels(providerId, {
      apiKey,
      baseURL: cfg.baseURL || '',
    });

    if (result.fallback === 'preset') {
      modelCache.set(providerId, {
        models: result.models,
        baseURL: cfg.baseURL || '',
      });
      statusEl.textContent = t('settings.ai.modelStatusDefaultFetchFailed', { n: result.models.length });
      return;
    }

    if (!result.ok) {
      statusEl.textContent = t('settings.ai.modelStatusFetchError', { err: result.error, n: preset.models.length });
      return;
    }

    modelCache.set(providerId, {
      models: result.models,
      baseURL: cfg.baseURL || '',
    });
    statusEl.textContent = t('settings.ai.modelStatusFetched', { n: result.models.length });

    const currentValue = select.value;
    const sentinelOption = `<option value="${CUSTOM_MODEL_SENTINEL}">${t('settings.ai.customOption')}</option>`;
    const newOptions = result.models.map((m) => {
      const sel = m === currentValue ? 'selected' : '';
      return `<option value="${escapeHtml(m)}" ${sel}>${escapeHtml(m)}</option>`;
    }).join('');
    select.innerHTML = newOptions + sentinelOption;
  }

  // ---- Prompt tab ------------------------------------------------------

  async function renderPromptForm(form) {
    const cfg = getConfig();
    const prompts = await api.listPrompts();

    const promptOptionsHtml = prompts.map(p => {
      const sel = cfg.defaultPrompt === p.name ? 'selected' : '';
      return `<option value="${escapeHtml(p.name)}" ${sel}>${escapeHtml(p.name)}</option>`;
    }).join('');

    const customPrompt = cfg.customPrompt || '';
    const isCustom = customPrompt.trim().length > 0;

    // Default the textarea to the selected default prompt's content so the
    // user can see what they're about to override. Empty textarea makes the
    // user think "what would I write here?".
    const promptsByName = {};
    for (const p of prompts) promptsByName[p.name] = p;
    const initialCustomText = isCustom
      ? customPrompt
      : (promptsByName[cfg.defaultPrompt]?.content || customPrompt);

    form.innerHTML = `
      <div class="settings-section settings-section--basic">
        <div class="settings-section-header">
          <span>${t('settings.prompt.templateLabel')}</span>
          <span class="settings-badge ${isCustom ? 'settings-badge--muted' : 'settings-badge--active'}" id="default-prompt-badge">
            ${isCustom ? t('settings.prompt.overridden') : t('settings.prompt.active')}
          </span>
        </div>

        <p class="settings-help">
          ${t('settings.prompt.help')}
        </p>

        <label>
          <span>${t('settings.prompt.defaultLabel')}</span>
          <select name="defaultPrompt">
            ${promptOptionsHtml}
          </select>
          <small>${t('settings.prompt.defaultHint')}</small>
        </label>
      </div>

      <details class="settings-section settings-section--advanced" open>
        <summary class="settings-section-header">
          <span>${t('settings.prompt.advancedCustom')}</span>
          <span class="settings-badge ${isCustom ? 'settings-badge--active' : 'settings-badge--muted'}" id="custom-prompt-badge">
            ${isCustom ? t('settings.prompt.active') : t('settings.prompt.bypassed')}
          </span>
        </summary>

        <label>
          <span>${t('settings.prompt.customLabel')}</span>
          <textarea name="customPrompt" id="custom-prompt-textarea" rows="8" placeholder="${t('settings.prompt.customPlaceholder')}">${escapeHtml(initialCustomText)}</textarea>
          <small>${t('settings.prompt.customHint')}</small>
        </label>
      </details>
    `;

    // Cache the promptsByName on the form element so primePromptForm (which
    // runs after innerHTML wipes) can look up content for the dropdown.
    form._promptsByName = promptsByName;
  }

  function primePromptForm(form) {
    const ta = form.querySelector('#custom-prompt-textarea');
    const select = form.querySelector('select[name="defaultPrompt"]');
    const customBadge = form.querySelector('#custom-prompt-badge');
    const defaultBadge = form.querySelector('#default-prompt-badge');

    const refreshBadges = () => {
      const on = ta.value.trim().length > 0;
      customBadge.textContent = on ? t('settings.prompt.active') : t('settings.prompt.bypassed');
      customBadge.className = `settings-badge ${on ? 'settings-badge--active' : 'settings-badge--muted'}`;
      defaultBadge.textContent = on ? t('settings.prompt.overridden') : t('settings.prompt.active');
      defaultBadge.className = `settings-badge ${on ? 'settings-badge--muted' : 'settings-badge--active'}`;
    };
    ta.addEventListener('input', refreshBadges);

    // When the user picks a different default prompt, copy its content into
    // the textarea so they can see + tweak it.
    select.addEventListener('change', () => {
      const picked = (form._promptsByName || {})[select.value];
      if (picked && typeof picked.content === 'string') {
        ta.value = picked.content;
        refreshBadges();
      }
    });

    // Submit handler — same pattern as AI tab.
    form.onsubmit = async (e) => {
      e.preventDefault();
      await handleSave();
    };
  }

  // ---- Save (modal-wide: reads from whichever form is in DOM) ----------

  async function handleSave() {
    const saveBtn = document.getElementById('settings-save');
    if (saveBtn.disabled) return; // re-entrancy guard — a stale double-click would race the ping + persist
    saveBtn.disabled = true;
    try {
    // Lazy-build panes the user never visited. Without this, opening the
    // modal on AI tab and clicking Save with no Prompt-tab visit would
    // silently bail out because renderedPane.has('prompt') was false —
    // the AI form has no prompt fields, so nothing would persist.
    // Building the unvisited pane now populates it from getConfig()
    // (no surprise — the data layer already holds the current values), so
    // FormData reads yield the saved values, not empty strings.
    if (!renderedPane.has('ai')) {
      const form = document.createElement('form');
      form.className = 'settings-form';
      form.dataset.tab = 'ai';
      renderAiForm(form);
      renderedPane.set('ai', form);
    }
    if (!renderedPane.has('prompt')) {
      const form = document.createElement('form');
      form.className = 'settings-form';
      form.dataset.tab = 'prompt';
      await renderPromptForm(form);
      renderedPane.set('prompt', form);
    }

    const aiForm = renderedPane.get('ai');
    const promptForm = renderedPane.get('prompt');

    // ----- Prompt fields (always persisted regardless of AI state) -----
    const promptData = new FormData(promptForm);
    const newDefaultPrompt = String(promptData.get('defaultPrompt') || '');
    const newCustomPrompt = String(promptData.get('customPrompt') || '');

    // Decide whether to validate + ping. Skip when no AI field was touched
    // — saving a prompt change shouldn't require an API key (the previous
    // behavior forced users to set up AI before they could change prompts,
    // which was the root cause of "save does nothing on Prompt tab").
    // _aiDirty is set by primeAiForm on any AI input change and reset on
    // every form rebuild. The lazy-built AI form starts with _aiDirty=false.
    const aiDirty = aiForm._aiDirty === true;
    const pingPanel = aiForm.querySelector('#settings-ping-result');

    if (!aiDirty) {
      // ----- Prompt-only save: persist prompt, skip validation + ping -----
      setConfig({ defaultPrompt: newDefaultPrompt, customPrompt: newCustomPrompt });
      try {
        window.dispatchEvent(new CustomEvent('prompt-config-changed'));
      } catch {}
      showToast(t('settings.savedPrompt'), 'success');
      // Reset cached pane so next open shows the persisted values.
      renderedPane.delete('prompt');
      primedPane.delete('prompt');
      close();
      return;
    }

    // ----- AI fields (only when dirty) -----
    const aiData = new FormData(aiForm);
    const newProvider = String(aiData.get('provider') || 'gemini');
    const modelChoice = String(aiData.get('model') || '');
    let newModel = modelChoice;
    let newCustomModel = '';
    if (modelChoice === CUSTOM_MODEL_SENTINEL) {
      newModel = String(aiData.get('customModelInput') || '').trim();
      newCustomModel = newModel;
    }
    const newBaseURL = String(aiData.get('baseURL') || '').trim();
    const preset = PROVIDERS[newProvider];
    const toggle = aiForm.querySelector('#settings-enable-baseurl');
    const baseurlEnabled = !preset || preset.supportsBaseURL !== false || (toggle && toggle.checked);
    const effectiveBaseURL = baseurlEnabled ? newBaseURL : '';
    const newKey = String(aiData.get('apiKey') || '').trim();
    const cleanedNewKey = sanitizeKeyInline(newKey);

    // ----- Validation -----
    const effectiveKey = cleanedNewKey || getKey(newProvider);
    if (!effectiveKey) {
      const oldProvider = getConfig().provider;
      const otherSavedKeys = Object.entries(readKeys())
        .filter(([pid, k]) => k && pid !== newProvider)
        .map(([pid]) => PROVIDERS[pid]?.label || pid);
      const hint = (oldProvider !== newProvider && otherSavedKeys.length)
        ? t('settings.ai.missingKeyHint', { labels: otherSavedKeys.join(', '), label: escapeHtml(preset.label), url: escapeHtml(preset.keyURL) })
        : '';
      // Surface in the SHELL feedback panel so the error is visible
      // regardless of which tab is active.
      if (feedbackHolder.el) {
        feedbackHolder.el.hidden = false;
        feedbackHolder.el.innerHTML = `
          <div class="settings-ping-result__error">
            ${t('settings.ai.missingKeyError', { label: escapeHtml(preset.label), hint })}
          </div>`;
      }
      // Also surface in the AI tab's own panel.
      pingPanel.hidden = false;
      pingPanel.innerHTML = `
        <div class="settings-ping-result__error">
          ${t('settings.ai.missingKeyErrorNoTab', { label: escapeHtml(preset.label), hint })}
        </div>`;
      return;
    }

    // Soft-check the key prefix against the chosen provider. Non-blocking —
    // proceed to ping so the user gets the real server verdict.
    if (cleanedNewKey) {
      const expectedPrefix = preset?.keyPrefix;
      if (expectedPrefix && !cleanedNewKey.startsWith(expectedPrefix)) {
        const warnHtml = `
          <div class="settings-ping-result__warn">
            ${t('settings.ai.keyPrefixWarn', { key: escapeHtml(cleanedNewKey.slice(0, 8)) + '…', prefix: escapeHtml(expectedPrefix), label: escapeHtml(preset.label) })}
          </div>`;
        pingPanel.hidden = false;
        pingPanel.innerHTML = warnHtml;
        if (feedbackHolder.el) {
          feedbackHolder.el.hidden = false;
          feedbackHolder.el.innerHTML = warnHtml;
        }
      }
    }

    // ----- Persist both tabs' data -----
    setConfig({
      provider: newProvider,
      model: newModel,
      baseURL: effectiveBaseURL,
      customModel: newCustomModel,
      defaultPrompt: newDefaultPrompt,
      customPrompt: newCustomPrompt,
    });
    if (cleanedNewKey) setKey(newProvider, cleanedNewKey);

    // Notify other components (notably the Detail panel) that prompt config
    // changed. They re-read getConfig() to refresh the visible prompt label
    // and the next-summarize prompt choice. Decoupled via window event so
    // this modal doesn't import Detail.
    try {
      window.dispatchEvent(new CustomEvent('prompt-config-changed'));
    } catch {}

    // ----- Ping (always — covers both tabs' save in one round-trip) -----
    const controller = new AbortController();
    pingController = controller;
    const timer = setTimeout(() => controller.abort(new Error('timeout')), PING_TIMEOUT_MS);
    pingPanel.hidden = false;
    pingPanel.innerHTML = `<div class="settings-ping-result__loading"><img class="spinner" src="/loading/cat-loader.gif" alt="">${t('settings.ai.pinging')}</div>`;
    // Same loading state in the shell panel so Prompt-tab users see
    // something is happening (otherwise they see a disabled button + nothing).
    if (feedbackHolder.el) {
      feedbackHolder.el.hidden = false;
      feedbackHolder.el.innerHTML = `<div class="settings-ping-result__loading"><img class="spinner" src="/loading/cat-loader.gif" alt="">${t('settings.ai.pinging')}</div>`;
    }

    const result = await pingConfig({
      providerId: newProvider,
      apiKey: effectiveKey,
      baseURL: effectiveBaseURL,
      model: newCustomModel || newModel,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (result.ok) {
      pingPanel.hidden = true;
      if (feedbackHolder.el) feedbackHolder.el.hidden = true;
      showToast(t('settings.savedOk', { ms: result.latencyMs }), 'success');
      const cached = modelCache.get(newProvider);
      if (cached && cached.baseURL !== (newBaseURL || '')) {
        modelCache.delete(newProvider);
      }
      // Invalidate cached panes so next open reflects the persisted values
      // (e.g. user changed providerId → customModel value should be from
      // the new provider, not the stale one).
      renderedPane.delete('ai');
      primedPane.delete('ai');
      close();
      return;
    }

    // Failure: keep modal open, show error + retry.
    const errMsg = result.error || t('settings.ai.unknownError');
    const errStatus = result.status ? ` [HTTP ${result.status}]` : '';
    pingPanel.innerHTML = `
      <div class="settings-ping-result__error">
        ${t('settings.ai.pingFailed', { status: errStatus, err: escapeHtml(errMsg) })}
      </div>
      <button type="button" class="btn" id="settings-ping-retry">${t('settings.ai.retryBtn')}</button>
    `;
    // Mirror to shell panel so Prompt-tab users see the error + retry button.
    if (feedbackHolder.el) {
      feedbackHolder.el.innerHTML = `
        <div class="settings-ping-result__error">
          ${t('settings.ai.pingFailed', { status: errStatus, err: escapeHtml(errMsg) })}
        </div>
        <button type="button" class="btn" id="settings-feedback-retry">${t('settings.ai.retryBtn')}</button>
      `;
      const fbRetry = feedbackHolder.el.querySelector('#settings-feedback-retry');
      if (fbRetry) fbRetry.addEventListener('click', () => { handleSave(); });
    }
    const retryBtn = aiForm.querySelector('#settings-ping-retry');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        // Re-trigger save directly. Don't go through the form's submit
        // event since this button lives in the ping panel, not the form.
        handleSave();
      });
    }
    } finally {
      // Always re-enable. If the user closed the modal mid-ping (via the
      // backdrop click), the button may no longer be in the DOM — guard.
      const btn = document.getElementById('settings-save');
      if (btn) btn.disabled = false;
    }
  }

  return { open, close };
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
// pre-ping preview matches what will actually be persisted.
function sanitizeKeyInline(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^﻿/, '')
    .replace(/[\s\r\n\t]+/g, '')
    .replace(/^['"`]+|['"`]+$/g, '');
}
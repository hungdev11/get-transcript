import { setKey, getKey, setConfig, getConfig, PROVIDERS, readKeys } from '../summarize-client.mjs';
import { api } from '../api.js';

/**
 * Settings modal: provider + API key (localStorage only), model, baseURL,
 * and default prompt. Switching provider re-renders the form so the key URL,
 * model list, and placeholders update. Key is never sent to the server.
 */

const CUSTOM_MODEL_SENTINEL = '__custom__';

export function mountSettingsModal() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return { open: async () => {} };

  // All form rendering lives in here so we can re-render on provider/model
  // change without losing the `onSaved`/`onCancel` callbacks.
  async function renderForm(form, onSaved, onCancel) {
    const prompts = await api.listPrompts();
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

    const modelChoice = (cfg.model && !preset.models.includes(cfg.model))
      ? CUSTOM_MODEL_SENTINEL
      : (cfg.model || preset.defaultModel);
    const isCustomModel = modelChoice === CUSTOM_MODEL_SENTINEL;
    const customModelValue = isCustomModel
      ? (cfg.model || '')
      : (cfg.customModel || cfg.model || '');

    const modelOptionsHtml = preset.models.map((m) => {
      const sel = !isCustomModel && m === cfg.model ? 'selected' : '';
      return `<option value="${escapeHtml(m)}" ${sel}>${escapeHtml(m)}</option>`;
    }).join('');
    const customSelected = isCustomModel ? 'selected' : '';

    const promptOptionsHtml = prompts.map(p => {
      return `<option value="${escapeHtml(p.name)}" ${cfg.defaultPrompt === p.name ? 'selected' : ''}>${escapeHtml(p.name)}</option>`;
    }).join('');

    const customPrompt = cfg.customPrompt || '';
    const isCustom = customPrompt.trim().length > 0;

    form.innerHTML = `
      <label>
        <span>
          Provider
          <span class="settings-badge ${hasKey ? 'settings-badge--active' : 'settings-badge--muted'}" id="provider-key-badge">
            ${hasKey ? 'Đã có key' : 'Chưa có key'}
          </span>
        </span>
        <select name="provider" id="settings-provider">
          ${providerOptionsHtml}
        </select>
        <small>Mỗi provider có API key, model, baseURL riêng. Chuyển provider sẽ hiện các field tương ứng.</small>
      </label>

      <label>
        <span>API key (${escapeHtml(preset.label)})</span>
        <input type="password" name="apiKey" autocomplete="off" placeholder="${hasKey ? '•••••• (đã lưu)' : escapeHtml(preset.keyPlaceholder)}" />
        <small>${escapeHtml(preset.keyHint)}. Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
        ${hasKey ? '' : `
        <div class="settings-get-key">
          Chưa có key? <a href="${escapeHtml(preset.keyURL)}" target="_blank" rel="noopener noreferrer">Lấy API key miễn phí tại ${escapeHtml(preset.label)} →</a>
        </div>
        `}
      </label>

      <label>
        <span>Model</span>
        <select name="model" id="settings-model">
          ${modelOptionsHtml}
          <option value="${CUSTOM_MODEL_SENTINEL}" ${customSelected}>Khác (nhập tay)...</option>
        </select>
      </label>

      <label id="settings-custom-model-wrap" style="${isCustomModel ? '' : 'display: none;'}">
        <span>Tên model tuỳ chỉnh</span>
        <input type="text" name="customModelInput" id="settings-custom-model-input" value="${escapeHtml(customModelValue)}" placeholder="vd: gpt-4-turbo, claude-3-5-sonnet-latest, gemini-1.5-pro" />
        <small>Điền đúng model id mà provider của bạn hỗ trợ.</small>
      </label>

      <label>
        <span>Base URL</span>
        <input type="text" name="baseURL" value="${escapeHtml(cfg.baseURL || '')}" placeholder="${escapeHtml(preset.defaultBaseURL)}" />
        <small>Dùng cho OpenAI-compatible (OpenRouter, Azure, Ollama...). Để trống = mặc định của provider.</small>
      </label>

      <label>
        <span>Prompt mặc định (file .md)</span>
        <select name="defaultPrompt">
          ${promptOptionsHtml}
        </select>
      </label>

      <label>
        <span>
          Custom prompt
          <span class="settings-badge ${isCustom ? 'settings-badge--active' : 'settings-badge--muted'}" id="custom-prompt-badge">
            ${isCustom ? 'Đang dùng' : 'Bỏ qua'}
          </span>
        </span>
        <textarea name="customPrompt" id="custom-prompt-textarea" rows="6" placeholder="Để trống = dùng prompt mặc định. Khi có nội dung, prompt này thắng và được gửi thẳng cho LLM.">${escapeHtml(customPrompt)}</textarea>
        <small>Khi để trống, hệ thống dùng prompt đã chọn ở trên. Khi có nội dung, custom prompt sẽ thay thế hoàn toàn.</small>
      </label>

      <div class="settings-buttons">
        <button type="button" class="btn" id="settings-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary">Lưu</button>
      </div>
    `;

    // Re-render on provider change so key URL, model list, placeholder update.
    const providerSelect = form.querySelector('#settings-provider');
    const modelSelect = form.querySelector('#settings-model');
    const customWrap = form.querySelector('#settings-custom-model-wrap');

    providerSelect.addEventListener('change', () => {
      // Build a temporary cfg with the new provider so the next render's
      // model dropdown shows the new provider's models + a sentinel default.
      const newProviderId = providerSelect.value;
      const newPreset = PROVIDERS[newProviderId];
      if (!newPreset) return;
      setConfig({ provider: newProviderId });
      renderForm(form, onSaved, onCancel);
    });

    // Toggle the custom-model text input without a full re-render — typing
    // shouldn't lose focus.
    modelSelect.addEventListener('change', () => {
      if (modelSelect.value === CUSTOM_MODEL_SENTINEL) {
        customWrap.style.display = '';
      } else {
        customWrap.style.display = 'none';
      }
    });

    // Live-toggle badge as the user types so they know whether the textarea
    // is currently in effect.
    const ta = form.querySelector('#custom-prompt-textarea');
    const badge = form.querySelector('#custom-prompt-badge');
    ta.addEventListener('input', () => {
      const on = ta.value.trim().length > 0;
      badge.textContent = on ? 'Đang dùng' : 'Bỏ qua';
      badge.className = `settings-badge ${on ? 'settings-badge--active' : 'settings-badge--muted'}`;
    });

    form.querySelector('#settings-cancel').addEventListener('click', () => {
      if (onCancel) onCancel();
    });

    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const newProvider = String(data.get('provider') || 'gemini');
      const modelChoice = String(data.get('model') || '');
      let newModel = modelChoice;
      let newCustomModel = '';
      if (modelChoice === CUSTOM_MODEL_SENTINEL) {
        newModel = String(data.get('customModelInput') || '').trim();
        newCustomModel = newModel;
      } else {
        newCustomModel = '';
      }
      const newBaseURL = String(data.get('baseURL') || '').trim();
      const newKey = String(data.get('apiKey') || '').trim();

      setConfig({
        provider: newProvider,
        model: newModel,
        baseURL: newBaseURL,
        customModel: newCustomModel,
        defaultPrompt: String(data.get('defaultPrompt') || ''),
        customPrompt: String(data.get('customPrompt') || ''),
      });
      if (newKey) setKey(newKey);
      if (onSaved) onSaved();
    };
  }

  return {
    async open() {
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';

      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => modal.classList.add('hidden'));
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

      await renderForm(
        form,
        () => { modal.classList.add('hidden'); },
        () => { modal.classList.add('hidden'); },
      );

      modal.classList.remove('hidden');
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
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

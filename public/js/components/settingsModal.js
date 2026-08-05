import { setKey, getKey, setConfig, getConfig } from '../summarize-client.mjs';
import { api } from '../api.js';

/**
 * Settings modal: edit Gemini API key (localStorage only), model, default
 * prompt file, and custom prompt. Key is never sent to the server.
 *
 * Behavior:
 * - Model is a dropdown of 4 stable Gemini models + a "<Tự nhập>" option that
 *   reveals a text input. If the saved model isn't in the list, it gets
 *   pre-selected as "custom".
 * - Custom prompt textarea overrides the default prompt file when non-empty.
 *   Two badges show "Đang dùng" / "Bỏ qua" for builtin vs custom, updating
 *   live as the user types.
 */

// Stable Gemini models (Google AI Studio). Newest stable first; flash is
// fastest/cheapest for long transcripts and is the default.
const MODEL_OPTIONS = [
  { value: 'gemini-2.5-flash', label: 'gemini-2.5-flash (mặc định — nhanh, miễn phí)' },
  { value: 'gemini-2.5-pro', label: 'gemini-2.5-pro (chính xác hơn, chậm hơn)' },
  { value: 'gemini-2.0-flash', label: 'gemini-2.0-flash (ổn định, miễn phí)' },
  { value: 'gemini-1.5-flash', label: 'gemini-1.5-flash (cũ, fallback)' },
];
const CUSTOM_MODEL_VALUE = '__custom__';

export function mountSettingsModal() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return { open: async () => {} };

  async function renderForm(form, onSaved) {
    const prompts = await api.listPrompts();
    const cfg = getConfig();
    const currentKey = getKey();
    const knownValues = MODEL_OPTIONS.map(m => m.value);
    const isCustomModel = !knownValues.includes(cfg.model);
    const initialModelValue = isCustomModel ? CUSTOM_MODEL_VALUE : cfg.model;

    const modelOptionsHtml = MODEL_OPTIONS.map(m =>
      `<option value="${m.value}" ${m.value === initialModelValue ? 'selected' : ''}>${m.label}</option>`
    ).join('');
    const customOptionHtml = `<option value="${CUSTOM_MODEL_VALUE}" ${isCustomModel ? 'selected' : ''}>(Tự nhập model khác...)</option>`;

    const promptOptionsHtml = prompts.map(p => {
      const desc = String(p.description || '').slice(0, 60);
      return `<option value="${escapeHtml(p.name)}" ${cfg.defaultPrompt === p.name ? 'selected' : ''}>${escapeHtml(p.name)}${desc ? ' — ' + escapeHtml(desc) : ''}</option>`;
    }).join('');

    form.innerHTML = `
      <label>
        <span>Gemini API key</span>
        <input type="password" name="geminiKey" autocomplete="off" placeholder="${currentKey ? '•••••• (đã lưu)' : 'AIza…'}" />
        <small>Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
      </label>

      <label>
        <span>Model</span>
        <select name="model" id="settings-model-select">
          ${modelOptionsHtml}
          ${customOptionHtml}
        </select>
      </label>
      <label class="settings-model-custom-wrap" style="display: ${isCustomModel ? 'block' : 'none'};">
        <span>Tên model tự nhập</span>
        <input type="text" name="modelCustom" id="settings-model-custom" value="${escapeHtml(cfg.model)}" placeholder="gemini-..." />
      </label>

      <label>
        <span>Prompt mặc định (file .md)</span>
        <select name="defaultPrompt">
          ${promptOptionsHtml}
        </select>
        <small>Dùng khi ô "Prompt tự tạo" phía dưới để trống.</small>
      </label>

      <label class="settings-prompt-custom">
        <span>
          Prompt tự tạo (ưu tiên khi có nội dung)
          <span id="custom-badge" class="settings-badge"></span>
        </span>
        <textarea name="customPrompt" id="settings-custom-prompt" rows="12" placeholder="# Vai trò&#10;&#10;Bạn là chuyên gia tóm tắt...&#10;&#10;## Quy tắc&#10;1. ...">${escapeHtml(cfg.customPrompt || '')}</textarea>
        <small>Để trống để dùng prompt mặc định phía trên. Transcript sẽ tự được gắn vào cuối khi gọi Gemini.</small>
      </label>

      <div class="settings-buttons">
        <button type="button" class="btn" id="settings-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary">Lưu</button>
      </div>
    `;

    // Live toggle: show custom-model input when "__custom__" chosen
    const modelSelect = form.querySelector('#settings-model-select');
    const customWrap = form.querySelector('.settings-model-custom-wrap');
    modelSelect.addEventListener('change', () => {
      customWrap.style.display = modelSelect.value === CUSTOM_MODEL_VALUE ? '' : 'none';
    });

    // Live toggle: custom vs default badges
    const customArea = form.querySelector('#settings-custom-prompt');
    const customBadge = form.querySelector('#custom-badge');
    function refreshCustomBadge() {
      const hasCustom = customArea.value.trim().length > 0;
      customBadge.textContent = hasCustom ? 'Đang dùng' : 'Bỏ qua';
      customBadge.classList.toggle('settings-badge--active', hasCustom);
      customBadge.classList.toggle('settings-badge--muted', !hasCustom);
    }
    customArea.addEventListener('input', refreshCustomBadge);
    refreshCustomBadge();

    // Cancel button
    form.querySelector('#settings-cancel').addEventListener('click', () => {
      if (onSaved) onSaved(); // reuse the close callback
    });

    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const newKey = data.get('geminiKey');
      if (typeof newKey === 'string' && newKey.trim()) setKey(newKey.trim());

      // Resolve model: either from dropdown or from custom text input
      const modelSelectVal = String(data.get('model') || '');
      let model;
      if (modelSelectVal === CUSTOM_MODEL_VALUE) {
        model = String(data.get('modelCustom') || '').trim();
      } else {
        model = modelSelectVal;
      }

      setConfig({
        model,
        defaultPrompt: String(data.get('defaultPrompt') || ''),
        customPrompt: String(data.get('customPrompt') || ''),
      });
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
      h2.textContent = '⚙ Cấu hình tóm tắt (Gemini)';
      content.appendChild(h2);

      const help = document.createElement('p');
      help.className = 'settings-help';
      help.innerHTML = `Lấu API key miễn phí tại: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">aistudio.google.com/apikey</a>`;
      content.appendChild(help);

      const form = document.createElement('form');
      form.className = 'settings-form';
      content.appendChild(form);
      modal.appendChild(content);

      await renderForm(form, () => {
        modal.classList.add('hidden');
      });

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

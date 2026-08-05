import { setKey, getKey, setConfig, getConfig } from '../summarize-client.mjs';
import { api } from '../api.js';

/**
 * Settings modal: edit Gemini API key (localStorage only), model, and default
 * prompt file. Key is never sent to the server.
 */

export function mountSettingsModal() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return { open: async () => {} };

  async function renderForm(form, onSaved, onCancel) {
    const prompts = await api.listPrompts();
    const cfg = getConfig();
    const currentKey = getKey();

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
        <input type="text" name="model" value="${escapeHtml(cfg.model)}" />
      </label>

      <label>
        <span>Prompt mặc định (file .md)</span>
        <select name="defaultPrompt">
          ${promptOptionsHtml}
        </select>
      </label>

      <div class="settings-buttons">
        <button type="button" class="btn" id="settings-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary">Lưu</button>
      </div>
    `;

    form.querySelector('#settings-cancel').addEventListener('click', () => {
      if (onCancel) onCancel();
    });

    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const newKey = data.get('geminiKey');
      if (typeof newKey === 'string' && newKey.trim()) setKey(newKey.trim());

      setConfig({
        model: String(data.get('model') || '').trim(),
        defaultPrompt: String(data.get('defaultPrompt') || ''),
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

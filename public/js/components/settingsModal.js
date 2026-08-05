import { setKey, getKey, setConfig, getConfig } from '../summarize-client.mjs';
import { api } from '../api.js';

/**
 * Settings modal: edit Gemini API key (localStorage only), model, and default
 * prompt (built-in .md file). Key is never sent to the server.
 */
export function mountSettingsModal() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return { open: async () => {} };

  async function renderForm(form, onSaved) {
    const prompts = await api.listPrompts();
    const cfg = getConfig();
    const currentKey = getKey();

    form.innerHTML = `
      <label>
        <span>Gemini API key</span>
        <input type="password" name="geminiKey" autocomplete="off" placeholder="${currentKey ? '•••••• (đã lưu)' : 'AIza…'}" />
        <small>Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
      </label>
      <label>
        <span>Model</span>
        <input type="text" name="model" value="${cfg.model}" />
      </label>
      <label>
        <span>Prompt mặc định</span>
        <select name="defaultPrompt">
          ${prompts.map(p => `<option value="${p.name}" ${cfg.defaultPrompt === p.name ? 'selected' : ''}>${p.name} — ${String(p.description || '').slice(0, 60)}</option>`).join('')}
        </select>
      </label>
      <div class="settings-buttons">
        <button type="submit" class="btn btn--primary">Lưu</button>
      </div>
    `;
    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const newKey = data.get('geminiKey');
      if (typeof newKey === 'string' && newKey.trim()) setKey(newKey.trim());
      setConfig({
        model: String(data.get('model') || ''),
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
      help.innerHTML = `Lấy API key miễn phí tại: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">aistudio.google.com/apikey</a>`;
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

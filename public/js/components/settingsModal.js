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
      return `<option value="${escapeHtml(p.name)}" ${cfg.defaultPrompt === p.name ? 'selected' : ''}>${escapeHtml(p.name)}</option>`;
    }).join('');

    const customPrompt = cfg.customPrompt || '';
    const isCustom = customPrompt.trim().length > 0;

    form.innerHTML = `
      <label>
        <span>Gemini API key</span>
        <input type="password" name="geminiKey" autocomplete="off" placeholder="${currentKey ? '•••••• (đã lưu)' : 'AIza…'}" />
        <small>Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
        ${currentKey ? '' : `
        <div class="settings-get-key">
          Chưa có key? <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Lấy API key miễn phí tại Google AI Studio →</a>
        </div>
        `}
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

      <label>
        <span>
          Custom prompt
          <span class="settings-badge ${isCustom ? 'settings-badge--active' : 'settings-badge--muted'}" id="custom-prompt-badge">
            ${isCustom ? 'Đang dùng' : 'Bỏ qua'}
          </span>
        </span>
        <textarea name="customPrompt" id="custom-prompt-textarea" rows="6" placeholder="Để trống = dùng prompt mặc định. Khi có nội dung, prompt này thắng và được gửi thẳng cho Gemini.">${escapeHtml(customPrompt)}</textarea>
        <small>Khi để trống, hệ thống dùng prompt đã chọn ở trên. Khi có nội dung, custom prompt sẽ thay thế hoàn toàn.</small>
      </label>

      <div class="settings-buttons">
        <button type="button" class="btn" id="settings-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary">Lưu</button>
      </div>
    `;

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
      const newKey = data.get('geminiKey');
      if (typeof newKey === 'string' && newKey.trim()) setKey(newKey.trim());

      setConfig({
        model: String(data.get('model') || '').trim(),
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

      const faqLink = document.createElement('p');
      faqLink.className = 'settings-faq-link';
      faqLink.innerHTML = `❓ Có thắc mắc? <a href="/faq.html" target="_blank" rel="noopener noreferrer">Xem câu hỏi thường gặp</a> (mở tab mới)`;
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

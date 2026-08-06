import { setConfig, getConfig } from '../summarize-client.mjs';
import { api } from '../api.js';
import { showToast } from './toast.js';

/**
 * Prompt configuration modal — separate from the AI settings modal.
 *
 * Owns:
 *   - defaultPrompt: which server-side prompt template to use (the .md files
 *     served by /api/prompts). One prompt per project; applies to all jobs.
 *   - customPrompt: an optional override. When non-empty, it replaces the
 *     entire server-side prompt for the LLM call.
 *
 * Why a separate modal:
 *   - Settings modal stays focused on AI provider/key/model/baseURL. That
 *     stack rarely changes once set up.
 *   - Prompt choice is something users iterate on when results disappoint.
 *     Giving it its own button keeps that workflow visible without crowding
 *     the AI modal.
 *
 * Save flow: validate → setConfig → showToast(success) → close. No ping
 * (prompt choice can't be tested against the provider without burning a
 * real call).
 */

export function mountPromptSettingsModal() {
  // Lazy-create the modal element the first time `open()` is called. This
  // avoids editing `index.html` for what's effectively a sibling of the
  // existing `#settings-modal`.
  let modal = null;

  async function renderForm(form) {
    const cfg = getConfig();
    const prompts = await api.listPrompts();

    const promptOptionsHtml = prompts.map(p => {
      const sel = cfg.defaultPrompt === p.name ? 'selected' : '';
      return `<option value="${escapeHtml(p.name)}" ${sel}>${escapeHtml(p.name)}</option>`;
    }).join('');

    const customPrompt = cfg.customPrompt || '';
    const isCustom = customPrompt.trim().length > 0;
    // Store prompts by name so we can look up the current default's content
    // when the user changes the dropdown. Defaulting the textarea to the
    // default-prompt's content lets the user see what they're about to override
    // and tweak it in place.
    const promptsByName = {};
    for (const p of prompts) promptsByName[p.name] = p;
    // If the user hasn't written a custom prompt yet, pre-fill the textarea
    // with the current default prompt's content so they can see what they'd
    // be overriding. This is the most discoverable default — empty textarea
    // makes the user think "what would I write here?".
    const initialCustomText = isCustom
      ? customPrompt
      : (promptsByName[cfg.defaultPrompt]?.content || customPrompt);

    form.innerHTML = `
      <div class="settings-section settings-section--basic">
        <div class="settings-section-header">
          <span>Prompt template (.md)</span>
          <span class="settings-badge ${isCustom ? 'settings-badge--muted' : 'settings-badge--active'}" id="default-prompt-badge">
            ${isCustom ? 'Đang bị override' : 'Đang dùng'}
          </span>
        </div>

        <label>
          <span>Prompt mặc định</span>
          <select name="defaultPrompt">
            ${promptOptionsHtml}
          </select>
          <small>Áp dụng cho tất cả video. Khi custom prompt trống, prompt này được gửi cho LLM (kèm quy tắc timestamp).</small>
        </label>
      </div>

      <details class="settings-section settings-section--advanced" open>
        <summary class="settings-section-header">
          <span>Custom prompt (nâng cao)</span>
          <span class="settings-badge ${isCustom ? 'settings-badge--active' : 'settings-badge--muted'}" id="custom-prompt-badge">
            ${isCustom ? 'Đang dùng' : 'Bỏ qua'}
          </span>
        </summary>

        <label>
          <span>Nội dung custom prompt</span>
          <textarea name="customPrompt" id="custom-prompt-textarea" rows="8" placeholder="Để trống = dùng prompt mặc định. Khi có nội dung, prompt này thắng và được gửi thẳng cho LLM.">${escapeHtml(initialCustomText)}</textarea>
          <small>Khi để trống, hệ thống dùng prompt đã chọn ở trên. Khi có nội dung, custom prompt sẽ thay thế hoàn toàn. Quy tắc timestamp vẫn được tự động ghép vào (trừ khi prompt của bạn đã có sẵn).</small>
        </label>
      </details>

      <div class="settings-buttons">
        <button type="button" class="btn" id="prompt-cancel">Hủy</button>
        <button type="submit" class="btn btn--primary" id="prompt-save">💾 Lưu</button>
      </div>
    `;

    // Live badge update — show whether the custom prompt is overriding the
    // default. Both badges are visible at once so the user can see the
    // override state.
    const ta = form.querySelector('#custom-prompt-textarea');
    const select = form.querySelector('select[name="defaultPrompt"]');
    const customBadge = form.querySelector('#custom-prompt-badge');
    const defaultBadge = form.querySelector('#default-prompt-badge');
    const refreshBadges = () => {
      const on = ta.value.trim().length > 0;
      customBadge.textContent = on ? 'Đang dùng' : 'Bỏ qua';
      customBadge.className = `settings-badge ${on ? 'settings-badge--active' : 'settings-badge--muted'}`;
      defaultBadge.textContent = on ? 'Đang bị override' : 'Đang dùng';
      defaultBadge.className = `settings-badge ${on ? 'settings-badge--muted' : 'settings-badge--active'}`;
    };
    ta.addEventListener('input', refreshBadges);

    // When the user picks a different default prompt, copy its content into
    // the textarea so they can see + tweak it. The system prompt itself is
    // never modified — only the textarea is filled, so the user can edit
    // a copy. Selecting a prompt is the user's way of saying "I want to base
    // my custom prompt on this one", so we always replace the textarea
    // contents (even if the user already typed something). If they want to
    // keep their previous edits, they just don't change the dropdown.
    select.addEventListener('change', () => {
      const picked = promptsByName[select.value];
      if (picked && typeof picked.content === 'string') {
        ta.value = picked.content;
        refreshBadges();
      }
    });

    form.querySelector('#prompt-cancel').addEventListener('click', () => {
      modal.classList.add('hidden');
    });

    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      setConfig({
        defaultPrompt: String(data.get('defaultPrompt') || ''),
        customPrompt: String(data.get('customPrompt') || ''),
      });
      // Notify other components (notably the Detail panel) that the
      // prompt config changed. They re-read getConfig() to refresh the
      // visible prompt label and the next-summarize prompt choice.
      // Using a window event (not a direct import) keeps this modal
      // decoupled from the detail component.
      try {
        window.dispatchEvent(new CustomEvent('prompt-config-changed'));
      } catch {}
      showToast('Đã lưu cấu hình prompt', 'success');
      modal.classList.add('hidden');
    };
  }

  return {
    async open() {
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'prompt-settings-modal';
        modal.className = 'modal hidden';
        document.body.appendChild(modal);
      }
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';

      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => modal.classList.add('hidden'));
      content.appendChild(close);

      const h2 = document.createElement('h2');
      h2.textContent = '📝 Cấu hình prompt';
      content.appendChild(h2);

      const help = document.createElement('p');
      help.className = 'settings-help';
      help.textContent = 'Prompt dùng chung cho tất cả video. Đổi khi bản tóm tắt chưa đúng ý.';
      content.appendChild(help);

      const form = document.createElement('form');
      form.className = 'settings-form';
      content.appendChild(form);
      modal.appendChild(content);

      await renderForm(form);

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

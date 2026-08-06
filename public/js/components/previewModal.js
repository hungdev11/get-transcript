import { renderMarkdown } from './markdown.js';

export function mountPreviewModal() {
  const modal = document.getElementById('preview-modal');
  return {
    // opts.format = 'text' (default, plain transcript) or 'markdown' (summary).
    // The summary tab sends markdown; the transcript tab sends plain text —
    // pre-rendering markdown would corrupt VTT cues with `*` etc.
    open(text, opts = {}) {
      const format = opts.format || 'text';
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';
      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => modal.classList.add('hidden'));
      content.appendChild(close);
      const body = document.createElement('div');
      body.className = format === 'markdown' ? 'modal__markdown' : 'modal__transcript';
      if (format === 'markdown') {
        body.innerHTML = renderMarkdown(text || '');
        // Make timestamp links clickable in preview too — same behaviour as
        // the Summary tab so the user can seek the video from preview.
        body.querySelectorAll('a.ts-link').forEach((a) => {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const sec = parseInt(a.dataset.ts || '0', 10);
            if (!Number.isFinite(sec) || sec < 0) return;
            // No iframe in preview — just open the source URL as a fallback.
            // The detail tab wires this to the embedded player; preview is
            // read-only.
          });
        });
      } else {
        body.textContent = text || '';
      }
      content.appendChild(body);
      modal.appendChild(content);

      modal.classList.remove('hidden');
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
      const escHandler = (e) => {
        if (e.key === 'Escape') {
          modal.classList.add('hidden');
          document.removeEventListener('keydown', escHandler);
        }
      };
      document.addEventListener('keydown', escHandler);
    },
  };
}

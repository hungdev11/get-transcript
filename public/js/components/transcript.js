import { api } from '../api.js';
import { showToast } from './toast.js';

export function mountTranscript() {
  return {
    showCopyButton(button, text) {
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          showToast('Đã copy!', 'success');
        } catch {
          showToast('Copy thất bại', 'error');
        }
      });
    },
    showToast,
  };
}

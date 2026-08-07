import { api } from '../api.js';
import { showToast } from './toast.js';
import { t } from '../i18n.mjs';

export function mountTranscript() {
  return {
    showCopyButton(button, text) {
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          showToast(t('transcript.copyOk'), 'success');
        } catch {
          showToast(t('transcript.copyFail'), 'error');
        }
      });
    },
    showToast,
  };
}

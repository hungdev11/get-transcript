import { api } from '../api.js';

export function mountTranscript() {
  // Toast helper
  const toast = document.getElementById('toast');
  let toastTimer;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 2000);
  }

  return {
    showCopyButton(button, text) {
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          showToast('Đã copy!');
        } catch {
          showToast('Copy thất bại');
        }
      });
    },
    showToast,
  };
}

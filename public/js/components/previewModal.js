export function mountPreviewModal() {
  const modal = document.getElementById('preview-modal');
  return {
    open(text) {
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';
      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => modal.classList.add('hidden'));
      content.appendChild(close);
      const body = document.createElement('div');
      body.className = 'modal__transcript';
      body.textContent = text;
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

import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';

export function mountDetail() {
  const root = document.getElementById('detail');
  const transcriptCtl = mountTranscript();
  const previewCtl = mountPreviewModal();

  store.subscribe(async (state) => {
    const job = state.selectedId ? state.jobs.get(state.selectedId) : null;
    if (!job) {
      root.innerHTML = '<div class="detail__empty"><p>← Chọn một video để xem transcript</p></div>';
      return;
    }

    // Lấy full job (có transcriptText) nếu done
    let fullJob = job;
    if (job.status === 'done' && !job.transcriptText) {
      try { fullJob = await api.getJob(job.id); } catch {}
    }

    root.innerHTML = '';

    const h2 = document.createElement('h2');
    h2.className = 'detail__title';
    h2.textContent = fullJob.title || fullJob.url;
    root.appendChild(h2);

    const meta = document.createElement('div');
    meta.className = 'detail__meta';
    meta.textContent = `Trạng thái: ${fullJob.status} · ${fullJob.progress || 0}%` +
      (fullJob.playlistName ? ` · Playlist: ${fullJob.playlistName}` : '');
    root.appendChild(meta);

    if (fullJob.status === 'done') {
      // Actions
      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn';
      copyBtn.textContent = 'Copy';
      transcriptCtl.showCopyButton(copyBtn, fullJob.transcriptText || '');
      actions.appendChild(copyBtn);

      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn';
      previewBtn.textContent = 'Preview';
      previewBtn.addEventListener('click', () => previewCtl.open(fullJob.transcriptText || ''));
      actions.appendChild(previewBtn);

      // Download dropdown
      const dropdown = document.createElement('div');
      dropdown.className = 'dropdown';
      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn';
      dlBtn.textContent = 'Download ▼';
      dropdown.appendChild(dlBtn);
      const menu = document.createElement('ul');
      menu.className = 'dropdown__menu hidden';
      for (const fmt of ['txt', 'srt']) {
        const li = document.createElement('li');
        li.className = 'dropdown__item';
        li.textContent = `.${fmt}`;
        li.addEventListener('click', () => {
          window.location.href = api.downloadUrl(fullJob.id, fmt);
          menu.classList.add('hidden');
        });
        menu.appendChild(li);
      }
      dropdown.appendChild(menu);
      dlBtn.addEventListener('click', () => menu.classList.toggle('hidden'));
      actions.appendChild(dropdown);

      root.appendChild(actions);

      // Transcript text
      const pre = document.createElement('pre');
      pre.className = 'transcript';
      pre.textContent = fullJob.transcriptText || '(trống)';
      root.appendChild(pre);
    } else if (fullJob.status === 'error') {
      const err = document.createElement('div');
      err.className = 'detail__meta';
      err.style.color = 'var(--error)';
      err.textContent = `Lỗi: ${fullJob.error || 'không rõ'}`;
      root.appendChild(err);
    } else {
      const p = document.createElement('p');
      p.textContent = 'Đang xử lý...';
      root.appendChild(p);
    }
  });
}

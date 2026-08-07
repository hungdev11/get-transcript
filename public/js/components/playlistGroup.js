import { createJobItem } from './jobItem.js';
import { withButtonLoading } from './loading.js';
import { t } from '../i18n.mjs';

export function createPlaylistGroup(root, children, helpers) {
  const group = document.createElement('li');
  group.className = 'playlist-group';

  // Header
  const header = document.createElement('div');
  header.className = 'playlist-group__header';

  const toggle = document.createElement('button');
  toggle.className = 'playlist-group__toggle';
  toggle.textContent = '▼';
  toggle.title = t('playlistGroup.toggleTitle');
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    group.classList.toggle('playlist-group--collapsed');
  });
  header.appendChild(toggle);

  const title = document.createElement('span');
  title.className = 'playlist-group__title';
  title.textContent = `📁 ${root.playlistName || root.title || root.url || 'Playlist'}`;
  header.appendChild(title);

  const counts = document.createElement('span');
  counts.className = 'playlist-group__counts';
  const doneCount = children.filter(c => c.status === 'done').length;
  counts.textContent = `${doneCount}/${children.length}`;
  header.appendChild(counts);

  // ZIP download button (only if any child is done)
  const hasDone = children.some(c => c.status === 'done');
  if (hasDone) {
    const zipBtn = document.createElement('a');
    zipBtn.className = 'playlist-group__zip';
    zipBtn.href = helpers.api.playlistZipUrl(root.id);
    zipBtn.textContent = '⤓ ZIP';
    zipBtn.title = t('playlistGroup.zipTitle');
    zipBtn.addEventListener('click', (e) => e.stopPropagation());
    header.appendChild(zipBtn);
  }

  // Delete entire playlist (parent + all children)
  const delBtn = document.createElement('button');
  delBtn.className = 'playlist-group__delete';
  delBtn.textContent = '🗑';
  delBtn.title = t('playlistGroup.deleteTitle');
  delBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm(t('playlistGroup.deleteConfirm', { name: root.playlistName || root.title || root.url, n: children.length }))) return;
    await withButtonLoading(delBtn, async () => {
      try {
        await helpers.api.deleteJob(root.id);
        // Drop IDB rows for root + every child so a reload doesn't merge
        // stale summary/qa/suggested fields back into the now-empty server
        // snapshot.
        helpers.store.removeJobCache(root.id);
        for (const child of children) {
          try { await helpers.api.deleteJob(child.id); } catch {}
          helpers.store.removeJobCache(child.id);
        }
      } catch (err) {
        alert(err.message);
      }
    }, { label: t('playlistGroup.deletingLabel', { n: children.length }) });
  });
  header.appendChild(delBtn);

  group.appendChild(header);

  // Children list
  const list = document.createElement('ul');
  list.className = 'playlist-group__list';
  for (const child of children) {
    const item = createJobItem(child, { ...helpers });
    list.appendChild(item);
  }
  group.appendChild(list);

  return group;
}

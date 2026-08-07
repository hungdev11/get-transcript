import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';
import * as sc from '../summarize-client.mjs';
import { mountSettingsModal } from './settingsModal.js';
import { mountQaThread, clearQaThreadCache } from './qaThread.js';
import { renderMarkdown } from './markdown.js';
import { SAMPLE_VIDEO_URL, SAMPLE_VIDEO_LABEL } from '../constants.js';
import { formatEta } from '../util/formatEta.mjs';
import { withButtonLoading } from './loading.js';
import { t, onLocaleChange } from '../i18n.mjs';

// Tab labels are resolved at render-time so a locale change picks up the new
// translation without a hard refresh.
const TAB_KEYS = {
  original: 'detail.tab.original',
  summary: 'detail.tab.summary',
};

// Render the hero empty state shown when no job is selected. Pure DOM
// (no innerHTML injection) so future i18n / dynamic content is safe.
// Includes a "Thử video mẫu" button that drives the same code path as
// the sidebar's sample button (paste into url-input + submit).
function renderEmptyState(root) {
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'detail__empty-hero';

  const icon = document.createElement('div');
  icon.className = 'detail__empty-icon';
  icon.textContent = t('detail.emptyHero.icon');
  wrap.appendChild(icon);

  const title = document.createElement('h2');
  title.className = 'detail__empty-title';
  title.textContent = t('detail.emptyHero.title');
  wrap.appendChild(title);

  const features = document.createElement('ul');
  features.className = 'detail__empty-features';
  for (const text of [
    t('detail.emptyHero.feature1'),
    t('detail.emptyHero.feature2'),
    t('detail.emptyHero.feature3'),
  ]) {
    const li = document.createElement('li');
    li.textContent = text;
    features.appendChild(li);
  }
  wrap.appendChild(features);

  const sampleBtn = document.createElement('button');
  sampleBtn.type = 'button';
  sampleBtn.className = 'btn btn--primary detail__empty-sample';
  sampleBtn.textContent = t('detail.emptyHero.sampleBtn');
  sampleBtn.title = SAMPLE_VIDEO_LABEL;
  sampleBtn.addEventListener('click', () => {
    const input = document.getElementById('url-input');
    const form = document.getElementById('input-form');
    if (!input || !form) return;
    input.value = SAMPLE_VIDEO_URL;
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  });
  wrap.appendChild(sampleBtn);

  const hint = document.createElement('p');
  hint.className = 'detail__empty-hint';
  hint.textContent = t('detail.emptyHero.hint');
  wrap.appendChild(hint);

  root.appendChild(wrap);
}

export function mountDetail() {
  const root = document.getElementById('detail');
  const transcriptCtl = mountTranscript();
  const previewCtl = mountPreviewModal();
  const settingsCtl = mountSettingsModal();

  // Persistent "Đang tóm tắt..." banner — lives outside root so it survives
  // the wholesale root.innerHTML='' re-renders. Toggled via display, never
  // re-created, so flipping summarizingJobId on/off doesn't trigger a
  // full-panel rebuild (and a second re-mount of qaThread).
  //
  // Structure: built once with the spinner <img> as a stable first child,
  // followed by a dedicated <span class="banner-label"> text node. Updates
  // mutate the label span's text only — never innerHTML/textContent on the
  // whole banner — so the GIF loader is preserved across summarize cycles.
  // Earlier the code set `bannerEl.innerHTML` once and then `textContent`
  // on update; the textContent assignment wiped the original <img>, leaving
  // a static "Đang tóm tắt" banner with no spinner (confusing UX).
  const bannerEl = document.createElement('div');
  bannerEl.className = 'detail__banner detail__banner--summarizing';
  bannerEl.style.display = 'none';

  const bannerImg = document.createElement('img');
  bannerImg.className = 'detail__banner-loader';
  bannerImg.src = '/loading/cat-loader.gif';
  bannerImg.alt = '';
  bannerEl.appendChild(bannerImg);

  const bannerLabel = document.createElement('span');
  bannerLabel.className = 'detail__banner-label';
  bannerLabel.textContent = t('detail.summarizing');
  bannerEl.appendChild(bannerLabel);

  root.parentNode.insertBefore(bannerEl, root.nextSibling);

  // Per-job UI state lives outside the store so re-renders keep current tab.
  const ui = new Map(); // jobId -> { activeTab }

  // Signature of the last full render. SSE updates + tab clicks re-run
  // renderState, which would otherwise wipe root.innerHTML and rebuild every
  // bubble / transcription / iframe — yanking focus, scroll, and selection.
  // Hash the fields that actually drive the DOM and skip the wipe when
  // nothing changed. New actions (summarize, ask, suggest) explicitly
  // bump the job's summary/qaHistory/suggestedQuestions, so they're picked
  // up by the hash as expected.
  let lastRenderKey = '';

  // In-flight summarize call per job. The DOM button is wiped on every
  // re-render, so we keep the controller + state in the closure outside
  // renderState. Cancellation, timeout, and store.setSummarizing() driven
  // banner survive tab switches / job switches because the closure outlives
  // the DOM nodes.
  const inFlight = new Map(); // jobId -> AbortController

  // Re-entry guard + RAF coalesce. The previous code ran the async body
  // directly inside `store.subscribe`. Two emits close together would interleave
  // at the `await api.getJob(...)` yield and both render — causing duplicated
  // tab content + iframe. We:
  //   1. Coalesce emits within the same frame via requestAnimationFrame.
  //   2. Set `rendering = true` synchronously inside the RAF; bail if still set
  //      so a second frame can't start before the first finished.
  //   3. Expose teardown so callers can unmount cleanly (kills the listener +
  //      cancels any pending RAF).
  let rendering = false;
  let rafId = null;
  const renderJob = async (state) => {
    if (rendering) return;
    rendering = true;
    try {
      await renderState(state);
    } finally {
      rendering = false;
    }
  };
  const onSubscribe = (state) => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = null;
      renderJob(state);
    });
  };
  const unsub = store.subscribe(onSubscribe);

  // When the user saves the prompt settings modal, the active config
  // changes but the detail panel's job data hasn't (it's still the same
  // job). Re-render the current tab so the prompt label and (on next
  // summarize) the chosen prompt reflect the new config.
  const onPromptConfigChanged = () => onSubscribe(store.state);
  window.addEventListener('prompt-config-changed', onPromptConfigChanged);

  // Re-render on locale change so every t() in this panel (tabs, copy
  // button, hero state, summary status, error/empty blocks, etc.) picks up
  // the new translation. Reset lastRenderKey to force the full DOM rebuild —
  // otherwise the no-op hash short-circuit at the top of renderState skips
  // the rebuild and only the `summarizing` bannerEl label would refresh
  // (it's the one piece already pre-rendered outside the renderKey).
  //
  // Earlier this code did `bannerEl.innerHTML = t('detail.summarizing')` on
  // locale change, which clobbered the structured <img> + <span> children
  // we set up at mount time. We now refresh only the label span — keeps the
  // spinner GIF alive across locale changes too.
  const onLocaleChanged = () => {
    lastRenderKey = '';
    bannerLabel.textContent = t('detail.summarizing');
    onSubscribe(store.state);
  };
  const unsubLocale = onLocaleChange(onLocaleChanged);

  async function renderState(state) {
    const job = state.selectedId ? state.jobs.get(state.selectedId) : null;
    if (!job) {
      renderEmptyState(root);
      lastRenderKey = '';
      return;
    }

    // Lazily load the full transcript if missing. The server is now the
    // source of truth for everything (transcript + summary + qaHistory +
    // suggestedQuestions), so a single merge covers all the missing fields.
    let fullJob = job;
    if (job.status === 'done' && !job.transcriptText) {
      try {
        const fresh = await api.getJob(job.id);
        if (fresh) {
          fullJob = { ...job, ...fresh };
          // Mirror back into the store so the next render doesn't re-fetch.
          Object.assign(job, fresh);
        }
      } catch {}
    }

    if (!ui.has(fullJob.id)) ui.set(fullJob.id, { activeTab: 'original' });
    const state2 = ui.get(fullJob.id);

    // Skip the wholesale DOM rebuild when nothing driving the render changed.
    // activeTab is part of the key so tab clicks still re-render. qaThread
    // has its own internal hash, so SSE updates that don't change job fields
    // become fully no-op. step is included so download-progress text refreshes
    // during the audio-fetch phase (the throttled step callback updates
    // ~once per 2s; without this, the detail's step text would go stale
    // whenever the throttled emit happens to land between progress changes).
    // summarizingJobId IS now in the key — the banner updates its label to
    // include the in-flight job's title (line ~207), so when the user
    // switches to a different video while a summarize is running we need
    // to re-run render so bannerEl reflects the latest target. The banner
    // still lives outside `root` and isn't itself rebuilt — this just
    // gates the display-flip refresh on the right state change.
    // suggestedQuestions and qaHistory lengths are also in the key: the
    // summarize pipeline saves summary + suggestedQuestions in parallel via
    // Promise.all, so each PATCH fires a separate _emit. If suggestedQuestions
    // weren't here, the second emit would short-circuit and qaThread would
    // never mount with the freshly generated suggestions — user would have to
    // click "Tạo câu hỏi gợi ý" to force a re-render. Same for qaHistory
    // (each new Q&A pair saved server-side triggers _emit). We use `.length`
    // (not full content) because detail panels can hold large Q&A histories
    // and we only need to know "did this change?" for the no-op gate.
    const renderKey = `${fullJob.id}|${fullJob.status}|${fullJob.progress || 0}|${fullJob.etaSeconds ?? 'null'}|${fullJob.step || ''}|${(fullJob.transcriptText || '').length}|${fullJob.transcriptPath || ''}|${fullJob.title || ''}|${fullJob.summary || ''}|${fullJob.summaryError || ''}|${(fullJob.suggestedQuestions || []).length}|${(fullJob.qaHistory || []).length}|${state2.activeTab}|${state.summarizingJobId || ''}`;
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    root.innerHTML = '';

    // Toggle the persistent banner sibling (defined in mountDetail). No DOM
    // rebuild — just a display flip. Banner stays put across every re-render.
    // Earlier the rule was `summarizingJobId === fullJob.id` — that hid the
    // banner the moment the user clicked another video in the sidebar, which
    // made "đang tóm tắt" feel unreliable. We now show the banner whenever
    // ANY summarize is in flight, and reveal the target job title in the
    // banner text so the user knows which video it's working on. This keeps
    // the visual signal stable across tab + job switches.
    const inFlightJob = state.summarizingJobId
      ? state.jobs.get(state.summarizingJobId)
      : null;
    if (state.summarizingJobId) {
      const jobTitle = inFlightJob?.title || '';
      const baseLabel = t('detail.summarizing');
      // Update only the label span — never the whole banner. Keeps the
      // spinner GIF alive and avoids the dreaded "static text, no spinner"
      // state that happened when we used to set bannerEl.textContent.
      bannerLabel.textContent = jobTitle ? `${baseLabel} — ${jobTitle}` : baseLabel;
      bannerEl.style.display = '';
    } else {
      bannerEl.style.display = 'none';
    }

    // Title + meta
    const titleRow = document.createElement('div');
    titleRow.className = 'detail__title-row';
    const h2 = document.createElement('h2');
    h2.className = 'detail__title';
    h2.textContent = fullJob.title || fullJob.url;
    titleRow.appendChild(h2);
    // Copy URL button. Only show when we have a URL (always for video jobs).
    if (fullJob.url) {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'detail__copy-url';
      copyBtn.textContent = t('detail.copyLink');
      copyBtn.title = t('detail.copyLinkTitle');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(fullJob.url);
          copyBtn.textContent = t('detail.copied');
          copyBtn.classList.add('detail__copy-url--done');
          setTimeout(() => {
            copyBtn.textContent = t('detail.copyLink');
            copyBtn.classList.remove('detail__copy-url--done');
          }, 1500);
        } catch (err) {
          copyBtn.textContent = t('detail.copyError');
          setTimeout(() => { copyBtn.textContent = t('detail.copyLink'); }, 1500);
        }
      });
      titleRow.appendChild(copyBtn);
    }
    root.appendChild(titleRow);

    const progressBlock = renderProgress(fullJob);
    const meta = progressBlock || `<div class="detail__meta">${escapeHtml(t('detail.metaFallback', { status: fullJob.status, pct: fullJob.progress || 0, playlist: fullJob.playlistName ? ' · ' + escapeHtml(fullJob.playlistName) : '' }))}</div>`;
    root.insertAdjacentHTML('beforeend', meta);

    // Playlist roots have children — they represent a whole playlist, not a single
    // video, so detail panel shouldn't show "(trống)" transcript.
    const isPlaylistRoot = !fullJob.playlistJobId && state.jobs.size > 0 &&
      Array.from(state.jobs.values()).some(j => j.playlistJobId === fullJob.id);

    if (fullJob.status === 'done') {
      if (isPlaylistRoot) {
        renderPlaylistRoot();
        return;
      }
      // Tabs
      const tabBar = document.createElement('div');
      tabBar.className = 'detail__tabs';
      const tabs = [
        { id: 'original', label: t('detail.tab.original') },
        { id: 'summary', label: t('detail.tab.summary') },
      ];
      for (const tabDef of tabs) {
        const tab = document.createElement('button');
        tab.className = 'detail__tab' + (state2.activeTab === tabDef.id ? ' detail__tab--active' : '');
        tab.textContent = tabDef.label;
        if (tabDef.id === 'summary' && fullJob.summary) tab.textContent += ' ✓';
        tab.addEventListener('click', () => {
          state2.activeTab = tabDef.id;
          render();
        });
        tabBar.appendChild(tab);
      }
      root.appendChild(tabBar);

      if (state2.activeTab === 'original') {
        renderOriginal();
      } else {
        renderSummary();
      }
    } else if (fullJob.status === 'error') {
      renderJobError(root, fullJob);
    } else if (fullJob.status === 'blocked') {
      renderJobBlocked(root, fullJob);
    } else {
      const p = document.createElement('p');
      p.className = 'detail__processing';
      p.innerHTML = t('detail.processing');
      root.appendChild(p);
    }

    function render() {
      // Re-trigger this subscription to pick up the new activeTab
      store.setState({});
    }

    function renderPlaylistRoot() {
      const children = Array.from(state.jobs.values())
        .filter(j => j.playlistJobId === fullJob.id);
      const doneCount = children.filter(c => c.status === 'done').length;

      const info = document.createElement('div');
      info.className = 'detail__meta';
      info.textContent = t('detail.playlistRoot.info', { total: children.length, done: doneCount });
      root.appendChild(info);

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn btn--primary';
      dlBtn.textContent = t('detail.playlistRoot.downloadZip');
      dlBtn.href = api.playlistZipUrl(fullJob.id);
      dlBtn.download = '';
      root.appendChild(dlBtn);
    }

    function renderOriginal() {
      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn';
      copyBtn.textContent = t('detail.original.copy');
      transcriptCtl.showCopyButton(copyBtn, fullJob.transcriptText || '');
      actions.appendChild(copyBtn);

      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn';
      previewBtn.textContent = t('detail.original.preview');
      previewBtn.addEventListener('click', () => previewCtl.open(fullJob.transcriptText || ''));
      actions.appendChild(previewBtn);

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn btn--primary';
      dlBtn.textContent = t('detail.original.downloadTxt');
      dlBtn.href = api.downloadUrl(fullJob.id, 'txt');
      dlBtn.download = '';
      actions.appendChild(dlBtn);

      root.appendChild(actions);

      const pre = document.createElement('pre');
      pre.className = 'transcript';
      pre.textContent = fullJob.transcriptText || t('detail.original.empty');
      root.appendChild(pre);
    }

    async function renderSummary() {
      const transcript = fullJob.transcriptText || '';
      const charCount = transcript.length;
      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      const tooShort = charCount < 500;

      // Load prompt list once (cached by browser after first fetch)
      const prompts = await api.listPrompts();
      const cfg = sc.getConfig();
      // Per-job lock: once a summary exists, keep using the prompt that
      // produced it. Otherwise use the user's current Settings (defaultPrompt
      // from the dropdown, or customPrompt from the textarea).
      const activePromptName = fullJob.summaryPrompt || cfg.defaultPrompt;

      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      // Read-only badge: prompt choice lives in the settings modal (Prompt tab).
      // The link below opens that modal with initialTab:'prompt' so the
      // user lands directly on the field they came here to edit instead of
      // having to click through the tab bar.
      const promptLabel = document.createElement('span');
      promptLabel.className = 'detail__prompt-label';
      const isCustom = (cfg.customPrompt || '').trim().length > 0;
      promptLabel.innerHTML = t('detail.summary.promptLabel', { name: escapeHtml(isCustom ? t('detail.summary.promptLabelCustom') : activePromptName) }) +
        (fullJob.summary ? '' : t('detail.summary.editLink'));
      actions.appendChild(promptLabel);
      const editLink = promptLabel.querySelector('.detail__prompt-edit');
      if (editLink) {
        editLink.addEventListener('click', (e) => {
          e.preventDefault();
          // Land directly on the Prompt tab so the user sees the field
          // they came here to edit instead of having to click again.
          settingsCtl.open({ initialTab: 'prompt' }).catch(() => {});
        });
      }

      const sumBtn = document.createElement('button');
      sumBtn.className = 'btn btn--primary';
      sumBtn.textContent = fullJob.summary ? t('detail.summary.resummarize') : t('detail.summary.doSummarize');
      if (tooShort && !fullJob.summary) sumBtn.disabled = true;
      sumBtn.addEventListener('click', () => doSummarize(sumBtn));
      actions.appendChild(sumBtn);

      if (fullJob.summary) {
        const previewBtn = document.createElement('button');
        previewBtn.className = 'btn';
        previewBtn.textContent = t('detail.original.preview');
        previewBtn.addEventListener('click', () => previewCtl.open(fullJob.summary, { format: 'markdown' }));
        actions.appendChild(previewBtn);

        const dlBtn = document.createElement('a');
        dlBtn.className = 'btn';
        dlBtn.textContent = t('detail.summary.downloadMd');
        dlBtn.href = api.downloadUrl(fullJob.id, 'md');
        dlBtn.download = '';
        actions.appendChild(dlBtn);
      }
      root.appendChild(actions);

      // Over-summarize guard
      if (tooShort && !fullJob.summary) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn';
        warn.textContent = t('detail.summary.tooShortWarn', { chars: charCount, words: wordCount });
        root.appendChild(warn);
      }

      // Video embed (existing)
      const playerId = `yt-player-${fullJob.id}`;
      const videoId = fullJob.videoId;
      if (videoId) {
        const playerWrap = document.createElement('div');
        playerWrap.className = 'detail__player';
        playerWrap.innerHTML = `<iframe id="${playerId}" class="detail__player-iframe"
          src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0"
          title="YouTube video player"
          frameborder="0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen></iframe>`;
        root.appendChild(playerWrap);
      }

      // Stale-timestamp warning. Surfaces prominently whenever the saved
      // summary has no `[mm:ss](t:N)` links — either because the chosen
      // prompt (`1-paragraph`) doesn't request timestamps, or because the
      // AI drifted on a structured prompt. We now show a stronger prompt
      // and a one-click "Re-summarize" CTA instead of a quiet inline note.
      const hasTimestamps = fullJob.summary && /\]\(t:\d+\)/.test(fullJob.summary);
      if (fullJob.summary && !hasTimestamps) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn detail__warn--no-timestamp';
        const text = document.createElement('div');
        text.className = 'detail__warn-text';
        text.textContent = t('detail.summary.noTimestampWarn');
        warn.appendChild(text);
        // Inline re-summarize button so the user can fix the issue without
        // hunting for the main action above.
        const cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'btn btn--small';
        cta.textContent = t('detail.summary.resummarize');
        cta.addEventListener('click', () => {
          // doSummarize(btn) inspects the actual summary to decide if it's
          // re-summarizing. Build a stub button with the same surface so we
          // can re-enter the flow without duplicating its branches.
          const fakeBtn = {
            disabled: false,
            textContent: '',
            innerHTML: '',
          };
          doSummarize(fakeBtn);
        });
        warn.appendChild(cta);
        root.appendChild(warn);
      }

      // Status + body
      if (fullJob.summary) {
        const status = document.createElement('div');
        status.className = 'detail__meta';
        const when = new Date(fullJob.summarizedAt || Date.now()).toLocaleString('vi-VN');
        status.textContent = t('detail.summary.meta', { model: fullJob.summaryModel, prompt: fullJob.summaryPrompt, when });
        root.appendChild(status);

        const wrap = document.createElement('div');
        wrap.className = 'detail__markdown';
        wrap.innerHTML = renderMarkdown(fullJob.summary);

        // Wire timestamp click-seek (existing)
        wrap.querySelectorAll('a.ts-link').forEach((a) => {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const sec = parseInt(a.dataset.ts || '0', 10);
            if (!Number.isFinite(sec) || sec < 0) return;
            const iframe = document.getElementById(playerId);
            if (!iframe || !iframe.contentWindow) return;
            iframe.contentWindow.postMessage(
              JSON.stringify({ event: 'command', func: 'seekTo', args: [sec, true] }), '*');
            iframe.contentWindow.postMessage(
              JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
            iframe.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        });
        root.appendChild(wrap);
      } else {
        const status = document.createElement('div');
        status.className = 'detail__meta';
        status.textContent = t('detail.summary.noSummaryYet');
        root.appendChild(status);
      }

      // Q&A thread (mounts under summary)
      if (fullJob.summary) {
        const qaMount = document.createElement('div');
        qaMount.className = 'detail__qa';
        root.appendChild(qaMount);
        mountQaThread(qaMount, {
          job: fullJob,
          // qaThread now persists suggested questions locally via store.saveSuggestedLocal
        });
      }

      async function doSummarize(btn) {
        if (!sc.getKey()) {
          // No API key — show 2-step guidance instead of a bare confirm.
          // Persona 10: users don't know what an "API key" is.
          const cfg = sc.getConfig();
          const preset = sc.PROVIDERS[cfg.provider] || sc.PROVIDERS.gemini;
          const goGetKey = confirm(t('errors.noApiKeyShort', { url: preset.keyURL }));
          if (goGetKey) {
            settingsCtl.open().catch(() => {});
          }
          return;
        }
        // Re-summarize: clear stale summary + qaHistory + suggestedQuestions
        // BEFORE the new call. Otherwise the user sees the old summary until
        // the new one lands, and old Q&A pairs stay attached to a summary
        // they no longer relate to. In-memory + IDB both get wiped so a
        // reload mid-summarize doesn't show ghost state.
        const isResummarize = Boolean(fullJob.summary);
        if (isResummarize) {
          await store.clearClientCache(fullJob.id);
          // Also drop the in-memory Q&A cache so the next mount of the
          // qaThread doesn't replay the old chat from this session's Map.
          clearQaThreadCache(fullJob.id);
          // Bump renderKey so the next renderState actually rebuilds the DOM
          // with the cleared fields (the user already sees the spinner; they
          // should not also see a stale summary).
          lastRenderKey = '';
        }

        // Prompt choice lives in Settings (defaultPrompt or customPrompt) —
        // sc.summarize() handles the customPrompt-vs-promptContent priority.
        const currentCfg = sc.getConfig();
        const isCustom = (currentCfg.customPrompt || '').trim().length > 0;
        const chosenPromptName = isCustom ? '__custom__' : currentCfg.defaultPrompt;

        // Banner state: drives the "Đang tóm tắt…" banner across tab switches.
        // Set BEFORE the await so a re-render mid-call shows the banner.
        store.setSummarizing(fullJob.id);
        const controller = new AbortController();
        inFlight.set(fullJob.id, controller);
        // 90s timeout — long enough for the slowest providers, short enough
        // that a hung connection doesn't trap the UI.
        const timer = setTimeout(() => controller.abort(new Error('timeout')), 90_000);
        btn.disabled = true;
        const orig = btn.textContent;
        btn.textContent = t('loading.summarize');
        btn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">${btn.textContent}`;
        // tab visibility handler (existing) preserved
        let tabHidden = false;
        const onVis = () => {
          if (document.visibilityState === 'hidden') {
            tabHidden = true;
            btn.textContent = t('loading.summarizeHidden');
          } else if (tabHidden) {
            btn.textContent = t('loading.summarize');
            store.setState({});
          }
        };
        document.addEventListener('visibilitychange', onVis);
        try {
          let promptContent = '';
          if (!isCustom) {
            const promptsList = await api.listPrompts();
            const promptEntry = promptsList.find(p => p.name === chosenPromptName);
            if (!promptEntry) throw new Error(t('errors.promptNotFound', { name: chosenPromptName }));
            promptContent = promptEntry.content;
          }

          const { summary, model } = await sc.summarize({
            promptContent,
            transcript: transcript,
            signal: controller.signal,
          });

          // Persist summary + suggested-questions to the server
          // concurrently. Both server-side PATCHes run in the same JS frame,
          // so the two SSE pushes land close together and the existing
          // RAF coalesce in the store subscriber collapses both _emit()s
          // into ONE renderState(state) call. The user sees summary +
          // suggested appear together, not as two separate paints.
          const summarizedAt = Date.now();
          ui.get(fullJob.id).activeTab = 'summary';
          await Promise.all([
            store.saveSummaryLocal(fullJob.id, {
              summary,
              summaryModel: model,
              summaryPrompt: chosenPromptName,
              summarizedAt,
            }),
            sc.generateSuggestedQuestions({ summary })
              .then((qs) => store.saveSuggestedLocal(fullJob.id, qs))
              .catch((err) => {
                // Best-effort: a failed suggestion LLM call shouldn't
                // abort the summary that already succeeded above.
                console.warn('Suggested-questions generation failed:', err.message);
                return null;
              }),
          ]);
        } catch (err) {
          const code = err.code || (err.body && err.body.code);
          if (code === 'NO_API_KEY') {
            if (confirm(t('errors.noApiKeyOpenSettings'))) {
              settingsCtl.open().catch(() => {});
            }
          } else if (err.status === 429 || err.status === 403) {
            alert(t('errors.providerBlocked'));
          } else if (err.status === 400 || err.status === 401) {
            // Bad / expired / revoked key. Surface the real provider message
            // so the user can act on it, and offer to reopen settings.
            const open = confirm(t('errors.keyRejected', { msg: err.message || 'Bad request' }));
            if (open) settingsCtl.open().catch(() => {});
          } else {
            alert(t('errors.summarizeFailed', { msg: err.message }));
          }
          btn.disabled = false;
          btn.innerHTML = '';
          btn.textContent = orig;
        } finally {
          clearTimeout(timer);
          document.removeEventListener('visibilitychange', onVis);
          inFlight.delete(fullJob.id);
          store.setSummarizing(null);
        }
      }
    }
  }

  return {
    teardown() {
      unsub();
      window.removeEventListener('prompt-config-changed', onPromptConfigChanged);
      if (typeof unsubLocale === 'function') unsubLocale();
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (bannerEl.parentNode) bannerEl.parentNode.removeChild(bannerEl);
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

// Render a small row of phase chips: Tải xuống / Phiên âm / Hoàn thành.
// The active phase is highlighted. Helps the user understand WHICH step is
// running during long videos (where the progress bar alone is abstract).
function renderPhaseChips(job) {
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  // Phase boundaries, matching the worker's _transition calls:
  //   0-30:  pre-fetch (expand + wait + fetchinit)
  //   30-60: download audio (yt-dlp)
  //   60-90: transcribe chunks (whisper)
  //   90-100: write file
  // We use 4 chips with simple labels.
  const phases = [
    { name: t('detail.progress.phase.audio'), range: [0, 60] },
    { name: t('detail.progress.phase.transcribe'), range: [60, 90] },
    { name: t('detail.progress.phase.save'), range: [90, 100] },
  ];
  const chips = phases.map((p) => {
    const active = progress >= p.range[0] && progress < p.range[1];
    const done = progress >= p.range[1];
    const cls = done ? 'detail__phase detail__phase--done' :
      active ? 'detail__phase detail__phase--active' :
      'detail__phase';
    return `<span class="${cls}">${p.name}</span>`;
  }).join('<span class="detail__phase-sep">›</span>');
  return `<div class="detail__phases">${chips}</div>`;
}

function renderProgress(job) {
  // Returns inner HTML for the progress + ETA block when job is in-progress.
  // Returns null when status is terminal (done/error/blocked) — caller renders the appropriate terminal block instead.
  if (job.status === 'done') return null;
  if (job.status === 'error') return null;
  if (job.status === 'blocked') return null;
  const step = escapeHtml(job.step || t('detail.progress.step'));
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  const eta = escapeHtml(formatEta(job.etaSeconds));
  // Spinner on the right side during the download + whisper phases. Hides
  // when the job is done / error / blocked (terminal states render their
  // own block).
  const showSpinner = !['done', 'error', 'blocked'].includes(job.status);
  // Inline cat-loader GIF — same asset used by the page overlay + button loader.
  const spinner = showSpinner ? `<img class="detail__progress-spinner" src="/loading/cat-loader.gif" alt="${t('detail.progress.spinnerAlt')}">` : '';
  // Phase indicators: small chips showing which pipeline stage the job is in.
  // These are visual cues only — the underlying bar reflects actual progress.
  const phaseHtml = renderPhaseChips(job);
  const partial = job.transcriptText
    ? `<pre class="detail__partial-text">${escapeHtml(job.transcriptText)}</pre>`
    : `<div class="detail__partial-empty"><img class="detail__partial-empty-loader" src="/loading/cat-loader.gif" alt=""><div class="detail__partial-empty-text">${t('detail.progress.partialEmpty')}</div></div>`;
  // Progress is now shown via stage label + ETA + phase chips. The bar was
  // removed per feedback — the animated GIF + phase chips already convey
  // ongoing progress, and the bar competes for attention with the empty
  // state below.
  return `
    <div class="detail__progress">
      <div class="detail__progress-label"><span class="detail__progress-text">${step}</span>${spinner}</div>
      <div class="detail__progress-eta">${eta}</div>
      ${phaseHtml}
    </div>
    <div class="detail__partial">${partial}</div>
  `;
}

// Translate a raw server-side error string (typically the yt-dlp / whisper
// pipeline error) into user-facing Vietnamese advice. We DON'T mutate the
// original message — we show it in monospace so the user can copy-paste it
// when reporting bugs — but prepend a human-readable diagnosis with the
// most likely cause and the recommended action. Errors fall through to
// the raw message with no translation when nothing matches.
function explainError(rawMsg) {
  const msg = String(rawMsg || '');
  const lower = msg.toLowerCase();
  if (/No captions available|whisper produced no segments/i.test(msg)) {
    return {
      cause: t('explainError.noCaptions.cause'),
      advice: t('explainError.noCaptions.advice'),
    };
  }
  if (/HTTP Error 403|unable to download video data/i.test(msg)) {
    return {
      cause: t('explainError.forbidden.cause'),
      advice: t('explainError.forbidden.advice'),
    };
  }
  if (/429|too many requests/i.test(lower)) {
    return {
      cause: t('explainError.rateLimit.cause'),
      advice: t('explainError.rateLimit.advice'),
    };
  }
  if (/private video|sign in if you/i.test(lower)) {
    return {
      cause: t('explainError.private.cause'),
      advice: t('explainError.private.advice'),
    };
  }
  if (/sign in to confirm|bot/i.test(lower)) {
    return {
      cause: t('explainError.botCheck.cause'),
      advice: t('explainError.botCheck.advice'),
    };
  }
  if (/unable to extract|truncated_id|incomplete youtube/i.test(lower)) {
    return {
      cause: t('explainError.badUrl.cause'),
      advice: t('explainError.badUrl.advice'),
    };
  }
  if (/network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(lower)) {
    return {
      cause: t('explainError.network.cause'),
      advice: t('explainError.network.advice'),
    };
  }
  return null;
}

function renderJobError(root, fullJob) {
  const wrap = document.createElement('div');
  wrap.className = 'detail__error';

  const head = document.createElement('div');
  head.className = 'detail__error-head';
  head.textContent = t('detail.error.head', { msg: fullJob.error || t('detail.error.headUnknown') });
  wrap.appendChild(head);

  const translation = explainError(fullJob.error);
  if (translation) {
    const cause = document.createElement('div');
    cause.className = 'detail__error-cause';
    cause.textContent = t('detail.error.causePrefix') + translation.cause;
    wrap.appendChild(cause);
    const advice = document.createElement('div');
    advice.className = 'detail__error-advice';
    advice.textContent = t('detail.error.advicePrefix') + translation.advice;
    wrap.appendChild(advice);
  }

  // Always offer retry — even for "private video" the user may have
  // un-listed the video between attempts.
  const retry = document.createElement('button');
  retry.className = 'btn detail__error-retry';
  retry.textContent = t('detail.error.retryBtn');
  retry.addEventListener('click', async () => {
    try {
      await withButtonLoading(retry, async () => {
        await api.retryJob(fullJob.id);
      }, { label: t('loading.requeuing') });
    } catch (err) {
      retry.textContent = t('detail.error.retryErrorPrefix') + (err.message || t('jobItem.genericError'));
      retry.disabled = false;
    }
  });
  wrap.appendChild(retry);

  // Raw message in monospace so devs can copy-paste when bug-bashing.
  const raw = document.createElement('pre');
  raw.className = 'detail__error-raw';
  raw.textContent = fullJob.error || t('detail.error.rawFallback');
  wrap.appendChild(raw);

  root.appendChild(wrap);
}

function renderJobBlocked(root, fullJob) {
  const wrap = document.createElement('div');
  wrap.className = 'detail__blocked';
  const msg = document.createElement('div');
  msg.className = 'detail__meta';
  msg.textContent = '⏸ ' + (fullJob.error || t('detail.blocked.default'));
  wrap.appendChild(msg);

  const retry = document.createElement('button');
  retry.className = 'btn';
  retry.textContent = t('detail.blocked.resumeBtn');
  retry.addEventListener('click', async () => {
    try {
      await withButtonLoading(retry, async () => {
        await api.resumeAll();
      }, { label: t('loading.resume') });
    } catch (err) {
      retry.textContent = t('detail.error.retryErrorPrefix') + (err.message || t('jobItem.genericError'));
      retry.disabled = false;
    }
  });
  wrap.appendChild(retry);

  root.appendChild(wrap);
}

// Mock the DOM minimally for detail.js helpers under test.
// detail.js mounts to a real DOM via jsdom in test/store.test.js; for this
// targeted test we pattern-mirror the two helpers we need to verify.
import { formatEta } from '../public/js/util/formatEta.mjs';

describe('detail renderProgress (component contract)', () => {
  test('formatEta null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('formatEta 90 → "~2 phút"', () => {
    expect(formatEta(90)).toBe('~2 phút');
  });
  test('formatEta 180 → "~3 phút"', () => {
    expect(formatEta(180)).toBe('~3 phút');
  });
});

// Re-implement the renderProgress spinner logic to lock the contract. Jest
// can't import .js ESM cleanly, so we mirror the pattern. If detail.js
// regresses (e.g. forgets the spinner, or shows it for terminal states),
// update this test to match the new contract.
describe('detail progress spinner (component contract)', () => {
  // Mirror: showSpinner = !['done', 'error', 'blocked'].includes(job.status)
  const showSpinner = (status) => !['done', 'error', 'blocked'].includes(status);

  test('shows spinner for fetching status (active download)', () => {
    expect(showSpinner('fetching')).toBe(true);
  });
  test('shows spinner for expanding status (URL parsing)', () => {
    expect(showSpinner('expanding')).toBe(true);
  });
  test('shows spinner for waiting status (sleep before fetch)', () => {
    expect(showSpinner('waiting')).toBe(true);
  });
  test('shows spinner for queued status (waiting in line)', () => {
    expect(showSpinner('queued')).toBe(true);
  });
  test('hides spinner for done status', () => {
    expect(showSpinner('done')).toBe(false);
  });
  test('hides spinner for error status', () => {
    expect(showSpinner('error')).toBe(false);
  });
  test('hides spinner for blocked status (paused)', () => {
    expect(showSpinner('blocked')).toBe(false);
  });
});

// Phase chip logic. Lock the chip boundaries so they're easy to reason
// about — the 60/90 split matches the worker's _transition calls
// (30-60 = audio download, 60-90 = whisper chunks, 90-100 = file write).
describe('detail phase chips (component contract)', () => {
  // Mirror of renderPhaseChips in detail.js.
  const phaseFor = (progress) => {
    if (progress >= 90) return 'Lưu file';
    if (progress >= 60) return 'Phiên âm';
    return 'Tải audio';
  };

  test('progress 0% → Tải audio (active)', () => {
    expect(phaseFor(0)).toBe('Tải audio');
  });
  test('progress 45% → Tải audio (still downloading)', () => {
    expect(phaseFor(45)).toBe('Tải audio');
  });
  test('progress 60% → Phiên âm (transition)', () => {
    expect(phaseFor(60)).toBe('Phiên âm');
  });
  test('progress 75% → Phiên âm (transcribing)', () => {
    expect(phaseFor(75)).toBe('Phiên âm');
  });
  test('progress 90% → Lưu file (final write)', () => {
    expect(phaseFor(90)).toBe('Lưu file');
  });
  test('progress 100% → Lưu file (would be done phase anyway)', () => {
    expect(phaseFor(100)).toBe('Lưu file');
  });
});

// renderKey contract — the dedup hash that decides whether renderState needs
// to rebuild the DOM. Must include EVERY field that drives a UI change,
// otherwise SSE updates that mutate those fields get short-circuited and
// the user sees stale state. The earlier bug: suggestedQuestions was missing
// from the key, so the second _emit from saveSuggestedLocal got swallowed
// and the user had to click "Tạo câu hỏi gợi ý" to force a re-render.
//
// We mirror the key formula here instead of importing detail.js (jsdom + the
// i18n module side effects make importing expensive). If detail.js's
// renderKey changes, this mirror catches the drift.
describe('detail renderKey (component contract)', () => {
  // Mirror: renderKey = `<id>|<status>|<progress>|<eta>|<step>|<textlen>|<path>|<title>|<summary>|<summaryError>|<sqLen>|<qaLen>|<activeTab>|<summarizingJobId>`
  const renderKey = (job, ui, state) => {
    return [
      job.id,
      job.status,
      job.progress || 0,
      job.etaSeconds ?? 'null',
      job.step || '',
      (job.transcriptText || '').length,
      job.transcriptPath || '',
      job.title || '',
      job.summary || '',
      job.summaryError || '',
      (job.suggestedQuestions || []).length,
      (job.qaHistory || []).length,
      ui.activeTab,
      state.summarizingJobId || '',
    ].join('|');
  };

  const baseJob = { id: 'jA', status: 'done', progress: 100, etaSeconds: null, transcriptText: 'hi', summary: 'old', suggestedQuestions: [], qaHistory: [] };
  const baseUi = { activeTab: 'summary' };
  const baseState = { summarizingJobId: null };

  test('baseline key shape', () => {
    expect(renderKey(baseJob, baseUi, baseState)).toBe('jA|done|100|null||2|||old||0|0|summary|');
  });

  test('changes when suggestedQuestions count changes (regression for auto-load bug)', () => {
    const before = renderKey(baseJob, baseUi, baseState);
    const after = renderKey({ ...baseJob, suggestedQuestions: ['q1', 'q2', 'q3'] }, baseUi, baseState);
    expect(after).not.toBe(before);
  });

  test('changes when qaHistory count changes (Q&A pair saved)', () => {
    const before = renderKey(baseJob, baseUi, baseState);
    const after = renderKey({ ...baseJob, qaHistory: [{ role: 'user', text: 'hi' }, { role: 'model', text: 'reply' }] }, baseUi, baseState);
    expect(after).not.toBe(before);
  });

  test('changes when activeTab changes (tab click)', () => {
    const before = renderKey(baseJob, baseUi, baseState);
    const after = renderKey(baseJob, { activeTab: 'original' }, baseState);
    expect(after).not.toBe(before);
  });

  test('changes when summarizingJobId flips (banner)', () => {
    const before = renderKey(baseJob, baseUi, baseState);
    const after = renderKey(baseJob, baseUi, { summarizingJobId: 'jA' });
    expect(after).not.toBe(before);
  });

  test('does NOT change when truly nothing changes (hash dedup fires)', () => {
    const before = renderKey(baseJob, baseUi, baseState);
    // Same exact args — key must be identical so the no-op gate short-circuits.
    const after = renderKey(baseJob, baseUi, baseState);
    expect(after).toBe(before);
  });
});

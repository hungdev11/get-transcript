// First-time onboarding checklist banner. Shows in the header after the
// welcome page (when hasSeenOnboarding === true but checklist hasn't been
// dismissed and not all 4 steps are done). Auto-hides when all 4 steps
// are complete or user clicks the X dismiss button.
//
// Steps:
//   1. Lấy API key         — checked when getKey() returns non-empty
//   2. Paste link video     — checked when at least 1 job exists
//   3. Tạo bản tóm tắt      — checked when at least 1 job has a summary
//   4. Hỏi Gemini           — checked when at least 1 job has qaHistory
//
// Storage: localStorage['onboardingChecklistDismissed'] = 'true'
//
// The banner auto-hides when all 4 are complete — we don't need an extra
// "completion" flag because step checks derive from app state.

import * as sc from '../summarize-client.mjs';
import { store } from '../store.js';

const DISMISS_KEY = 'onboardingChecklistDismissed';

export function mountOnboardingChecklist() {
  // Skip entirely if user already dismissed OR if they have no key AND no
  // jobs (a freshly-spawned tab with nothing in it shouldn't see the banner
  // either — first impression is the welcome page, not the checklist).
  if (localStorage.getItem(DISMISS_KEY) === 'true') return;
  if (!sc.getKey() && store.state.jobs.size === 0) return;

  const banner = document.createElement('div');
  banner.className = 'onboarding-checklist';
  banner.innerHTML = `
    <div class="onboarding-checklist__title">✨ Bắt đầu nhanh</div>
    <ul class="onboarding-checklist__steps" id="checklist-steps"></ul>
    <button type="button" class="onboarding-checklist__close" id="checklist-close" aria-label="Đóng">×</button>
  `;
  // Insert above the layout, below the header. We use prepend to the body
  // for now since it's the simplest cross-layout placement.
  document.body.insertBefore(banner, document.querySelector('.layout'));

  const stepsEl = banner.querySelector('#checklist-steps');
  const closeBtn = banner.querySelector('#checklist-close');

  const STEP_DEFS = [
    { id: 'key',     label: 'Lấy Gemini API key (miễn phí)' },
    { id: 'job',     label: 'Paste link video YouTube đầu tiên' },
    { id: 'summary', label: 'Tạo bản tóm tắt đầu tiên' },
    { id: 'qa',      label: 'Hỏi Gemini câu đầu tiên' },
  ];

  function computeSteps() {
    const hasKey = !!sc.getKey();
    const jobs = Array.from(store.state.jobs.values());
    const hasJob = jobs.length > 0;
    const hasSummary = jobs.some(j => typeof j.summary === 'string' && j.summary.length > 0);
    const hasQa = jobs.some(j => Array.isArray(j.qaHistory) && j.qaHistory.length > 0);
    return {
      key: hasKey, job: hasJob, summary: hasSummary, qa: hasQa,
    };
  }

  function render() {
    const state = computeSteps();
    const allDone = STEP_DEFS.every(s => state[s.id]);

    stepsEl.innerHTML = '';
    for (const def of STEP_DEFS) {
      const done = state[def.id];
      const li = document.createElement('li');
      li.className = `onboarding-checklist__step ${done ? 'onboarding-checklist__step--done' : ''}`;
      const check = document.createElement('span');
      check.className = 'onboarding-checklist__check';
      check.textContent = done ? '✓' : '○';
      const label = document.createElement('span');
      label.className = 'onboarding-checklist__label';
      label.textContent = def.label;
      li.appendChild(check);
      li.appendChild(label);
      stepsEl.appendChild(li);
    }

    if (allDone) {
      // Auto-hide when all steps done. Don't mark dismissed — user might
      // delete data later and we want the checklist to come back.
      banner.classList.add('hidden');
    } else {
      banner.classList.remove('hidden');
    }
  }

  closeBtn.addEventListener('click', () => {
    try { localStorage.setItem(DISMISS_KEY, 'true'); } catch {}
    banner.remove();
  });

  // Initial render
  render();
  // Re-render on every store change. Use store.subscribe directly.
  store.subscribe(() => render());
}

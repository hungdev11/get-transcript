// Constants shared across UI components. Kept tiny — no class, no state.

// Sample video for first-time users to try. Peter Thiel's Stanford CS183B
// lecture — long (42 min) but has high-quality auto-generated EN captions,
// speaks clearly, talks about competition/monopoly (good demo content for
// AI summary). See docs/superpowers/specs/2026-08-05-first-time-onboarding.md
// for why this specific URL.
export const SAMPLE_VIDEO_URL = 'https://www.youtube.com/watch?v=gQPlhycLmMk';
export const SAMPLE_VIDEO_LABEL = 'Peter Thiel — Competition Is For Losers (Stanford CS183B)';

// localStorage flag for whether user has seen the first-time onboarding
// page. Read by index.html's pre-paint redirect script and by welcome.html
// on save/skip. Mirrors the key used inline in welcome.html.
export const ONBOARDING_FLAG = 'hasSeenOnboarding';

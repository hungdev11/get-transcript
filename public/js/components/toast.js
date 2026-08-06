// Toast notifications. Stack-based: each call appends a fresh element to
// #toast-host so multiple toasts can co-exist briefly. Auto-removes after
// ~2.6s with a fade-out.
//
// Variants:
//   info    — default, neutral grey (matches old single-toast style)
//   success — green, used by pingConfig OK
//   error   — red, used by pingConfig fail inline OR surface-level errors
//
// Accessibility:
//   #toast-host has aria-live="polite" so screen readers announce the
//   message. Individual toasts get role="status" (success/info) or
//   role="alert" (error) so the appropriate announcement style is used.

const VARIANT_ICONS = {
  info: 'ℹ',
  success: '✓',
  error: '✕',
};

const FADE_OUT_MS = 250;
const REMOVE_AFTER_MS = 2600;

function ensureHost() {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    host.setAttribute('aria-live', 'polite');
    host.setAttribute('aria-atomic', 'true');
    document.body.appendChild(host);
  }
  return host;
}

export function showToast(msg, variant = 'info') {
  const host = ensureHost();
  const el = document.createElement('div');
  el.className = `toast toast--${variant}`;
  el.setAttribute('role', variant === 'error' ? 'alert' : 'status');

  const icon = document.createElement('span');
  icon.className = 'toast__icon';
  icon.textContent = VARIANT_ICONS[variant] || VARIANT_ICONS.info;

  const text = document.createElement('span');
  text.className = 'toast__text';
  text.textContent = msg;

  el.appendChild(icon);
  el.appendChild(text);
  host.appendChild(el);

  // Trigger CSS transition on next frame so the entry animation runs.
  requestAnimationFrame(() => el.classList.add('toast--visible'));

  setTimeout(() => el.classList.add('toast--leaving'), REMOVE_AFTER_MS - FADE_OUT_MS);
  setTimeout(() => el.remove(), REMOVE_AFTER_MS);
}
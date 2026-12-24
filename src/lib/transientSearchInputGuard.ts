/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TRANSIENT SEARCH INPUT GUARD — Global Escape-to-Clear, BFCache Purge &
 *  Browser Autofill Suppression
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Loaded lazily right after boot (zero first-paint entry-chunk cost) to enforce
 * three platform-wide search-box guarantees across every mounted search input:
 *
 *   1. Autofill / spellcheck suppression (`autocomplete="off"`, `autocorrect="off"`,
 *      `autocapitalize="off"`, `spellcheck="false"`) before mobile Safari/Chrome
 *      can display a saved-input autofill bar on focus.
 *   2. Universal `Escape`-to-clear: pressing `Escape` inside a non-empty search
 *      input clears it through React's native HTMLInputElement value setter and
 *      dispatches a bubbling `input` event (stopping propagation so a parent
 *      modal only closes on a second `Escape` press once the query is empty).
 *   3. Back-Forward Cache (`pageshow` with `event.persisted === true`) reset:
 *      when mobile Safari or Chrome restores a frozen DOM snapshot after an
 *      external navigation (e.g. returning from Stripe checkout), React effects
 *      do not remount — clearing every mounted search input via the native setter
 *      resets both React state and the DOM to `""`.
 */

const SEARCH_HINT_PATTERN = /\b(search|filter by|find|counterparty|reference)\b/i;

export function isSearchLikeInput(el: unknown): el is HTMLInputElement {
  if (!el || typeof el !== 'object') return false;
  const tag = (el as { tagName?: unknown }).tagName;
  if (typeof tag !== 'string' || tag.toUpperCase() !== 'INPUT') return false;
  const input = el as HTMLInputElement;
  if (input.readOnly || input.disabled) return false;
  const type = (input.getAttribute('type') || input.type || 'text').toLowerCase();
  if (type === 'search') return true;
  if (type !== 'text') return false;
  const role = (input.getAttribute('role') || '').toLowerCase();
  if (role === 'searchbox') return true;
  const meta = `${input.placeholder || ''} ${input.getAttribute('aria-label') || ''} ${input.id || ''}`;
  return SEARCH_HINT_PATTERN.test(meta);
}

/** Clear a React-controlled (or uncontrolled) `<input>` so React's onChange fires with `""`. */
export function clearControlledSearchInput(input: HTMLInputElement): boolean {
  if (!input.value) return false;
  const proto =
    typeof HTMLInputElement !== 'undefined'
      ? HTMLInputElement.prototype
      : Object.getPrototypeOf(input);
  const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
  if (setter) {
    setter.call(input, '');
  } else {
    input.value = '';
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Apply mobile/desktop browser autofill & spellcheck suppression attributes. */
export function hardenSearchInputAttributes(input: HTMLInputElement): void {
  if (input.getAttribute('autocomplete') !== 'off') input.setAttribute('autocomplete', 'off');
  if (input.getAttribute('autocorrect') !== 'off') input.setAttribute('autocorrect', 'off');
  if (input.getAttribute('autocapitalize') !== 'off') input.setAttribute('autocapitalize', 'off');
  if (input.getAttribute('spellcheck') !== 'false') input.setAttribute('spellcheck', 'false');
}

/** Clear every mounted search-like `<input>` in `root` (used on bfcache `pageshow`). */
export function clearAllMountedSearchInputs(root: ParentNode = document): number {
  let cleared = 0;
  const inputs = root.querySelectorAll('input');
  inputs.forEach((input) => {
    if (isSearchLikeInput(input)) {
      hardenSearchInputAttributes(input);
      if (clearControlledSearchInput(input)) cleared += 1;
    }
  });
  return cleared;
}

let activeDisposer: (() => void) | null = null;

/** Install global capture listeners once per window; returns idempotent disposer. */
export function installTransientSearchInputGuard(win: Window = window): () => void {
  if (activeDisposer) return activeDisposer;
  const doc = win.document;

  const onFocusIn = (event: Event) => {
    if (isSearchLikeInput(event.target)) {
      hardenSearchInputAttributes(event.target);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!isSearchLikeInput(event.target) || event.target.value.length === 0) return;
    const input = event.target;
    if (
      input.getAttribute('role') === 'combobox' ||
      input.hasAttribute('aria-autocomplete') ||
      input.id === 'community-search' ||
      input.getAttribute('aria-label') === 'Search Transaction History'
    ) {
      return;
    }
    if (clearControlledSearchInput(input)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onPageShow = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) {
      clearAllMountedSearchInputs(doc);
    }
  };

  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('pageshow', onPageShow);

  const dispose = () => {
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('pageshow', onPageShow);
    if (activeDisposer === dispose) activeDisposer = null;
  };
  activeDisposer = dispose;
  return dispose;
}

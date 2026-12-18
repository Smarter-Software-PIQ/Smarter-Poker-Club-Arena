// Dollar-bearing pictograms are removal targets, never displayed decoration.
// Code points avoid embedding forbidden pictograms in player-facing source.
const dollarDisplayCharacters = new RegExp(
  `[$＄﹩${String.fromCodePoint(0x1f4b2, 0x1f4b0, 0x1f4b5)}]`,
  'gu'
);

/** Owner rule, 2026-10-09: no dollar signs in either arena's displayed copy. */
export function arenaDisplayText(text: string): string {
  // Callers are typed, but popup copy reaches here from untyped bus payloads;
  // a non-string must never throw during render (2026-10-20, MilestoneToast).
  if (typeof text !== 'string') return typeof text === 'number' ? String(text) : '';
  return text.replace(dollarDisplayCharacters, '');
}

function displayChildren(value: unknown): unknown {
  if (typeof value === 'string') return arenaDisplayText(value);
  if (Array.isArray(value)) {
    const normalized = value.map(displayChildren);
    return normalized.some((child, index) => child !== value[index]) ? normalized : value;
  }
  return value;
}

/**
 * The one exception (Dan, 2026-12-17, "THEY SHOULD BOTH SAY $1"): the VIP
 * membership price on the hamburger menu's Sign Up For VIP row is a real card
 * charge in US dollars, not a chip amount. Only an element carrying exactly
 * this attribute and token keeps its symbol; see
 * src/components/navigation/vipSignupMenuCopy.ts.
 */
export const VIP_USD_PRICE_ATTRIBUTE = 'data-usd-price';
export const VIP_USD_PRICE_TOKEN = 'vip-membership';

/** Transform display fields before React renders. Never alter routing, IDs,
 * event handlers, model objects, or financial data passed to components. */
export function arenaDisplayProps(type: unknown, props: unknown): unknown {
  if (!props || typeof props !== 'object') return props;
  const input = props as Record<string, unknown>;
  if (input[VIP_USD_PRICE_ATTRIBUTE] === VIP_USD_PRICE_TOKEN) return props;
  const output = { ...input };
  if ('children' in input) output.children = displayChildren(input.children);
  if (typeof type === 'string') {
    for (const key of [
      'title',
      'alt',
      'placeholder',
      'aria-label',
      'aria-description',
      'aria-valuetext',
    ]) {
      if (typeof input[key] === 'string') output[key] = arenaDisplayText(input[key]);
    }
    // Option values are machine identifiers; only their children are copy.
    // Passwords and hidden fields are never display copy.
    if (
      (type === 'input' && !['password', 'hidden'].includes(String(input.type))) ||
      type === 'textarea'
    ) {
      for (const key of ['value', 'defaultValue']) {
        if (typeof input[key] === 'string') output[key] = arenaDisplayText(input[key]);
      }
    }
  }
  return Object.keys(output).some((key) => output[key] !== input[key]) ? output : props;
}

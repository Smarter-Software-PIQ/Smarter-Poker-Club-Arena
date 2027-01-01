/**
 * A VALUE THAT CAN NEVER CHANGE IS WALKED ONCE (2026-12-31).
 *
 * A Horse request carries what the platform knows of every opponent: about ten
 * thousand values, the same objects decision after decision for as long as
 * nobody plays another hand. The main thread walked all of them four times per
 * decision (decision key, size allowance, detached copy, post). On 2026-12-31 a
 * CPU sample of the serving engine put the first three at 4.8% of the thread at
 * 31 hands a minute, a sixth of everything it was doing.
 *
 * `keepImmutable` freezes a plain value all the way down and remembers it, so
 * its size and its canonical text are worked out once and its copy is itself.
 * The freeze is what makes that true: a later write throws instead of making a
 * remembered answer wrong. Only values freshly built by the caller may be kept
 * (freezing a shared live record would stop its owner from updating it).
 *
 * Weak: an entry lives exactly as long as its value.
 */
export interface KeptImmutable {
  /** requestRetentionBudget: this value's own allowance, its container's key charge excluded. */
  bytes: number;
  nodes: number;
  /** horseDecision/protocol: this value's canonical decision JSON as UTF-8 bytes; null until first asked. */
  canonical: Uint8Array | null;
}

const MAX_DEPTH = 16;
const kept = new WeakMap<object, KeptImmutable>();

function freezePlain(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) {
    // A list is its entries. One with a hole or a named property would be counted, copied and written differently by
    // the walks that reuse what is remembered here.
    if (Object.values(value).length !== value.length) return false;
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i];
      if (item === undefined ? !Object.hasOwn(value, i) : !freezePlain(item, depth + 1))
        return false;
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    for (const key of Object.keys(value)) {
      // A getter answers by running code, so freezing it freezes nothing. It is refused here and never run.
      const held = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in held) || !freezePlain(held.value, depth + 1)) return false;
    }
  }
  Object.freeze(value);
  return true;
}

/** Freeze and remember. A value that is not plain data is returned as it was, never remembered. */
export function keepImmutable<T>(value: T): T {
  if (value === null || typeof value !== 'object' || kept.has(value)) return value;
  if (freezePlain(value, 0)) kept.set(value, { bytes: -1, nodes: -1, canonical: null });
  return value;
}

export function keptImmutable(value: object): KeptImmutable | undefined {
  return kept.get(value);
}

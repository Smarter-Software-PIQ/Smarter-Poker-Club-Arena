/**
 * THE HAND'S SETTINGS TRAVEL PACKED (2026-12-23).
 *
 * Every tournament action writes the hand's private continuation, about twelve times a hand. The capture carried the
 * hand's pinned settings in full each time: every registered setting by name, 16.2 KB of a 58 KB write, copied, walked,
 * serialized and hashed on the thread that deals every table, then parsed twice by the database. The set grows with
 * every option added, so each new option slowed every table a little more. The settings cannot change during a hand
 * (store.ts), so they are packed once per published version and the same short text is carried from then on.
 *
 * NOTHING IS LOST: the packed text is the whole set, not a difference from this build's defaults, so another build
 * restores exactly what the hand was pinned to. FAIL SAFE BACKWARDS: an engine from before this change finds no
 * `values` and plays the rest of that one hand on its compiled defaults (apply.ts), as it does with nothing published.
 */
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { detachPlain } from '../../lib/detachPlain.js';
import type { RuntimeSettingsSnapshot } from './snapshot.js';

export interface PackedRuntimeSettings {
  readonly version: number;
  readonly source: RuntimeSettingsSnapshot['source'];
  /** base64 of the brotli of the JSON of `values`. */
  readonly valuesPacked: string;
}

/** Above any real set (16 KB in 2026-12); a corrupt text must not expand without bound. */
const MAX_VALUES_BYTES = 1_048_576;
const packedBySnapshot = new WeakMap<object, PackedRuntimeSettings>();

/** The packed form of a pinned snapshot, made once per snapshot. Anything that is not one is copied as it is. */
export function packRuntimeSettings(snapshot: unknown): unknown {
  const s = snapshot as RuntimeSettingsSnapshot | null | undefined;
  // Only a frozen snapshot can be answered from the cache: nothing can have changed it since.
  if (!s || typeof s !== 'object' || !s.values || !Object.isFrozen(s) || !Object.isFrozen(s.values))
    return detachPlain(snapshot);
  let packed = packedBySnapshot.get(s);
  if (!packed) {
    packed = Object.freeze({
      version: s.version,
      source: s.source,
      valuesPacked: brotliCompressSync(Buffer.from(JSON.stringify(s.values))).toString('base64'),
    });
    packedBySnapshot.set(s, packed);
  }
  return packed;
}

/** What a retained hand was pinned to, from either form. An unreadable packed text throws: it is never guessed. */
export function unpackRuntimeSettings(retained: unknown): unknown {
  const p = retained as Partial<PackedRuntimeSettings> | null | undefined;
  if (!p || typeof p !== 'object' || typeof p.valuesPacked !== 'string') {
    const full = structuredClone(retained) as { values?: object } | null | undefined;
    if (full && typeof full === 'object' && full.values && typeof full.values === 'object')
      return Object.freeze({ ...full, values: Object.freeze(full.values) });
    return full;
  }
  const values = JSON.parse(
    brotliDecompressSync(Buffer.from(p.valuesPacked, 'base64'), {
      maxOutputLength: MAX_VALUES_BYTES,
    }).toString('utf8')
  );
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('Original Hand Settings Are Unproven');
  return Object.freeze({ version: p.version, source: p.source, values: Object.freeze(values) });
}

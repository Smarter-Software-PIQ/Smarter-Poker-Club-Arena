/**
 * A DETACHED COPY OF A PLAIN RECORD (2026-12-23).
 *
 * The main thread copies every hand event, continuation capture and Horse
 * request so a later mutation cannot reach what was retained or posted. They
 * were copied with structuredClone, which serializes and parses through V8's
 * message format: about 5% of the thread that deals every hand, much of it a
 * fixed cost per call on records of a few fields.
 *
 * This answers what structuredClone answers for objects, arrays, Maps, Sets
 * and primitives, by copying them. Anything else (a class instance, Date,
 * typed array, sparse array, a cycle) is handed to structuredClone, which also
 * still refuses functions and symbols. Two differences, neither of which these
 * records have: an object reachable twice is copied twice, and a named property
 * on an array is not copied.
 *
 * A value kept immutable (lib/keptImmutable.ts) is its own copy: it is frozen
 * all the way down, so no later mutation exists for a copy to be safe from.
 */
import { keptImmutable } from './keptImmutable.js';

const MAX_DEPTH = 64;

class TooDeep extends Error {}

function copy(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol') return structuredClone(value);
    return value;
  }
  if (depth > MAX_DEPTH) throw new TooDeep();
  if (keptImmutable(value) !== undefined) return value;
  if (Array.isArray(value)) {
    const length = value.length;
    const out: unknown[] = [];
    for (let i = 0; i < length; i++) {
      const item = value[i];
      if (item === undefined && !(i in value)) return structuredClone(value);
      out.push(copy(item, depth + 1));
    }
    return out;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key in source) {
      if (!Object.hasOwn(source, key)) continue;
      if (key === '__proto__') return structuredClone(value);
      out[key] = copy(source[key], depth + 1);
    }
    return out;
  }
  if (prototype === Map.prototype) {
    const out = new Map<unknown, unknown>();
    for (const [k, v] of value as Map<unknown, unknown>)
      out.set(copy(k, depth + 1), copy(v, depth + 1));
    return out;
  }
  if (prototype === Set.prototype) {
    const out = new Set<unknown>();
    for (const v of value as Set<unknown>) out.add(copy(v, depth + 1));
    return out;
  }
  return structuredClone(value);
}

export function detachPlain<T>(value: T): T {
  try {
    return copy(value, 0) as T;
  } catch (error) {
    if (error instanceof TooDeep) return structuredClone(value);
    throw error;
  }
}

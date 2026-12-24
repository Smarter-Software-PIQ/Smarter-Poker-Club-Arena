/**
 * LAW: A HOT RECORD IS COPIED DIRECTLY, AND THE COPY IS structuredClone's (2026-12-23).
 *
 * structuredClone was about 5% of the thread that deals every hand. Its
 * replacement on the hot paths must give the same answer for every record those
 * paths carry, share nothing with its source, and never grow back.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUPERSEDED } from './abortedWork.js';
import { detachPlain } from './detachPlain.js';

let seed = 20261223;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const LEAVES = [
  0,
  -0,
  1.25,
  NaN,
  Infinity,
  '',
  'As',
  'a\u0000é',
  true,
  false,
  null,
  undefined,
  12n,
];

function record(depth: number): unknown {
  const kind = depth <= 0 ? 'leaf' : pick(['leaf', 'object', 'array', 'object', 'map', 'set']);
  const some = <T>(make: () => T): T[] => Array.from({ length: Math.floor(rnd() * 5) }, make);
  if (kind === 'object')
    return Object.fromEntries(
      some(() => [pick(['a', 'b', '1', 'user_id', '']), record(depth - 1)])
    );
  if (kind === 'array') return some(() => record(depth - 1));
  if (kind === 'map') return new Map(some(() => [pick(['s1', 's2', 3]), record(depth - 1)]));
  if (kind === 'set') return new Set(some(() => record(depth - 1)));
  return pick(LEAVES);
}

/** Every object reachable from a value. */
function objects(value: unknown, into = new Set<object>()): Set<object> {
  if (value === null || typeof value !== 'object' || into.has(value)) return into;
  into.add(value);
  if (value instanceof Map) for (const [k, v] of value) [k, v].forEach((x) => objects(x, into));
  else if (value instanceof Set) for (const v of value) objects(v, into);
  else for (const v of Object.values(value)) objects(v, into);
  return into;
}

describe('detachPlain', () => {
  it('answers what structuredClone answers, and shares nothing, for 3,000 records', () => {
    for (let i = 0; i < 3000; i++) {
      const value = record(5);
      const copy = detachPlain(value);
      expect(copy).toStrictEqual(structuredClone(value));
      const source = objects(value);
      for (const o of objects(copy)) expect(source.has(o)).toBe(false);
    }
  });

  it('keeps key order, own undefined, and drops what structuredClone drops', () => {
    const source = Object.create({ inherited: 1 }) as Record<string, unknown>;
    Object.setPrototypeOf(source, null);
    Object.assign(source, { z: 1, a: undefined, m: [undefined, null] });
    Object.defineProperty(source, 'hidden', { value: 1, enumerable: false });
    const copy = detachPlain(source);
    expect(Object.keys(copy)).toEqual(['z', 'a', 'm']);
    expect(copy).toStrictEqual(structuredClone(source));
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  });

  it('hands everything else to structuredClone', () => {
    class Seat {
      stack = 5;
    }
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const cyclicCopy = detachPlain(cyclic) as Record<string, unknown>;
    expect(cyclicCopy.self).toBe(cyclicCopy);
    expect(cyclicCopy).not.toBe(cyclic);
    // eslint-disable-next-line no-sparse-arrays
    for (const value of [new Date(5), new Uint8Array([1, 2]), [1, , 3], /a/g, new Seat()]) {
      expect(detachPlain({ value })).toStrictEqual(structuredClone({ value }));
    }
    const polluting = JSON.parse('{"__proto__":{"admin":true}}');
    expect(Object.getPrototypeOf(detachPlain(polluting))).toBe(Object.prototype);
    expect((detachPlain(polluting) as { admin?: boolean }).admin).toBeUndefined();
    for (const bad of [() => 1, Symbol('x')]) {
      expect(() => detachPlain({ bad })).toThrow(/could not be cloned/);
    }
  });
});

describe('the hot paths', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

  it('copy hand events, captures and Horse requests directly', () => {
    expect(read('engine/HandContinuationLane.ts')).not.toContain('structuredClone(');
    const base = read('engine/ServerTableEngineBase.ts');
    expect(base.split('cloneContinuationValue(value: unknown)')[1]!.slice(0, 80)).toContain(
      'return detachPlain(value);'
    );
    for (const file of ['engine/horseDecision/lane.ts', 'engine/horseDecision/client.ts']) {
      expect(read(file)).toContain('detachPlain(snapshot)');
      expect(read(file)).not.toContain('structuredClone(snapshot)');
    }
  });

  it('replace a turn without building an exception', () => {
    for (const file of ['engine/ServerTableEngineBase.ts', 'lightning/LightningHandHost.ts']) {
      expect(read(file)).not.toMatch(/\?\.abort\(\)/);
    }
    const controller = new AbortController();
    controller.abort(SUPERSEDED);
    const plain = new AbortController();
    plain.abort();
    const reason = plain.signal.reason as DOMException;
    expect([SUPERSEDED.name, SUPERSEDED.code]).toEqual([reason.name, reason.code]);
    expect(controller.signal.reason).toBe(SUPERSEDED);
  });
});

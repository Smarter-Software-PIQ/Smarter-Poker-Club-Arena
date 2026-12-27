/**
 * LAW: a replay tool reads its window-sized inputs through readJsonOfAnySize, and that reader answers what JSON.parse
 * answers without ever holding more than one member or one element as a string.
 *
 * 2026-12-26: the one-shot reraise25 grade ended in a tool crash at 3:25 AM ("Cannot create a string longer than
 * 0x1fffffe8 characters"): its replay read a three-day `ctx.json` with JSON.parse(readFileSync(path, 'utf8')), and
 * its development proof had only ever used one day. The repository's own replay tools read `--job` the same way.
 * docs/horse-root-causes.d/a-replay-held-a-window-sized-file-as-one-string.md.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  NODE_STRING_LIMIT,
  WHOLE_FILE_LIMIT,
  readJsonOfAnySize,
} from './HorseReplayJsonOfAnySize.js';

const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'json-of-any-size-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
const fileOf = (text: string): string => {
  const path = join(dir, `f${files++}.json`);
  writeFileSync(path, text);
  return path;
};
/** Read in pieces whatever the size, `piece` bytes at a time. */
const inPieces = (text: string, piece: number, onSlice?: (bytes: number) => void): unknown =>
  readJsonOfAnySize(fileOf(text), { wholeLimit: 0, piece, ...(onSlice ? { onSlice } : {}) });

// A fixed generator: the same documents on every run.
function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const STRINGS = [
  '',
  'plain',
  'a "quoted" word',
  'back\\slash and \\" both',
  'brackets ] } [ { and , commas : colons',
  'two-byte é, three-byte €, four-byte 🂡 and a tab\t',
  '__proto__',
  'line\nbreak',
  '\\',
  '"',
];
// Member names leave out the two one-character escaped names ('\\' and '"'): on Node 24.12 and 24.15 JSON.parse itself
// answers the wrong name for `{"\"":1.5}` once it has parsed `{"\\":1.5}` (Node 20 and 22 do not), so "what JSON.parse
// answers" is not one answer for them. They stay in as values, where every Node agrees.
const NAMES = STRINGS.filter((s) => s !== '\\' && s !== '"');
function valueOf(next: () => number, depth: number): unknown {
  const roll = next();
  if (depth > 3 || roll < 0.3) {
    const kind = Math.floor(next() * 5);
    if (kind === 0) return Math.floor(next() * 2000) - 1000;
    if (kind === 1) return Number((next() * 1e6).toFixed(3)) * (next() < 0.5 ? -1 : 1);
    if (kind === 2) return STRINGS[Math.floor(next() * STRINGS.length)]!;
    if (kind === 3) return next() < 0.5;
    return null;
  }
  if (roll < 0.65)
    return Array.from({ length: Math.floor(next() * 5) }, () => valueOf(next, depth + 1));
  const out: Record<string, unknown> = {};
  const members = Math.floor(next() * 5);
  for (let i = 0; i < members; i++) {
    const key =
      next() < 0.3 ? String(Math.floor(next() * 20)) : NAMES[Math.floor(next() * NAMES.length)]!;
    Object.defineProperty(out, key, {
      value: valueOf(next, depth + 1),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return out;
}

describe('readJsonOfAnySize answers what JSON.parse answers', () => {
  it('for 300 generated documents, read 1, 2, 3, 7 and 64 bytes at a time, compact and indented', () => {
    const next = generator(20261226);
    let compared = 0;
    for (let d = 0; d < 300; d++) {
      const top =
        next() < 0.5
          ? { hands: valueOf(next, 1), meta: valueOf(next, 1), more: valueOf(next, 0) }
          : valueOf(next, 0);
      if (top === null || typeof top !== 'object') continue;
      for (const text of [
        JSON.stringify(top),
        JSON.stringify(top, null, 2),
        ` \n${JSON.stringify(top, null, '\t')}\n `,
      ]) {
        const whole = JSON.parse(text) as unknown;
        for (const piece of [1, 2, 3, 7, 64]) {
          const got = inPieces(text, piece);
          expect(got).toStrictEqual(whole);
          // toStrictEqual does not tell {a:1,b:2} from {b:2,a:1}: the text does.
          expect(JSON.stringify(got)).toBe(JSON.stringify(whole));
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(3000);
  });

  it('keeps "__proto__" an own property, as JSON.parse does', () => {
    const text = '{"__proto__":{"x":1},"hands":[{"__proto__":2}]}';
    const got = inPieces(text, 5) as Record<string, unknown>;
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(Object.keys(got)).toEqual(['__proto__', 'hands']);
    expect(JSON.stringify(got)).toBe(JSON.stringify(JSON.parse(text)));
  });

  it('a bare value is read whole, as before (it has nothing to split)', () => {
    for (const text of ['12345', '"a string"', ' null ', 'true'])
      expect(inPieces(text, 2)).toStrictEqual(JSON.parse(text));
  });

  it('reads a file under the limit in one piece, exactly as before', () => {
    const slices: number[] = [];
    const text = '{"hands":[1,2,3],"meta":{"a":[4]}}';
    expect(readJsonOfAnySize(fileOf(text), { onSlice: (b) => slices.push(b) })).toStrictEqual(
      JSON.parse(text)
    );
    expect(slices).toEqual([]);
    expect(WHOLE_FILE_LIMIT).toBeLessThan(NODE_STRING_LIMIT);
  });

  it.each([
    ['a file that stops early', '{"hands":[{"a":1},{"a":2}'],
    ['text after the end', '{"hands":[1]} x'],
    ['a comma with nothing after it in an array member', '{"hands":[1,2,]}'],
    ['a comma with nothing after it at the top', '{"hands":[1],}'],
    ['two commas', '{"a":1,,"b":2}'],
    ['a missing comma after an array member', '{"hands":[1] "b":2}'],
    ['a missing comma between elements', '{"hands":[{"a":1} {"a":2}]}'],
    ['an array closed as an object', '{"hands":[1}'],
    ['a top-level array closed as an object', '[1,2}'],
    ['an empty file', ''],
  ])('refuses %s, as JSON.parse does', (_name, text) => {
    expect(() => JSON.parse(text) as unknown).toThrow();
    for (const piece of [1, 4, 64]) expect(() => inPieces(text, piece)).toThrow();
  });
});

describe('the size of the file does not bound the window', () => {
  const hand = (i: number): unknown => ({
    hand: { handId: `h${i}`, variant: 'nlh', board: ['As', 'Kd', '7c'] },
    nodes: [i, i + 1],
  });
  const jobOf = (hands: number): string =>
    JSON.stringify({
      option: 'x',
      hands: Array.from({ length: hands }, (_, i) => hand(i)),
      seeds: [1, 7, 42],
    });

  it('the longest string made is one hand, whether the job holds one day or thirty', () => {
    const longest = (hands: number): { longest: number; file: number } => {
      const text = jobOf(hands);
      let max = 0;
      const got = inPieces(text, 4096, (bytes) => (max = Math.max(max, bytes))) as {
        hands: unknown[];
      };
      expect(got.hands).toHaveLength(hands);
      expect(got).toStrictEqual(JSON.parse(text));
      return { longest: max, file: Buffer.byteLength(text) };
    };
    const oneDay = longest(500);
    const thirtyDays = longest(15000);
    expect(thirtyDays.file).toBeGreaterThan(25 * oneDay.file);
    // Reading the whole file as one string makes a string as long as the file. Here it stays one hand long.
    expect(thirtyDays.longest).toBeLessThan(200);
    expect(thirtyDays.longest).toBeLessThanOrEqual(oneDay.longest + 8);
  });

  it('an object keyed by hand id (a context file) is read one entry at a time', () => {
    const ctx: Record<string, unknown> = {};
    for (let i = 0; i < 4000; i++)
      ctx[`hand-${i}`] = { stacks: [i, i * 2, i * 3], satellite: i % 2 === 0 };
    const text = JSON.stringify(ctx);
    let max = 0;
    expect(inPieces(text, 1000, (bytes) => (max = Math.max(max, bytes)))).toStrictEqual(
      JSON.parse(text)
    );
    expect(max).toBeLessThan(120);
  });
});

describe('the replay tools read their job through it', () => {
  // The tools whose --job holds every hand of the window. A new replay tool that takes --job is found by the scan below.
  const tools = ['horse-memory-replay.ts', 'audited-node-option-replay.ts'];

  it.each(tools)('%s reads --job with readJsonOfAnySize', (tool) => {
    const source = readFileSync(join(scripts, tool), 'utf8');
    expect(source).toMatch(/readJsonOfAnySize\(need\('job'\)\)/);
    expect(source).toMatch(/from '\.\.\/src\/engine\/HorseReplayJsonOfAnySize\.js'/);
  });

  it('no server script holds --job as one string', async () => {
    const { readdirSync } = await import('node:fs');
    const whole = /JSON\.parse\(\s*readFileSync\(\s*(?:need|opt)\(\s*'job'\s*\)/;
    const holding = readdirSync(scripts)
      .filter((name) => /\.(?:ts|mts|mjs)$/.test(name))
      .filter((name) => whole.test(readFileSync(join(scripts, name), 'utf8')));
    expect(holding).toEqual([]);
  });
});

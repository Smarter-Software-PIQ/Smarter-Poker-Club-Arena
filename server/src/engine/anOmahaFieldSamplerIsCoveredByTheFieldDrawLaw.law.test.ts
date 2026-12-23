/**
 * LAW: EVERY OMAHA SAMPLER THAT WALKS A RANGE IS FOUND FROM SOURCE, DRAWS ITS FIELD FROM ITS OWN STREAMS, AND IS
 * EXERCISED BY THE FIELD-DRAW LAW (PLO lead-24 worker harden24, 2026-12-20).
 *
 * Why: the field-draw law (HorseOmahaFieldDrawsAreIndependent.law.test.ts, #13811) tests the five samplers it names.
 * The defect it guards (docs/horse-root-causes.d/omaha-multiway-field-draws-share-one-walk.md) came from a pattern,
 * not a file: a sampler walking every player's range with one golden-ratio step. A sixth sampler written that way
 * would not be in its list and would pass. This law finds the samplers from the source instead:
 *   1. every engine file (not a test) that holds the golden-ratio walk step is a range sampler; there is at least
 *      one, and each of them imports HorseOmahaFieldDraws (its field, if it draws one, comes from its own streams);
 *   2. every such sampler and every other file that draws from HorseOmahaFieldDraws is imported by the field-draw law,
 *      so the law's behavioural checks (independence, reproducibility) run on it.
 * On the code before #13811 the five samplers held the step and none imported the streams (fails 1 on all five).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ENGINE = resolve(__dirname);
const LAW = 'HorseOmahaFieldDrawsAreIndependent.law.test.ts';
const STREAMS = 'HorseOmahaFieldDraws';
/** The walk step (the golden-ratio conjugate) written in any of its usual forms. */
const GOLDEN_STEP = /\b0\.6180339887\d*|\(Math\.sqrt\(5\)\s*-\s*1\)\s*\/\s*2/;

function engineSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const rel of readdirSync(ENGINE, { recursive: true }) as string[]) {
    const file = rel.split('\\').join('/');
    if (!file.endsWith('.ts') || /\.test\.ts$|\.d\.ts$|test-support/.test(file)) continue;
    out.push({ file, text: readFileSync(join(ENGINE, file), 'utf8') });
  }
  return out;
}
const importsModule = (text: string, mod: string): boolean =>
  new RegExp(`from\\s+['"]\\.{1,2}/(?:[\\w/]*/)?${mod}\\.js['"]`).test(text);
const stem = (file: string): string => file.replace(/\.ts$/, '').split('/').pop()!;

describe('every Omaha range sampler is found from source and covered by the field-draw law', () => {
  const sources = engineSources();
  const samplers = sources.filter((s) => s.file !== `${STREAMS}.ts` && GOLDEN_STEP.test(s.text));
  const streamUsers = sources.filter((s) => importsModule(s.text, STREAMS));

  it('1. each file that walks a range with the golden step draws its field from its own streams', () => {
    expect(samplers.length).toBeGreaterThanOrEqual(1);
    const without = samplers.filter((s) => !importsModule(s.text, STREAMS)).map((s) => s.file);
    expect(without).toEqual([]);
  });

  it('2. the field-draw law exercises every sampler and every user of the streams', () => {
    const law = readFileSync(join(ENGINE, LAW), 'utf8');
    const covered = [...new Set([...samplers, ...streamUsers].map((s) => s.file))].sort();
    expect(covered.length).toBeGreaterThanOrEqual(samplers.length);
    const missing = covered.filter((f) => !importsModule(law, stem(f)));
    expect(missing).toEqual([]);
  });
});

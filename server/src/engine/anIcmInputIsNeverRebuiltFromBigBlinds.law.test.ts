/**
 * LAW: AN ICM INPUT IS NEVER REBUILT FROM BIG BLINDS (PLO lead-21 worker icm21, 2026-12-17, lead-21 ruling).
 *
 * WHY. The prize-pressure readers placed the hero in the field's stack vector at (chips / bigBlind) * bigBlind. For
 * about one stack in eight that number differs from the chips in the last bit, while the risk a caller passed stayed
 * the raw chips: where the hero busts he kept a dust stack, the bust was valued as a survival (paid bust off: a real
 * final-table factor 4.70 read 1.29), and the paid-bust receipt icm_bust_pays_place_factor_changed_seen undercounted.
 * Fixed at the source in two steps (opponentPayJumpFactor, then heroBubbleFactor / payJumpBubbleFactor /
 * postflopWagerPayoutPrice / icmRisk): every reader takes the CHIPS.
 *
 * HOLDS, on the source of every production module under server/src (tests excluded):
 *  1. each prize-pressure reader declares its stack parameter as `heroChips` (realIcmInputs, heroBubbleFactor,
 *     payJumpBubbleFactor, postflopWagerPayoutPrice, icmRisk, opponentPayJumpFactor);
 *  2. no call of those readers passes a stack argument that is divided by or multiplied by a big blind, or that is a
 *     big-blind depth variable (a name ending in BB);
 *  3. the scan finds the call sites (it cannot pass by matching nothing).
 * A new reader of the ICM path that takes big blinds belongs in READERS, with its own chips parameter.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
/** reader -> index of its stack (chips) argument */
const READERS: Readonly<Record<string, number>> = {
  realIcmInputs: 2,
  heroBubbleFactor: 1,
  payJumpBubbleFactor: 1,
  postflopWagerPayoutPrice: 1,
  icmRisk: 1,
  opponentPayJumpFactor: 2,
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '__fixtures__') sources(p, out);
    } else if (
      /\.(ts|mts)$/.test(name) &&
      !/\.test(-support)?\.(ts|mts)$/.test(name) &&
      !name.endsWith('.d.ts')
    )
      out.push(p);
  }
  return out;
}

interface Site {
  file: string;
  line: number;
  reader: string;
  arg: string;
  declaration: boolean;
}
/** Every call or declaration of a reader with its stack argument (parenthesis-balanced, comments skipped). */
function sitesOf(file: string): Site[] {
  const src = readFileSync(file, 'utf8');
  const out: Site[] = [];
  const re = new RegExp(`\\b(${Object.keys(READERS).join('|')})\\s*\\(`, 'g');
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const lineText = src.slice(lineStart, m.index);
    if (/^\s*(\*|\/\/)/.test(lineText) || lineText.includes('//')) continue; // a comment
    const declaration = /\bfunction\s+$/.test(lineText);
    const args: string[] = [];
    let depth = 1;
    let start = re.lastIndex;
    let i = re.lastIndex;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i]!;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      if ((c === ',' && depth === 1) || depth === 0) {
        args.push(src.slice(start, i).trim());
        start = i + 1;
      }
    }
    const idx = READERS[m[1]!]!;
    out.push({
      file: relative(SRC, file),
      line: src.slice(0, m.index).split('\n').length,
      reader: m[1]!,
      arg: args[idx] ?? '',
      declaration,
    });
  }
  return out;
}

const SITES = sources(SRC).flatMap(sitesOf);
const BB_ROUND_TRIP =
  /\/\s*\(?\s*(gs\.|gameState\.|state\.)?(bigBlind|bb)\b|\*\s*\(?\s*(gs\.|gameState\.|state\.)?(bigBlind|bb)\b|\b[A-Za-z_]*BB\b/;

describe('LAW: an ICM input is never rebuilt from big blinds', () => {
  it('every prize-pressure reader declares its stack as heroChips', () => {
    for (const reader of Object.keys(READERS)) {
      const decl = SITES.filter((s) => s.declaration && s.reader === reader);
      expect(decl.length, reader).toBe(1);
      expect(
        decl[0]!.arg.split(':')[0]!.trim(),
        `${reader} at ${decl[0]!.file}:${decl[0]!.line}`
      ).toBe('heroChips');
    }
  });

  it('no call passes a stack divided or multiplied by a big blind, or a depth in big blinds', () => {
    const calls = SITES.filter((s) => !s.declaration);
    const bad = calls
      .filter((s) => BB_ROUND_TRIP.test(s.arg))
      .map((s) => `${s.file}:${s.line} ${s.reader}(.., ${s.arg}, ..)`);
    expect(bad).toEqual([]);
  });

  it('the scan finds the call sites of the prize-pressure path', () => {
    const calls = SITES.filter((s) => !s.declaration);
    for (const reader of Object.keys(READERS))
      expect(calls.filter((s) => s.reader === reader).length, reader).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThanOrEqual(30);
  });
});

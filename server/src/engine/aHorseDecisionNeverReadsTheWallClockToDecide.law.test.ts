/**
 * LAW (determ21, PLO lead-21, 2026-12-17): no Horse decision path reads wall-clock time to decide what to do, except
 * the reads named, with why, in horseDecisionWallClockUses.json.
 *
 * Why: the tournament utility arbiter stopped on 4 ms of wall clock, so the same node got a different action
 * depending on machine load (5% of evaluations stopped on quiet days, 23-31% at the 4-worker evening peak), and
 * nothing in the repository listed where a decision module reads the clock. Root cause:
 * docs/horse-root-causes.d/a-horse-decision-read-the-wall-clock-to-decide.md.
 *
 * What it checks: every non-comment line of every Horse decision module (HORSE_REFERENCE_DECISION_SOURCE_FILES, which
 * grows with every new decision import and declared option, plus HorseLogic.ts) that reads performance.now,
 * Date.now, process.hrtime or new Date() is listed in the JSON with its exact count and a use (measure,
 * clock_of_record, deciding) and a reason; a listed read that no longer exists fails too (the list is exact). The
 * deciding list may only shrink: a new deciding read is fixed, not listed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HORSE_REFERENCE_DECISION_SOURCE_FILES } from './HorseReferenceDecisionSources.js';
import {
  HORSE_MOOD_TEST_CLOCK_KEY,
  horseMoodDecisionTimeMs,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { vi } from 'vitest';

const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLOCK = /performance\.now|Date\.now|process\.hrtime|new Date\(\)/;
/** The deciding reads: 7 on 2026-12-17 (determ21); 5 on 2026-12-20 (slow24: the Phase 13 tournament 4 ms clock and its
 *  start were mislabelled deciding; a shadow receipt is the only one that reaches them, see
 *  aTournamentPhase13ClockNeverDecides.law.test.ts). May only shrink. */
const DECIDING_MAX = 5;

interface Use {
  file: string;
  line: string;
  count: number;
  use: 'measure' | 'clock_of_record' | 'deciding';
  reason: string;
}
const listed = (
  JSON.parse(
    readFileSync(join(serverRoot, 'src/engine/horseDecisionWallClockUses.json'), 'utf8')
  ) as { uses: Use[] }
).uses;

function scan(): Map<string, number> {
  const files = [...new Set([...HORSE_REFERENCE_DECISION_SOURCE_FILES, 'src/engine/HorseLogic.ts'])]
    .filter((f) => /\.(ts|mts)$/.test(f))
    .sort();
  const found = new Map<string, number>();
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(join(serverRoot, f), 'utf8');
    } catch {
      continue; // a generated or optional source absent from this tree is not a clock read
    }
    for (const raw of text.split('\n')) {
      const t = raw.trim();
      if (!CLOCK.test(t) || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
      const k = `${f}|${t}`;
      found.set(k, (found.get(k) ?? 0) + 1);
    }
  }
  return found;
}

describe('a Horse decision never reads the wall clock to decide, except where named', () => {
  const found = scan();
  const byKey = new Map(listed.map((u) => [`${u.file}|${u.line}`, u]));

  it('the scan is not vacuous', () => {
    expect(found.size).toBeGreaterThan(50);
  });

  it('every clock read in a decision module is listed with its exact count', () => {
    const missing = [...found]
      .filter(([k, n]) => byKey.get(k)?.count !== n)
      .map(([k, n]) => `${n}x ${k}`);
    expect(missing).toEqual([]);
  });

  it('every listed read still exists (the list is exact)', () => {
    const stale = listed.map((u) => `${u.file}|${u.line}`).filter((k) => !found.has(k));
    expect(stale).toEqual([]);
  });

  it('every entry says what it is and why', () => {
    for (const u of listed) {
      expect(['measure', 'clock_of_record', 'deciding']).toContain(u.use);
      expect(u.reason.length).toBeGreaterThanOrEqual(u.use === 'deciding' ? 60 : 10);
    }
  });

  it('the deciding list may only shrink', () => {
    expect(listed.filter((u) => u.use === 'deciding').length).toBeLessThanOrEqual(DECIDING_MAX);
  });
});

describe("the hourly mood reads the decision's own time (determ21)", () => {
  const gs = {
    actionHistory: [{ timestamp: 1_700_000_000_000 }, { timestamp: 1_700_000_900_000 }],
  } as unknown as HorseGameStateV2;
  it('live: decisionTimeMs wins over everything, whatever the wall clock says (live play unchanged)', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = g[HORSE_MOOD_TEST_CLOCK_KEY];
    try {
      delete g[HORSE_MOOD_TEST_CLOCK_KEY];
      const spy = vi.spyOn(Date, 'now').mockReturnValue(5);
      expect(horseMoodDecisionTimeMs(gs, 1_800_000_000_000)).toBe(1_800_000_000_000);
      // a replay without decisionTimeMs: the hand's recorded time, never the replay machine's clock
      expect(horseMoodDecisionTimeMs(gs)).toBe(1_700_000_900_000);
      spy.mockReturnValue(9_999_999_999_999);
      expect(horseMoodDecisionTimeMs(gs)).toBe(1_700_000_900_000);
    } finally {
      // the wall clock is given back even when an expectation above fails
      vi.restoreAllMocks();
      if (saved !== undefined) g[HORSE_MOOD_TEST_CLOCK_KEY] = saved;
    }
  });
});

/** THE SHOWN RE-JAM RECORD'S BACKFILL (rejam38): additive, once per profile, never past its cutoff. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addShownJamBackfillRows,
  fillShownJams,
  type ShownJamBackfillTotals,
} from './ShownJamBackfill.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
} from './OpponentHudProfile.js';
import { SHOWN_JAM_FIELDS } from './ShownJamRecord.js';
import { SJ_T0, SJ_U, jamHand } from './ShownJamRecord.test-support.js';

const totals = (): ShownJamBackfillTotals => ({
  hands: 0,
  tournamentHands: 0,
  handsStatingAllInOrFold: 0,
  handsWithShownJam: 0,
  events: 0,
});
const page = [1, 2, 3, 4].map((id) =>
  jamHand({ id, page: true, shown: id === 3 ? null : ['7h', '2c'] })
);

describe('the shown re-jam backfill', () => {
  it('adds what the live writer would have counted for the same hands, and nothing at or after the cutoff', () => {
    const adds = new Map<string, number[]>();
    const t = totals();
    const seen = new Set<string>();
    addShownJamBackfillRows(adds, t, seen, page, SJ_T0 + 4000);
    addShownJamBackfillRows(adds, t, seen, page, SJ_T0 + 4000); // a page read twice counts once
    expect(t).toEqual({
      hands: 3,
      tournamentHands: 3,
      handsStatingAllInOrFold: 3,
      handsWithShownJam: 2,
      events: 2,
    });
    const live = emptyHudProfile(SJ_U(1), 'nlh');
    for (const h of page.slice(0, 3)) applyHudHand(live, handRecordFromRow(h) as HudHandRecord);
    expect(adds.get(SJ_U(1))).toEqual(live.sj);
    expect([...adds.keys()]).toEqual([SJ_U(1)]);
  });
  it('a page that does not say All-In-Or-Fold adds nothing and the plan can tell', () => {
    const adds = new Map<string, number[]>();
    const t = totals();
    addShownJamBackfillRows(
      adds,
      t,
      new Set(),
      [jamHand({ aof: 'absent', page: true })],
      SJ_T0 + 9e6
    );
    expect(t).toMatchObject({ tournamentHands: 1, handsStatingAllInOrFold: 0, events: 0 });
    expect(adds.size).toBe(0);
  });
  it('fills a profile once, touches no other field, and refuses a shape it does not know', () => {
    const add = new Array<number>(SHOWN_JAM_FIELDS).fill(0);
    add[5] = 2;
    const stored = {
      v: 1,
      user: SJ_U(1),
      hands: 400,
      life: { 'pf.vpip': [400, 100] },
      later: { kept: true },
    };
    const before = JSON.stringify(stored);
    const out = fillShownJams(stored, add, SJ_T0);
    expect(JSON.stringify(stored)).toBe(before);
    if (!('profile' in out)) throw new Error('refused');
    const { sj, sjFill, ...rest } = out.profile;
    expect(JSON.stringify(rest)).toBe(before);
    expect(sj).toEqual(add);
    expect(sjFill).toEqual({ before: SJ_T0, n: 2 });
    // onto the engine's own counts: a sum
    const second = fillShownJams({ ...stored, sj: add.map((x) => x + 1) }, add, SJ_T0);
    expect('profile' in second && (second.profile.sj as number[])[5]).toBe(5);
    expect(fillShownJams(out.profile, add, SJ_T0)).toEqual({ refused: 'already_filled' });
    expect(fillShownJams({ ...stored, sj: { v: 2 } }, add, SJ_T0)).toEqual({
      refused: 'unknown_shape',
    });
    expect(fillShownJams(stored, [1, 2], SJ_T0)).toEqual({ refused: 'bad_addition' });
    expect(fillShownJams(stored, new Array(SHOWN_JAM_FIELDS).fill(0), SJ_T0)).toEqual({
      refused: 'nothing',
    });
  });
  it('the script refuses an unknown argument and a missing cutoff before it opens any connection', () => {
    const script = fileURLToPath(
      new URL('../../../scripts/shown-jam-backfill.ts', import.meta.url)
    );
    const run = (args: string[]) => {
      try {
        execFileSync(process.execPath, ['--import', 'tsx', script, ...args], {
          stdio: 'pipe',
          env: { PATH: process.env.PATH ?? '' },
        });
        return 0;
      } catch (e) {
        return (e as { status?: number }).status ?? -1;
      }
    };
    expect(run(['--plan', '--force'])).toBe(2);
    expect(run(['--plan'])).toBe(2);
    expect(run(['--plan', '--apply', '--before', '2026-12-01T00:00:00Z'])).toBe(2);
  });
});

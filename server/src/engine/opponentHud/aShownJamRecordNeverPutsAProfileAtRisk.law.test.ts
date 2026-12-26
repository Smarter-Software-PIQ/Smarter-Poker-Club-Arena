/**
 * LAW (rejam38, 2026-12-25): THE SHOWN RE-JAM RECORD NEVER PUTS A LIFETIME PROFILE AT RISK.
 *
 * Root cause it guards, docs/horse-root-causes.d/a-players-own-shown-re-jams-were-kept-nowhere.md: the record is a new
 * field of the lifetime profile, the one store that holds every opponent's history. The profile's other integer
 * counters (xc) could not hold it: validHudProfile refuses a profile with an exact-counter key it does not know, and
 * the store then reads that player as EMPTY, so an engine one release behind (the Backup Engine, a rollback) would
 * have lost every profile the new engine counted into. So the record is a top-level optional field that:
 *  (a) an engine that does not know it loads, counts hands into and saves, carrying the field through unchanged, and
 *      never reads the player as empty because of it (the real store, here on this tree; on the previous release's
 *      tree by scripts/ops/hud-profile-field-previous-release-proof.sh);
 *  (b) never enters the hand digest (the nightly verification's day sums) and never fails validHudProfile;
 *  (c) absent, leaves a profile exactly what it was: a hand that adds no shown re-jam writes no field, and every other
 *      part of a profile is the same with and without the record;
 *  (d) reaches a Horse decision through ONE door only: the default-OFF option
 *      holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, at its own node (source law: the files that name the
 *      record are listed, and HorseLogic reads the decision's copy in one function behind the option's `=== true`);
 *  (g) is kept by one rule for every player, from shown jams only, as integer counts (no card).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyHudHand,
  cloneHudProfile,
  emptyHudProfile,
  handRecordFromRow,
  hudHandDigest,
  validHudProfile,
  type HudHandRecord,
  type OpponentHudProfile,
} from './OpponentHudProfile.js';
import { SHOWN_JAM_FIELDS, shownJamIndex, validShownJams } from './ShownJamRecord.js';
import { SJ_U, jamHand, type JamHandOptions } from './ShownJamRecord.test-support.js';

const recOf = (o: JamHandOptions): HudHandRecord => {
  const r = handRecordFromRow(jamHand(o));
  if (typeof r === 'string') throw new Error(`refused: ${r}`);
  return r;
};
const build = (user: string, hands: JamHandOptions[]): OpponentHudProfile => {
  const p = emptyHudProfile(user, 'nlh');
  for (const h of hands) applyHudHand(p, recOf(h));
  return p;
};
const HANDS: JamHandOptions[] = [
  { id: 1, shown: ['7h', '2c'] },
  { id: 2, shown: ['Ah', 'As'], jamTotal: 900 },
  { id: 3, shown: null },
  { id: 4, called: false },
  { id: 5, shown: ['9h', '8h'], jamTotal: 5000 },
  { id: 6, tournament: false, shown: ['7h', '2c'] },
  { id: 7, aof: true, shown: ['7h', '2c'] },
];

describe('the shown re-jam record in the lifetime profile', () => {
  it('counts each shown re-jam once, whatever order the hands arrive in, and a repeated hand never twice', () => {
    const p = build(SJ_U(1), HANDS);
    expect(validShownJams(p.sj)).toBe(true);
    const sj = p.sj as number[];
    expect(sj.reduce((a, b) => a + b, 0)).toBe(3);
    expect(sj[shownJamIndex(0, 1, 2)]).toBe(1); // 72o at 15 bb
    expect(sj[shownJamIndex(0, 0, 0)]).toBe(1); // AA at 9 bb
    expect(
      sj.slice(shownJamIndex(0, 2, 0), shownJamIndex(0, 2, 0) + 3).reduce((a, b) => a + b, 0)
    ).toBe(1);
    const again = build(SJ_U(1), [...HANDS].reverse());
    expect(again.sj).toEqual(p.sj);
    for (const h of HANDS) expect(applyHudHand(p, recOf(h))).toBe('duplicate');
    expect(p.sj).toEqual(again.sj);
    // the caller of those jams showed too, and is not a jammer: no record
    expect(build(SJ_U(3), HANDS).sj).toBeUndefined();
  });

  it('(c) a hand with no shown re-jam writes no field, and the rest of a profile is the same with and without the record', () => {
    const none = build(SJ_U(1), [
      { id: 3, shown: null },
      { id: 4, called: false },
      { id: 6, tournament: false },
    ]);
    expect(Object.hasOwn(none, 'sj')).toBe(false);
    for (const h of HANDS.filter((x) => x.tournament === false))
      expect(recOf(h).sj).toBeUndefined();
    // the same hands with the reveal withheld: every other field of the profile is byte-identical
    const withRecord = build(SJ_U(1), HANDS);
    const without = emptyHudProfile(SJ_U(1), 'nlh');
    for (const h of HANDS) {
      const rec = { ...recOf(h) };
      delete rec.sj;
      applyHudHand(without, rec);
    }
    expect(Object.hasOwn(without, 'sj')).toBe(false);
    const rest = cloneHudProfile(withRecord) as unknown as Record<string, unknown>;
    delete rest.sj;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(without));
  });

  it('(b) it never enters the hand digest, and no value of it fails validHudProfile', () => {
    for (const h of HANDS) {
      const rec = recOf(h);
      const bare = { ...rec };
      delete bare.sj;
      for (const u of [SJ_U(1), SJ_U(2), SJ_U(3)])
        expect(hudHandDigest(u, rec)).toBe(hudHandDigest(u, bare));
    }
    const p = build(SJ_U(1), HANDS);
    const sums = JSON.stringify([p.dsum, p.days, p.hands]);
    for (const v of [
      p.sj,
      [1, 2, 3],
      { v: 2 },
      'x',
      null,
      7,
      new Array(SHOWN_JAM_FIELDS).fill(-1),
    ]) {
      const q = { ...cloneHudProfile(p), sj: v };
      expect(validHudProfile(q)).toBe(true);
      expect(validHudProfile(JSON.parse(JSON.stringify(q)))).toBe(true);
    }
    expect(JSON.stringify([p.dsum, p.days, p.hands])).toBe(sums);
  });

  it('(a) a stored value this engine does not recognise is never counted into, replaced or dropped', () => {
    for (const v of [[1, 2, 3], { v: 2, counts: { a: 1 } }, 'later', new Array(24).fill(1)]) {
      const p = emptyHudProfile(SJ_U(1), 'nlh');
      p.sj = JSON.parse(JSON.stringify(v));
      for (const h of HANDS) applyHudHand(p, recOf(h));
      expect(p.hands).toBe(HANDS.length);
      expect(p.sj).toEqual(v);
      expect(cloneHudProfile(p).sj).toEqual(v);
      expect(structuredClone(p).sj).toEqual(v);
    }
  });

  it('(a) the REAL store loads a profile carrying the field, counts a hand into it and saves the field unchanged', async () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    // the probe lives with the lane scripts (it also runs against another release's tree): loaded by path
    const probe = new URL(
      '../../../scripts/shown-jam-tiers/unknown-field-probe.mts',
      import.meta.url
    ).href;
    const { probeUnknownProfileField } = (await import(/* @vite-ignore */ probe)) as {
      probeUnknownProfileField: (
        treeRoot: string,
        field?: string
      ) => Promise<
        {
          field: string;
          loadedHands: number;
          savedHands: number;
          preserved: boolean;
          ok: boolean;
        }[]
      >;
    };
    const res = await probeUnknownProfileField(root);
    expect(res.length).toBeGreaterThanOrEqual(4);
    for (const r of res)
      expect(r, r.field).toMatchObject({
        loadedHands: 25,
        savedHands: 26,
        preserved: true,
        ok: true,
      });
    // the probe is not vacuous: a field the store dropped would fail it
    expect((await probeUnknownProfileField(root, 'sj')).every((r) => r.ok)).toBe(true);
  });
});

describe('the shown re-jam record has one reader (source law)', () => {
  const SRC = fileURLToPath(new URL('../../', import.meta.url));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) {
        if (f !== 'node_modules') walk(p);
      } else if (/\.(ts|mts)$/.test(f) && !/\.test\.ts$|\.test-support\.ts$/.test(f)) files.push(p);
    }
  };
  walk(SRC);
  it('(d) only the declared option reads it: the record reaches a decision through ONE door, at that option`s node', () => {
    const naming = files.filter((p) =>
      /ShownJam|shownJam|SHOWN_JAM|STRONGEST_FIRST/.test(readFileSync(p, 'utf8'))
    );
    const allowed = [
      // the record: writer, tier order, backfill, and the profile that holds it
      'engine/opponentHud/ShownJamBackfill.ts',
      'engine/opponentHud/ShownJamRecord.ts',
      'engine/opponentHud/ShownJamStrengthOrder.ts',
      'engine/opponentHud/OpponentHudProfile.ts',
      // the one reader, holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams (default OFF): the store puts the
      // one all-in opponent's counts into the request at the option's node, the worker installs them for that
      // decision, the option's step prices on them
      'services/OpponentHudStore.ts',
      'engine/ServerTableEngineTurns.ts',
      'engine/horseDecision/protocol.ts',
      'engine/horseDecision/workerRuntime.ts',
      'engine/opponentHud/ShownJamDecision.ts',
      'engine/HorseHoldemTournamentJammersShownJams.ts',
      'engine/HorseLogic.ts',
      // the option's own name (its HorseDecideOpts field)
      'engine/horseOptions/declared/holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams.opts.ts',
    ];
    expect(naming.map((p) => p.slice(SRC.length)).sort()).toEqual(allowed.sort());
    // the profile's field itself is read by the profile writer, the backfill and the store's one snapshot function
    const readers = files
      .filter((p) => /\.sj\b/.test(readFileSync(p, 'utf8')))
      .map((p) => p.slice(SRC.length));
    expect(readers.sort()).toEqual([
      'engine/opponentHud/OpponentHudProfile.ts',
      'engine/opponentHud/ShownJamBackfill.ts',
      'services/OpponentHudStore.ts',
    ]);
    // HorseLogic reads the decision's copy in exactly one function, which returns its input unless the option is true
    const logic = readFileSync(join(SRC, 'engine/HorseLogic.ts'), 'utf8');
    expect(logic.split('decisionShownJamsOf(').length - 1).toBe(1);
    const at = logic.indexOf('function holdemJammersShownJamsReference(');
    const body = logic.slice(at, logic.indexOf('\nfunction ', at + 10));
    expect(body).toContain('decisionShownJamsOf(');
    expect(body).toMatch(
      /if \(opts\.holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams !== true\) return decision;/
    );
    expect(body.indexOf('!== true) return decision;')).toBeLessThan(
      body.indexOf('decisionShownJamsOf(')
    );
  });
  it('(b) the digest and the profile check do not name the field', () => {
    const src = readFileSync(join(SRC, 'engine/opponentHud/OpponentHudProfile.ts'), 'utf8');
    const body = (name: string) => {
      const at = src.indexOf(`export function ${name}(`);
      expect(at).toBeGreaterThan(0);
      const end = src.indexOf('\nexport function ', at + 10);
      return src.slice(at, end < 0 ? undefined : end);
    };
    expect(body('hudHandDigest')).not.toMatch(/\bsj\b|shownJam/i);
    expect(body('validHudProfile')).not.toMatch(/\bsj\b|shownJam/i);
  });
});

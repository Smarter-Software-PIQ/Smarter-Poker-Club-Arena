/** THE SHOWN RE-JAM RECORD (rejam38, 2026-12-25): what one hand adds, and what it never adds. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS,
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_VERSION,
} from '../HorseHoldemTournamentJamByRole.data.js';
import { NASH_PUSH_FOLD_V2 } from '../HorseNashPushFoldV2.data.js';
import {
  SHOWN_JAM_BANDS,
  SHOWN_JAM_FIELDS,
  SHOWN_JAM_ROLES,
  SHOWN_JAM_TABLE_VERSION,
  SHOWN_JAM_TIERS,
  addShownJam,
  publicJamsOfHand,
  shownJamBandOf,
  shownJamCellsOfHand,
  shownJamIndex,
  validShownJams,
} from './ShownJamRecord.js';
import {
  HOLDEM_CLASSES_STRONGEST_FIRST,
  HOLDEM_CLASSES_TABLE_ORDER,
} from './ShownJamStrengthOrder.js';
import { SJ_U, jamHand } from './ShownJamRecord.test-support.js';

const cls = (name: string) => NASH_PUSH_FOLD_V2.classes.indexOf(name);
const tierOf = (cell: string, name: string) => Number(SHOWN_JAM_TIERS[cell]!.tiers[cls(name)]);

describe('the shown re-jam record: one hand', () => {
  it('a shown re-jam over one raise adds one count in [role][depth band][tier]; the record is 18 integers', () => {
    expect(SHOWN_JAM_FIELDS).toBe(18);
    const cells = shownJamCellsOfHand(jamHand({ shown: ['7h', '2c'] }));
    // 1,500 against 3,000 at a big blind of 100: 15 big blinds, the middle band
    expect(cells).toEqual({ [SJ_U(1)]: shownJamIndex(0, 1, tierOf('rejam|1', '72o')) });
    expect(tierOf('rejam|1', '72o')).toBe(2);
    expect(tierOf('rejam|1', 'AA')).toBe(0);
    expect(shownJamCellsOfHand(jamHand({ shown: ['Ah', 'As'] }))).toEqual({
      [SJ_U(1)]: shownJamIndex(0, 1, 0),
    });
  });
  it('a jam over a 3-bet is the other role; the depth is the smaller of his total and the largest live opponent', () => {
    const cells = shownJamCellsOfHand(jamHand({ over3: true, shown: ['Kh', 'Ks'] }));
    expect(cells).toEqual({ [SJ_U(3)]: shownJamIndex(1, 2, tierOf('over3|2', 'KK')) });
    expect(publicJamsOfHand(jamHand({ jamTotal: 900 }))![0]).toMatchObject({ role: 0, band: 0 });
    expect(publicJamsOfHand(jamHand({ jamTotal: 5000 }))![0]).toMatchObject({
      band: 2,
      depthBB: 30,
    });
    expect([10, 10.01, 15, 15.01].map(shownJamBandOf)).toEqual([0, 1, 1, 2]);
  });
  it('the hands page row (the actor`s own seat row only) gives the same cell as the full row', () => {
    for (const o of [{}, { over3: true }, { jamTotal: 900 }, { jamTotal: 5000 }])
      expect(shownJamCellsOfHand(jamHand({ ...o, page: true }))).toEqual(
        shownJamCellsOfHand(jamHand(o))
      );
  });
  it('nothing is added unless the jam was SHOWN: mucked, uncalled, or no reveal', () => {
    expect(shownJamCellsOfHand(jamHand({ shown: null }))).toBeNull();
    expect(shownJamCellsOfHand(jamHand({ called: false }))).toBeNull();
    const noReveal = { ...jamHand(), hole_cards: null };
    expect(shownJamCellsOfHand(noReveal)).toBeNull();
    // a reveal without an unmucked showdown entry is not a reveal
    const listedMucked = jamHand();
    for (const e of listedMucked.showdown as { user_id: string; mucked: boolean }[])
      if (e.user_id === SJ_U(1)) e.mucked = true;
    expect(shownJamCellsOfHand(listedMucked)).toBeNull();
    // the dealt roster's cards are never a reveal
    const dealt = jamHand({ shown: null }) as Record<string, unknown>;
    dealt.players = (dealt.players as object[]).map((p) => ({ ...p, cards: ['7h', '2c'] }));
    expect(shownJamCellsOfHand(dealt)).toBeNull();
  });
  it('out of scope: cash, another game, a bomb pot, an All-In-Or-Fold hand, a hand that does not say', () => {
    expect(shownJamCellsOfHand(jamHand({ tournament: false }))).toBeNull();
    expect(shownJamCellsOfHand(jamHand({ variant: 'plo4' }))).toBeNull();
    expect(shownJamCellsOfHand(jamHand({ bombPot: true }))).toBeNull();
    expect(shownJamCellsOfHand(jamHand({ aof: true }))).toBeNull();
    expect(shownJamCellsOfHand(jamHand({ aof: 'absent' }))).toBeNull();
    expect(shownJamCellsOfHand(null)).toBeNull();
    expect(shownJamCellsOfHand({ game_variant: 'nlh', tournament_id: 'x', actions: 7 })).toBeNull();
  });
  it('a first-in jam, and a call that is all in, are not re-jams', () => {
    const open = jamHand();
    // drop seat 3's open: seat 1's all-in is then the first raise
    open.actions = open.actions.filter((a) => !(a.seat === 3 && a.action === 'raise'));
    expect(publicJamsOfHand(open)).toEqual([]);
    // a shorter stack calling all in for less than the bet is not a raise
    const short = jamHand({ jamTotal: 200 });
    expect(publicJamsOfHand(short)).toEqual([]);
  });
});

describe('the shown re-jam record: the stored value', () => {
  it('its copy of the class order is the stored tables` own', () => {
    expect(HOLDEM_CLASSES_TABLE_ORDER).toEqual(NASH_PUSH_FOLD_V2.classes);
    expect([...HOLDEM_CLASSES_STRONGEST_FIRST].sort()).toEqual(
      [...NASH_PUSH_FOLD_V2.classes].sort()
    );
    expect(HOLDEM_CLASSES_STRONGEST_FIRST.slice(0, 3)).toEqual(['AA', 'KK', 'QQ']);
  });
  it('sums are order free; an absent record starts at zeros; another shape is left untouched', () => {
    const cellsA = [0, 5, 5, 17, 9];
    let a: unknown;
    for (const c of cellsA) a = addShownJam(a, c);
    let b: unknown;
    for (const c of [...cellsA].reverse()) b = addShownJam(b, c);
    expect(a).toEqual(b);
    expect(validShownJams(a)).toBe(true);
    expect((a as number[]).reduce((x, y) => x + y, 0)).toBe(5);
    for (const other of [[1, 2, 3], { v: 2 }, 'x', null, new Array(18).fill(0.5)]) {
      const before = JSON.stringify(other);
      expect(addShownJam(other, 3)).toBe(other);
      expect(JSON.stringify(other)).toBe(before);
      expect(validShownJams(other)).toBe(false);
    }
    expect(addShownJam(undefined, 99)).toBeUndefined();
  });
  it('the tiers are the stored jam table cut in thirds of its own mass, pinned to that table`s version', () => {
    // a refit of the jam table moves the thirds: the stored counts would mean something else. Move this pin and
    // SHOWN_JAM_TABLE_VERSION together, on purpose, with the stored records rebuilt or versioned.
    expect(HOLDEM_TOURNAMENT_JAM_BY_ROLE_VERSION).toBe(SHOWN_JAM_TABLE_VERSION);
    expect(Object.keys(SHOWN_JAM_TIERS).sort()).toEqual(
      ['over3|0', 'over3|1', 'over3|2', 'rejam|0', 'rejam|1', 'rejam|2'].sort()
    );
    expect(
      Object.fromEntries(
        Object.entries(SHOWN_JAM_TIERS).map(([k, v]) => [
          k,
          v.mass.map((x) => Number(x.toFixed(4))),
        ])
      )
    ).toEqual({
      'rejam|0': [0.3567, 0.321, 0.3222],
      'rejam|1': [0.3204, 0.3361, 0.3435],
      'rejam|2': [0.3187, 0.3387, 0.3426],
      'over3|0': [0.3268, 0.3858, 0.2874],
      'over3|1': [0.3087, 0.3177, 0.3736],
      'over3|2': [0.3458, 0.3264, 0.3278],
    });
    for (let r = 0; r < SHOWN_JAM_ROLES.length; r++)
      for (let b = 0; b < SHOWN_JAM_BANDS; b++) {
        const key = `${SHOWN_JAM_ROLES[r]}|${b}`;
        const t = SHOWN_JAM_TIERS[key]!;
        const cell =
          HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[key] ??
          HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[SHOWN_JAM_ROLES[r]!]!;
        expect(t.tiers).toMatch(/^[012]{169}$/);
        const mass = [0, 0, 0];
        for (let c = 0; c < 169; c++) mass[Number(t.tiers[c])]! += cell.shares[c]!;
        for (let i = 0; i < 3; i++) {
          expect(mass[i]!).toBeCloseTo(t.mass[i]!, 5);
          // thirds, as near as whole classes allow
          expect(mass[i]!).toBeGreaterThan(0.25);
          expect(mass[i]!).toBeLessThan(0.42);
        }
      }
  });
});

describe('the shown re-jam record: what it may read (source law)', () => {
  const src = readFileSync(fileURLToPath(new URL('./ShownJamRecord.ts', import.meta.url)), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  it('its one card input is the showdown reveal; it never reads a dealt roster`s cards or the stored holdings itself', () => {
    expect(code).toContain('showdownRevealOf(row)');
    expect(code).not.toMatch(/hole_cards|showdown_reveal|\.cards\b|holeCards/);
  });
  it('nothing in it says who is a person, a Horse, new or how old an account is', () => {
    expect(code).not.toMatch(
      /is_?horse|isHuman|is_?bot|created_at|account|signup|profiles?\b|username/i
    );
  });
  it('only the cell index leaves it: no card and no class in what it returns', () => {
    const cells = shownJamCellsOfHand(jamHand({ shown: ['7h', '2c'] }))!;
    for (const v of Object.values(cells)) expect(Number.isInteger(v)).toBe(true);
    expect(JSON.stringify(cells)).not.toMatch(/7h|2c|72o|hearts|clubs/);
  });
});

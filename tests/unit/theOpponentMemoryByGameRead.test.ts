/**
 * LAW: the per-game read of a Horse's opponent memory (scripts/ops/horse-opponent-memory-by-game.mjs) goes red when
 * the memory stops working in ONE game, whatever the rest of the floor reads (PLO lead-25 worker memory27,
 * 2026-12-23; owner order of that day: make sure the Horses' memory works in Hold'em cash, tournaments, PLO4, PLO5
 * and PLO6).
 *
 * Why: the continuity read judges the floor in one figure. On Dec 23 PLO5 and PLO6 together were 10,344 of 382,972
 * decisions of a boot (2.7%): a PLO5 that held nothing on anybody would have moved the floor's empty-view share by
 * about one point, under no limit (docs/horse-root-causes.d/the-memory-read-called-two-overlapping-hands-a-lost-memory.md).
 * Pinned:
 *   A  each check's verdict and exit code on its own, per game: empty reads (cash and tournament limits apart), no
 *      resident view, no count stored, nothing held, no platform record, and thin against the platform only when a
 *      limit is asked for; a game under --min decisions never changes the verdict;
 *   B  the production counts of the Dec 23 4:00-10:00 PM Central boot read PASS with PLO6's missing lifetime profile
 *      named KNOWN GAP, and the same boot with PLO5 holding nothing reads ACT although the floor's share barely moves;
 *   C  the SQL is one read-only SELECT of the decision records, and of how many lifetime profiles each game family
 *      has stored, that returns counts per game (no hand, seat, player or card), and the games whose lifetime
 *      profile is a known gap until its first stored row are exactly the store-only families of its source;
 *   D  (plo6mem31, 2026-12-25) PLO6 is a KNOWN GAP only while the database holds no PLO6 profile: from the first
 *      stored row a PLO6 boot whose decisions store no `kh` reads ACT, and a PLO6 boot that stores it reads PASS.
 *      On the script before this change PLO6 was a known gap for ever, so a PLO6 store that stopped writing `kh`
 *      could never go red.
 *   E  (2026-12-25, memfix34) a decision with no count, or with a live seat left out of the count, is ACT at ANY
 *      number, in each game on its own, PLO6 and a game under --min included: Dec 23 as it was stored (13 Hold'em
 *      tournament decisions with no count, under the old 1% limit for five days) reads ACT, and so does the boot of
 *      Dec 24 10 PM (docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
// a plain .mjs ops script with no type declarations: loaded through a path the type checker does not follow
const SCRIPT: string = '../../scripts/ops/horse-opponent-memory-by-game.mjs';
type Game = {
  name: string;
  game: string;
  state: string;
  checks: Array<{ id: string; state: string }>;
};
type Judged = { verdict: string; exit: number; games: Game[] };
type Row = Record<string, string | number | boolean>;
const {
  buildSql,
  judge,
  formatText,
  runCli,
  NAMED_GAMES,
  LIFETIME_PROFILE_ONCE_STORED,
  EMPTY_READ_LIMITS,
  NO_VIEW_LIMITS,
} = (await import(SCRIPT)) as {
  buildSql: (sinceMs: number, untilMs: number) => string;
  judge: (rows: unknown, o?: { min?: number; maxThin?: number | null }) => Judged;
  formatText: (j: Judged, w: { sinceMs: number; untilMs: number }) => string;
  runCli: (
    argv: string[],
    deps?: {
      stdout?: (s: string) => void;
      stderr?: (s: string) => void;
      now?: () => number;
      query?: (sql: string) => unknown;
    }
  ) => Promise<number>;
  NAMED_GAMES: string[];
  LIFETIME_PROFILE_ONCE_STORED: string[];
  EMPTY_READ_LIMITS: Record<'cash' | 'tournament', { watch: number; act: number }>;
  NO_VIEW_LIMITS: { watch: number; act: number };
};

/** The stored counts of the boot of Dec 23 2026 4:00 PM Central (22:00:30Z), its six hours, every hand. */
const DEC23: Row[] = [
  {
    game: 'nlh',
    tournament: false,
    decisions: 48838,
    with_opponent: 48838,
    empty_read: 427,
    no_view: 11,
    pending: 858,
    no_count: 0,
    no_platform: 0,
    reads: 142333,
    thin_reads: 61529,
    held_p25: 4,
    held_p50: 12,
    held_p75: 27,
  },
  {
    game: 'nlh',
    tournament: true,
    decisions: 268298,
    with_opponent: 268285,
    empty_read: 10393,
    no_view: 1661,
    pending: 20117,
    no_count: 13,
    no_platform: 0,
    reads: 1010647,
    thin_reads: 607494,
    held_p25: 2,
    held_p50: 7,
    held_p75: 15,
  },
  {
    game: 'plo4',
    tournament: false,
    decisions: 49174,
    with_opponent: 49174,
    empty_read: 351,
    no_view: 27,
    pending: 456,
    no_count: 0,
    no_platform: 0,
    reads: 127327,
    thin_reads: 49587,
    held_p25: 5,
    held_p50: 14,
    held_p75: 30,
  },
  {
    game: 'plo4',
    tournament: true,
    decisions: 6318,
    with_opponent: 6318,
    empty_read: 360,
    no_view: 54,
    pending: 559,
    no_count: 0,
    no_platform: 0,
    reads: 20609,
    thin_reads: 15203,
    held_p25: 1,
    held_p50: 4,
    held_p75: 9,
  },
  {
    game: 'plo5',
    tournament: false,
    decisions: 4196,
    with_opponent: 4196,
    empty_read: 25,
    no_view: 0,
    pending: 92,
    no_count: 0,
    no_platform: 0,
    reads: 11033,
    thin_reads: 2705,
    held_p25: 9,
    held_p50: 25,
    held_p75: 51,
  },
  {
    game: 'plo5',
    tournament: true,
    decisions: 836,
    with_opponent: 836,
    empty_read: 15,
    no_view: 0,
    pending: 25,
    no_count: 0,
    no_platform: 0,
    reads: 958,
    thin_reads: 469,
    held_p25: 5,
    held_p50: 10,
    held_p75: 16,
  },
  {
    game: 'plo6',
    tournament: false,
    decisions: 5049,
    with_opponent: 5049,
    empty_read: 37,
    no_view: 0,
    pending: 107,
    no_count: 0,
    no_platform: 5049,
    reads: 13021,
    thin_reads: 0,
    held_p25: 8,
    held_p50: 18,
    held_p75: 37,
  },
  {
    game: 'plo6',
    tournament: true,
    decisions: 263,
    with_opponent: 263,
    empty_read: 4,
    no_view: 0,
    pending: 5,
    no_count: 0,
    no_platform: 263,
    reads: 299,
    thin_reads: 0,
    held_p25: 6,
    held_p50: 13,
    held_p75: 19,
  },
];
/** Dec 23 as it reads from a release that counts every dealt opponent: the 13 decisions with no count are counted. */
const DEC23_COUNTED: Row[] = DEC23.map((r) => ({ ...r, no_count: 0 }));
const game = (j: Judged, name: string) => j.games.find((g) => g.name === name)!;
const check = (j: Judged, name: string, id: string) =>
  game(j, name).checks.find((k) => k.id === id)!.state;
const withRow = (name: [string, boolean], patch: Row): Row[] =>
  DEC23_COUNTED.map((r) =>
    r.game === name[0] && r.tournament === name[1] ? { ...r, ...patch } : r
  );

describe('the per-game read of a Horse`s opponent memory', () => {
  it('A: each check fails in its own game with its own exit code', () => {
    // empty reads: a cash game over 2% is WATCH and over 5% ACT; a tournament has its own, wider limits
    const cashWatch = judge(withRow(['plo4', false], { empty_read: 1500 }));
    expect(cashWatch).toMatchObject({ verdict: 'WATCH', exit: 10 });
    expect(check(cashWatch, 'plo4 cash', 'G1')).toBe('WATCH');
    expect(game(cashWatch, 'nlh cash').state).toBe('PASS');
    const cashAct = judge(withRow(['plo4', false], { empty_read: 2600 }));
    expect(cashAct).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(cashAct, 'plo4 cash', 'G1')).toBe('ACT');
    // 5.7% of a tournament's decisions is what Dec 23 measured: inside the tournament limit, over the cash one
    expect(360 / 6318).toBeGreaterThan(EMPTY_READ_LIMITS.cash.act);
    expect(360 / 6318).toBeLessThan(EMPTY_READ_LIMITS.tournament.watch);
    const trnWatch = judge(withRow(['nlh', true], { empty_read: 30000 }));
    expect(check(trnWatch, 'nlh tournament', 'G1')).toBe('WATCH');
    const trnAct = judge(withRow(['nlh', true], { empty_read: 50000 }));
    expect(trnAct).toMatchObject({ verdict: 'ACT', exit: 11 });
    // no resident view
    expect(1661 / 268298).toBeLessThan(NO_VIEW_LIMITS.watch);
    const noView = judge(withRow(['nlh', true], { no_view: 8000 }));
    expect(check(noView, 'nlh tournament', 'G2')).toBe('WATCH');
    expect(judge(withRow(['nlh', true], { no_view: 30000 }))).toMatchObject({
      verdict: 'ACT',
      exit: 11,
    });
    // the record itself: no count stored
    const noCount = judge(withRow(['plo5', false], { no_count: 100 }));
    expect(noCount).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(noCount, 'plo5 cash', 'G3')).toBe('ACT');
    // nothing held at the median
    const nothing = judge(withRow(['plo6', false], { held_p25: 0, held_p50: 0, held_p75: 1 }));
    expect(nothing).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(nothing, 'plo6 cash', 'G4')).toBe('ACT');
    // the platform record: missing in a game whose family has a lifetime profile
    const noPlatform = judge(withRow(['plo4', false], { no_platform: 49174 }));
    expect(noPlatform).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(noPlatform, 'plo4 cash', 'G5')).toBe('ACT');
    expect(check(judge(withRow(['plo4', false], { no_platform: 5000 })), 'plo4 cash', 'G5')).toBe(
      'WATCH'
    );
    // thin against the platform: reported, and judged only against a limit that is asked for
    expect(check(judge(DEC23_COUNTED), 'nlh tournament', 'G6')).toBe('REPORTED');
    const thin = judge(DEC23_COUNTED, { maxThin: 0.1 });
    expect(thin).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(thin, 'nlh tournament', 'G6')).toBe('ACT');
    // a game with no lifetime profile cannot be thin against a platform count it does not store: KNOWN GAP, never 0%
    expect(check(thin, 'plo6 cash', 'G6')).toBe('KNOWN GAP');
    expect(check(judge(DEC23_COUNTED), 'plo6 cash', 'G6')).toBe('KNOWN GAP');
    expect(check(judge(DEC23_COUNTED, { maxThin: 0.7 }), 'nlh tournament', 'G6')).toBe('PASS');
    // a game under --min decisions is TOO FEW and never changes the verdict, even holding nothing
    const few = judge(withRow(['plo6', true], { empty_read: 263, held_p50: 0 }));
    expect(game(few, 'plo6 tournament').state).toBe('TOO FEW');
    expect(few).toMatchObject({ verdict: 'PASS', exit: 0 });
    expect(judge(DEC23_COUNTED, { min: 1_000_000 })).toMatchObject({
      verdict: 'TOO FEW',
      exit: 14,
    });
    // a named game with no decision at all is listed, not left out
    const noPlo5 = judge(DEC23_COUNTED.filter((r) => r.game !== 'plo5'));
    expect(game(noPlo5, 'plo5 cash').state).toBe('TOO FEW');
    expect(judge([])).toMatchObject({ verdict: 'TOO FEW', exit: 14 });
  });

  it('B: Dec 23 reads PASS with the PLO6 gap named, and one game that holds nothing reads ACT', () => {
    const j = judge(DEC23_COUNTED);
    expect(j).toMatchObject({ verdict: 'PASS', exit: 0 });
    for (const name of [
      'nlh cash',
      'nlh tournament',
      'plo4 cash',
      'plo4 tournament',
      'plo5 cash',
      'plo5 tournament',
      'plo6 cash',
    ])
      expect(game(j, name).state).toBe('PASS');
    expect(check(j, 'plo6 cash', 'G5')).toBe('KNOWN GAP');
    const text = formatText(j, {
      sinceMs: Date.parse('2026-12-23T22:00:30Z'),
      untilMs: Date.parse('2026-12-24T04:00:30Z'),
    });
    expect(text).toContain('| plo6 cash | 5049 | 8 / 18 / 37 | 0.73% PASS |');
    expect(text).toContain('100.00% KNOWN GAP');
    expect(text).toContain(
      '100.00% KNOWN GAP | not measurable KNOWN GAP | not measurable KNOWN GAP |'
    );
    expect(text).toContain('60.11% REPORTED');
    expect(text).toContain('| plo6 tournament | 263 | | | | | | | | | TOO FEW |');
    expect(text.endsWith('VERDICT=PASS')).toBe(true);
    // PLO5 cash loses its memory: every read of it is empty. On the whole floor that is 4,171 more empty decisions
    // of 382,972 (3.0% to 4.1%): no floor-wide limit sees it. Here it is ACT.
    const floorEmpty = (rows: Row[]) =>
      rows.reduce((n, r) => n + Number(r.empty_read), 0) /
      rows.reduce((n, r) => n + Number(r.decisions), 0);
    const broken = withRow(['plo5', false], {
      empty_read: 4196,
      held_p25: 0,
      held_p50: 0,
      held_p75: 0,
    });
    expect(floorEmpty(DEC23_COUNTED)).toBeLessThan(0.031);
    expect(floorEmpty(broken)).toBeLessThan(0.042);
    const b = judge(broken);
    expect(b).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(b, 'plo5 cash', 'G1')).toBe('ACT');
    expect(check(b, 'plo5 cash', 'G4')).toBe('ACT');
    expect(formatText(b, { sinceMs: 0, untilMs: 1 })).toContain('ACT (G4: nothing held)');
  });

  it('C: one read-only SELECT of counts per game, and the lifetime-profile gap is read from its source', async () => {
    const sql = buildSql(Date.parse('2026-12-23T22:00:30Z'), Date.parse('2026-12-24T04:00:30Z'));
    expect(sql.trimStart().startsWith('WITH ')).toBe(true);
    expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|grant|truncate)\b/i);
    expect(sql.split(';').filter((s) => s.trim() !== '')).toHaveLength(1);
    // the decision records alone: no hand, no player, no card is read
    // and, beside them, one count per game family of the stored lifetime profiles that hold a hand
    expect(sql.match(/\bpublic\.[a-z_]+/g)).toEqual([
      'public.ca_horse_decision_records',
      'public.opponent_hud_profiles',
    ]);
    expect(sql).toContain(
      '(SELECT count(*) FROM public.opponent_hud_profiles p WHERE p.family = g.gv AND p.hands > 0)'
    );
    expect(sql).not.toMatch(/hand_history|\bprofiles\b|hole_cards|hand_id|user_id|userId|players/);
    const returned = sql.slice(sql.lastIndexOf('SELECT coalesce(jsonb_agg('));
    expect(returned).not.toMatch(/\bseat\b|\bom\b|\borr\b|\bkh\b/);
    // the games with no lifetime profile are the named games its source does not cover
    const families = /export const HUD_FAMILIES = \[([^\]]*)\] as const;/.exec(
      readFileSync(resolve(ROOT, 'server/src/engine/opponentHud/OpponentHudProfile.ts'), 'utf8')
    );
    expect(families).not.toBeNull();
    const covered = [...families![1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
    expect(covered.length).toBeGreaterThan(0);
    expect(LIFETIME_PROFILE_ONCE_STORED).toEqual(NAMED_GAMES.filter((g) => !covered.includes(g)));
    const storeOnly = /export const HUD_STORE_ONLY_FAMILIES = \[([^\]]*)\] as const;/.exec(
      readFileSync(resolve(ROOT, 'server/src/engine/opponentHud/OpponentHudProfile.ts'), 'utf8')
    );
    expect(storeOnly).not.toBeNull();
    expect(LIFETIME_PROFILE_ONCE_STORED).toEqual(
      [...storeOnly![1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1])
    );
    // the command line
    expect(await runCli(['--since', 'yesterday'], { stderr: () => {} })).toBe(64);
    expect(
      await runCli(['--since', '2026-12-23T22:00:30Z', '--max-thin', '2'], { stderr: () => {} })
    ).toBe(64);
    const out: string[] = [];
    expect(
      await runCli(['--since', '2026-12-23T22:00:30Z', '--sql'], {
        stdout: (s) => out.push(s),
        now: () => Date.parse('2026-12-25T00:00:00Z'),
      })
    ).toBe(0);
    // never more than six hours from the boot
    expect(out[0]).toContain("played_at < '2026-12-24T04:00:30.000Z'");
    const seen: string[] = [];
    const asked: string[] = [];
    expect(
      await runCli(['--since', '2026-12-23T22:00:30Z'], {
        stdout: (s) => seen.push(s),
        now: () => Date.parse('2026-12-24T04:00:30Z'),
        query: (q) => {
          asked.push(q);
          return [{ by_game: JSON.stringify(DEC23_COUNTED) }];
        },
      })
    ).toBe(0);
    expect(asked).toHaveLength(1);
    expect(seen[0]).toContain('VERDICT=PASS');
    expect(
      await runCli(['--since', '2026-12-23T22:00:30Z'], {
        stderr: () => {},
        now: () => Date.parse('2026-12-24T04:00:30Z'),
        query: () => [{}],
      })
    ).toBe(70);
  });

  it('D: PLO6 is a known gap only until the database holds its first profile', () => {
    // Dec 23: no PLO6 profile is stored and no PLO6 decision stores `kh`: a known gap, the floor reads PASS
    expect(check(judge(DEC23_COUNTED), 'plo6 cash', 'G5')).toBe('KNOWN GAP');
    // the family is stored (one profile is enough) and the boot's PLO6 decisions still store no `kh`: a defect
    const silent = judge(withRow(['plo6', false], { platform_profiles: 1 }));
    expect(check(silent, 'plo6 cash', 'G5')).toBe('ACT');
    expect(silent).toMatchObject({ verdict: 'ACT', exit: 11 });
    // stored, and 2% of its decisions lack the count: judged like every other game
    const kept = judge(withRow(['plo6', false], { platform_profiles: 1100, no_platform: 100 }));
    expect(check(kept, 'plo6 cash', 'G5')).toBe('PASS');
    expect(check(kept, 'plo6 cash', 'G6')).toBe('REPORTED');
    expect(kept).toMatchObject({ verdict: 'PASS', exit: 0 });
    // another game is never a known gap, whatever the count of stored profiles reads
    expect(
      check(
        judge(withRow(['plo5', false], { platform_profiles: 0, no_platform: 4196 })),
        'plo5 cash',
        'G5'
      )
    ).toBe('ACT');
  });

  it('E: no count, or a live seat missing from the count, is ACT at any number in every game', () => {
    // Dec 23 as stored: 13 of 268,298 Hold'em tournament decisions had no count. 0.005%: under every share limit.
    const stored = judge(DEC23);
    expect(stored).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(check(stored, 'nlh tournament', 'G3')).toBe('ACT');
    expect(game(stored, 'plo4 cash').state).toBe('PASS');
    // each game on its own, one decision each: PLO6 is judged itself, never through another Omaha game
    for (const g of ['nlh', 'plo4', 'plo5', 'plo6'])
      for (const tournament of [false, true]) {
        const name = `${g} ${tournament ? 'tournament' : 'cash'}`;
        const none = judge(withRow([g, tournament], { no_count: 1 }));
        expect(none, name).toMatchObject({ verdict: 'ACT', exit: 11 });
        expect(check(none, name, 'G3'), name).toBe('ACT');
        expect(none.games.filter((x) => x.state === 'ACT').map((x) => x.name)).toEqual([name]);
        const gap = judge(withRow([g, tournament], { seat_gap: 1, with_platform: 200 }));
        expect(gap, name).toMatchObject({ verdict: 'ACT', exit: 11 });
        expect(check(gap, name, 'G7'), name).toBe('ACT');
        expect(gap.games.filter((x) => x.state === 'ACT').map((x) => x.name)).toEqual([name]);
      }
    // PLO6 tournament has 263 decisions (under --min): the defect is still ACT, and the row says so
    const few = judge(withRow(['plo6', true], { no_count: 1 }));
    expect(game(few, 'plo6 tournament').state).toBe('ACT');
    expect(formatText(few, { sinceMs: 0, untilMs: 1 })).toContain(
      '| plo6 tournament | 263 | | | | 1 of 263 ACT | | | 0 of 0 KNOWN GAP | | ACT (too few for the other checks) |'
    );
    // a family with no lifetime profile stores no platform count: G7 is not measurable there, G3 still judges it
    expect(check(judge(DEC23_COUNTED), 'plo6 cash', 'G7')).toBe('KNOWN GAP');
    expect(check(judge(DEC23_COUNTED), 'plo5 cash', 'G7')).toBe('PASS');
    // the boot of Dec 24 10:00:37 PM Central as stored (the day the defect was caught, by PLO5 cash alone)
    const dec24 = judge([
      {
        game: 'nlh',
        tournament: false,
        decisions: 30798,
        with_opponent: 30798,
        no_count: 0,
        seat_gap: 11,
        with_platform: 30798,
        reads: 80000,
        held_p50: 14,
      },
      {
        game: 'nlh',
        tournament: true,
        decisions: 75603,
        with_opponent: 75599,
        no_count: 4,
        seat_gap: 710,
        with_platform: 75603,
        reads: 250000,
        held_p50: 4,
      },
      {
        game: 'plo4',
        tournament: false,
        decisions: 28634,
        with_opponent: 28634,
        no_count: 0,
        seat_gap: 0,
        with_platform: 28634,
        reads: 70000,
        held_p50: 14,
      },
      {
        game: 'plo4',
        tournament: true,
        decisions: 416,
        with_opponent: 416,
        no_count: 0,
        seat_gap: 1,
        with_platform: 416,
        reads: 900,
        held_p50: 4,
      },
      {
        game: 'plo5',
        tournament: false,
        decisions: 885,
        with_opponent: 871,
        no_count: 14,
        seat_gap: 14,
        with_platform: 885,
        reads: 2000,
        held_p50: 7,
      },
      {
        game: 'plo5',
        tournament: true,
        decisions: 745,
        with_opponent: 745,
        no_count: 0,
        seat_gap: 0,
        with_platform: 745,
        reads: 1500,
        held_p50: 11,
      },
      {
        game: 'plo6',
        tournament: false,
        decisions: 5502,
        with_opponent: 5502,
        no_count: 0,
        no_platform: 5502,
        seat_gap: 0,
        with_platform: 0,
        reads: 14000,
        held_p50: 23,
      },
    ]);
    expect(dec24).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(dec24.games.filter((x) => x.state === 'ACT').map((x) => x.name)).toEqual([
      'nlh cash',
      'nlh tournament',
      'plo4 tournament',
      'plo5 cash',
    ]);
  });
});

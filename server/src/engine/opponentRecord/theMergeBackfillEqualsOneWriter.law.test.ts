/**
 * LAW (2026-12-27, shared memory swarm, worker shm-store): A PLAYER'S OLDER HANDS ARE ADDED TO THE SECTIONS OF HIS
 * STORED ROW EXACTLY AS ONE WRITER WOULD HAVE FILED THEM, NOTHING ELSE OF THE ROW CHANGES, AND NO HAND IS FILED TWICE;
 * AND THE PREFLOP ENTRY COUNTERS ARE A SECTION OF THEIR OWN THAT NEVER MAKES A STORED PROFILE INVALID.
 *
 * Root cause: docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md (gaps: the
 * older hands; the counters the readers need).
 *
 * Every input comes from the real producer: hand rows through the store's parser (storeHandRecordFromRow) and the one
 * writer (applyHudHandToProfiles), the stored row as that writer leaves it, the merge through planSectionsMergeRow.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyHudHandToProfiles,
  emptyHudProfile,
  setOpponentRecordSections,
  storeHandRecordFromRow,
  validHudProfile,
  type OpponentHudProfile,
  handIsOlderThanSections,
  planSectionsMergeRow,
  storedSectionsSince,
} from '../opponentHud/OpponentHudProfile.js';
import {
  RECORD_FIELDS,
  RECORD_PF_BANDED,
  RECORD_PF_SCALARS,
  mergeRecordSections,
  recordPfForRead,
  validRecordSections,
  type OpponentRecordSections,
} from './OpponentRecordSections.js';
import { JAM_SIZE_BANDS, jamSizeBand } from '../HorseOpponentJamRate.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const atOf = (id: number) => T0 + id * 60_000;
/** a public three-handed hand: varied by id across games' situations, speeds, preflop lines and a called flop bet */
function row(id: number) {
  const tournament = id % 5 === 0;
  const lightning = id % 7 === 0;
  const third = id % 4 !== 0; // three-handed (short) or heads-up
  const seats = third ? [1, 2, 3] : [1, 2];
  const pre =
    id % 6 === 0
      ? [
          // player 1 limps, player 2 moves all in, player 1 calls the all-in
          { seat: 1, userId: U(1), stage: 'preflop', action: 'call', amount: 1 },
          { seat: 2, userId: U(2), stage: 'preflop', action: 'all_in', amount: 40 },
          { seat: 1, userId: U(1), stage: 'preflop', action: 'call', amount: 38 },
        ]
      : id % 6 === 1
        ? [
            // player 1 opens all in, player 2 folds
            { seat: 1, userId: U(1), stage: 'preflop', action: 'all_in', amount: 24 },
            { seat: 2, userId: U(2), stage: 'preflop', action: 'fold', amount: 0 },
          ]
        : [
            { seat: 1, userId: U(1), stage: 'preflop', action: 'raise', amount: 6 },
            {
              seat: 2,
              userId: U(2),
              stage: 'preflop',
              action: id % 2 ? 'call' : 'raise',
              amount: id % 2 ? 4 : 18,
            },
            ...(id % 2
              ? []
              : [{ seat: 1, userId: U(1), stage: 'preflop', action: 'call', amount: 12 }]),
          ];
  const post =
    id % 6 > 1
      ? [
          { seat: 2, userId: U(2), stage: 'flop', action: 'check', amount: 0 },
          { seat: 1, userId: U(1), stage: 'flop', action: 'bet', amount: 10 },
          {
            seat: 2,
            userId: U(2),
            stage: 'flop',
            action: id % 3 ? 'call' : 'fold',
            amount: id % 3 ? 10 : 0,
          },
        ]
      : [];
  return {
    id: H(id),
    created_at: new Date(atOf(id)).toISOString(),
    game_variant: 'plo4',
    tournament_id: tournament ? U(900) : null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: lightning ? 'lightning' : 'table', ante: 'none' },
    players: seats.map((s) => ({ seat: s, userId: U(s), stack: 400 })),
    actions: [
      { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
      ...(third ? [{ seat: 3, userId: U(3), stage: 'preflop', action: 'fold', amount: 0 }] : []),
      ...pre,
      ...post,
    ],
    community_cards: post.length ? ['As', 'Kd', '7c'] : [],
    showdown: [],
    winners: [{ userId: U(1), amount: 8 }],
  };
}
/** one writer over the hands `pick` keeps, with the sections kept ('on') or not ('off') per hand */
function build(
  n: number,
  pick: (id: number) => 'on' | 'off' | 'skip'
): Map<string, OpponentHudProfile> {
  const profiles = new Map<string, OpponentHudProfile>();
  for (let id = 1; id <= n; id++) {
    const mode = pick(id);
    if (mode === 'skip') continue;
    setOpponentRecordSections(mode === 'on');
    const rec = storeHandRecordFromRow(row(id));
    if (typeof rec === 'string') throw new Error(`row ${id} refused: ${rec}`);
    applyHudHandToProfiles(rec, (user) => {
      let p = profiles.get(user);
      if (!p) profiles.set(user, (p = emptyHudProfile(user, 'plo4')));
      return p;
    });
  }
  return profiles;
}
const canon = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(canon)
    : x && typeof x === 'object'
      ? Object.fromEntries(
          Object.keys(x as object)
            .sort()
            .map((k) => [k, canon((x as Record<string, unknown>)[k])])
        )
      : x;
const stored = (p: OpponentHudProfile, rev = 7) => ({
  user_id: p.user,
  family: p.family,
  version: p.v,
  hands: p.hands,
  wm_ms: Math.round(p.wm),
  rev,
  profile: JSON.parse(JSON.stringify(p)) as unknown,
});
afterEach(() => setOpponentRecordSections(false));

const N = 240;
const LIVE_FROM = 150; // the repair went live at hand 150: older hands were applied with the sections not kept

describe('the merge backfill equals one writer', () => {
  it('older hands merged into a live row give the sections one writer files from every hand, and nothing else moves', () => {
    const one = build(N, () => 'on');
    const live = build(N, (id) => (id < LIVE_FROM ? 'off' : 'on'));
    for (const u of [U(1), U(2), U(3)]) {
      const row0 = stored(live.get(u)!);
      const since = storedSectionsSince(row0.profile);
      expect(since).toBe(atOf(LIVE_FROM));
      // the backfill's scratch: the same writer over the hands before the stored mark only
      const older = build(N, (id) => (handIsOlderThanSections(atOf(id), since) ? 'on' : 'skip'));
      const outcome = planSectionsMergeRow(row0, older.get(u)!, atOf(LIVE_FROM - 1));
      expect('write' in outcome).toBe(true);
      if (!('write' in outcome)) continue;
      const w = outcome.write;
      expect(JSON.stringify(canon(w.profile.orec))).toBe(JSON.stringify(canon(one.get(u)!.orec)));
      // every other field of the row is written back as read; the write names the revision it read
      const { orec: _merged, ...rest } = w.profile;
      const { orec: _stored, ...restStored } = row0.profile as OpponentHudProfile;
      expect(JSON.stringify(rest)).toBe(JSON.stringify(restStored));
      expect([w.hands, w.wm_ms, w.version, w.base_rev]).toEqual([row0.hands, row0.wm_ms, 1, 7]);
      expect(validHudProfile(JSON.parse(JSON.stringify(w.profile)))).toBe(true);
      // a second run reads the merged row: its mark is his first hand, so no hand is older and nothing is filed twice
      const again = storedSectionsSince(w.profile);
      expect(again).toBe(one.get(u)!.orec!.since);
      expect(again).toBe(atOf(1));
      const olderAgain = build(N, (id) =>
        handIsOlderThanSections(atOf(id), again) ? 'on' : 'skip'
      );
      expect(olderAgain.get(u)).toBeUndefined();
    }
  });
  it('a row whose mark moved under the read, a row with no revision, an invalid row and a missing row are skipped, never guessed', () => {
    const live = build(N, (id) => (id < LIVE_FROM ? 'off' : 'on'));
    const older = build(N, (id) => (id < LIVE_FROM ? 'on' : 'skip'));
    const p = older.get(U(1))!;
    const row0 = stored(live.get(U(1))!);
    // the older build applied a hand at or after the row's mark: it may already be filed
    expect(planSectionsMergeRow(row0, p, atOf(LIVE_FROM))).toEqual({ skip: 'moved' });
    expect(planSectionsMergeRow(undefined, p, atOf(10))).toEqual({ skip: 'no_stored_row' });
    expect(planSectionsMergeRow({ ...row0, rev: null }, p, atOf(10))).toEqual({
      skip: 'no_revision',
    });
    expect(planSectionsMergeRow({ ...row0, profile: { v: 99 } }, p, atOf(10))).toEqual({
      skip: 'stored_invalid',
    });
    expect(planSectionsMergeRow(row0, emptyHudProfile(U(1), 'plo4'), -1)).toEqual({
      skip: 'nothing_older',
    });
  });
  it('a row with no mark yet (he has not played since the repair) takes every hand, and the merge changes neither input', () => {
    const before = build(N, () => 'off');
    const older = build(N, () => 'on');
    const row0 = stored(before.get(U(1))!);
    expect(storedSectionsSince(row0.profile)).toBeNull();
    const olderJson = JSON.stringify(older.get(U(1))!.orec);
    const outcome = planSectionsMergeRow(row0, older.get(U(1))!, atOf(N));
    expect('write' in outcome && JSON.stringify(canon(outcome.write.profile.orec))).toBe(
      JSON.stringify(canon(older.get(U(1))!.orec))
    );
    expect(JSON.stringify(older.get(U(1))!.orec)).toBe(olderJson);
    expect(mergeRecordSections(undefined, undefined)).toBeUndefined();
  });
});

describe('the preflop entry counters are a section of their own', () => {
  it('counts his first voluntary preflop action by the one counting rule: opens, limps, all-ins by size, answers', () => {
    const one = build(N, () => 'on');
    const orec = one.get(U(1))!.orec!;
    const read = recordPfForRead(orec, { mode: 'cash', size: 'short', speed: 'table' });
    expect(read).not.toBeNull();
    const g = read!.g!;
    // player 1 is first to act with no raise before him in every hand
    expect(g.open).toBe(N);
    const limps = Array.from({ length: N }, (_, i) => i + 1).filter((id) => id % 6 === 0).length;
    const jams = Array.from({ length: N }, (_, i) => i + 1).filter((id) => id % 6 === 1).length;
    expect(g.limps).toBe(limps);
    expect(g.openJams.reduce((a, b) => a + b, 0)).toBe(jams);
    expect(g.openJams[jamSizeBand(24 / 2)]).toBe(jams); // a 12 big blind all-in is filed in its size band
    expect(g.openRaises).toBe(N - limps);
    // player 2: faces an open (calls it or re-raises it), or an all-in (folds), or a limp (moves all in himself)
    const p2 = recordPfForRead(one.get(U(2))!.orec, {
      mode: 'cash',
      size: 'short',
      speed: 'table',
    })!.g!;
    expect(p2.facedJam.reduce((a, b) => a + b, 0)).toBe(jams);
    expect(p2.jamCalls.reduce((a, b) => a + b, 0)).toBe(0);
    expect(p2.open).toBe(limps);
    expect(p2.openJams.reduce((a, b) => a + b, 0)).toBe(limps);
    expect(p2.faced).toBe(N - limps - jams);
    expect(p2.coldCalls + p2.reRaises).toBe(p2.faced);
    // the exact situation and the mode are subsets of the whole game
    expect(read!.x!.open).toBeLessThan(read!.m!.open);
    expect(read!.m!.open).toBeLessThan(g.open);
    expect(recordPfForRead(undefined, { mode: 'cash', size: 'hu', speed: 'table' })).toBeNull();
  });
  it('never changes RECORD_FIELDS: a profile stored before the section existed is valid, and so is one that holds it', () => {
    const withIt = build(60, () => 'on').get(U(1))!;
    const roundTrip = JSON.parse(JSON.stringify(withIt)) as OpponentHudProfile;
    expect(validHudProfile(roundTrip)).toBe(true);
    for (const sec of Object.values(roundTrip.orec!.ctx))
      expect(sec!.life.length).toBe(RECORD_FIELDS.length);
    const cell = Object.values(roundTrip.orec!.pf!.ctx)[0]!;
    expect(cell.s.length).toBe(RECORD_PF_SCALARS.length);
    expect(cell.b.map((b) => b.length)).toEqual(RECORD_PF_BANDED.map(() => JAM_SIZE_BANDS));
    const { pf: _pf, ...before } = roundTrip.orec!;
    expect(validHudProfile({ ...roundTrip, orec: before })).toBe(true);
    // a malformed section of THIS version is refused (a corrupt row is never read as counts)
    const broken = JSON.parse(JSON.stringify(roundTrip.orec)) as OpponentRecordSections;
    Object.values(broken.pf!.ctx)[0]!.s.pop();
    expect(validRecordSections(broken)).toBe(false);
  });
  it('a section of another version or other size bands is valid, never read, and kept as found by the writer and the merge', () => {
    const p = build(30, () => 'on').get(U(1))!;
    const foreign = { v: 2, e: '1,2,3', ctx: { 'cash.hu.table': { anything: [1, 2, 3] } } };
    (p.orec as unknown as { pf: unknown }).pf = foreign;
    expect(validHudProfile(JSON.parse(JSON.stringify(p)))).toBe(true);
    expect(recordPfForRead(p.orec, { mode: 'cash', size: 'hu', speed: 'table' })).toBeNull();
    // the writer files another hand: the foreign section is untouched
    setOpponentRecordSections(true);
    const rec = storeHandRecordFromRow(row(999));
    if (typeof rec === 'string') throw new Error(rec);
    applyHudHandToProfiles(rec, (user) => (user === U(1) ? p : undefined));
    expect((p.orec as unknown as { pf: unknown }).pf).toEqual(foreign);
    const older = build(20, () => 'on').get(U(1))!;
    const merged = mergeRecordSections(p.orec, older.orec)!;
    expect((merged as unknown as { pf: unknown }).pf).toEqual(foreign);
  });
});

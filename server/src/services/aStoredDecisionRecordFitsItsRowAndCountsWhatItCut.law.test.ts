/**
 * LAW: a hand's stored decision record always fits its table's check, and every Horse decision it cannot keep is
 * COUNTED in the row (the cut marker), never dropped in silence. Record only.
 *
 * Why (PLO lead-24 worker harden24, 2026-12-20): ca_horse_decision_records holds `decisions` to 1..400 elements and
 * `octet_length(decisions::text) <= 65536` (migration 20261214035854). The row step kept the first 400 records and
 * sent the row whatever its size, so a hand whose records printed to more than 65,536 bytes was refused whole by the
 * database (every decision of the hand lost), and the hand's list (noteHorseDecisionRecord) and the row step both
 * dropped records past the 400th with no trace. With every field #13805 now stores, the largest entry the record
 * functions can build WITHOUT a tournament context prints to 4,090 bytes (`so` is 12 of them); with the largest tournament context (`tc`,
 * 2026-12-25, tc40: a block of 1,500 stacks, 400 paid places and every figure at its longest, 52,466 bytes; 52,490
 * with the open-offer count `pr`, 2026-12-26) it prints to 56,588, and still fits the row alone; the row step stores a block once a hand and leaves blocks out before it
 * cuts a record (4,040 before `ov.fl`, `el` and `rs`, 2026-12-25; 3,539 before `ov`, 2026-12-21; 3,621 before the branch fields `b`, `ba`,
 * `in`, 3,761 before `om` and `kh`, 2026-12-22): 16 such decisions fit, 17 do not (production 2026-12-20: largest
 * entry 559 bytes, largest hand 37 decisions in 373,362 stored hands; rare, not impossible: no-limit and pot-limit
 * hands have no raise cap).
 * The trial state (`tr`, 2026-12-26, trialsafe31) adds 56 bytes to a decision made inside a running option trial and
 * none to any other. Trials are cash only and `tc` is tournament only, so no real decision holds both; the largest entry
 * here does, as the function's own worst case: 56,644 bytes, still inside the row alone, and 14 such decisions fit where
 * 15 did. The largest decision a trial can really hold (cash, no `tc`) is 4,146 bytes: 15 fit, 16 without `tr`.
 * What the worker received of the shared record (`rk`, 2026-12-27, shared memory swarm) adds, at its cap (15 opponent
 * seats, three counts of 9,999,999 each), 493 bytes to a decision that was handed the record and none to any other
 * (read on the production database: 485 + 8 for the key). Every figure above is the count BEFORE `rk`; with it the
 * function's own worst case is 57,137 bytes (4,639 without `tc`), still inside the row alone, and one fewer of each
 * fits: 13 where 14 did, and in cash 14 with `tr` or without it (15 and 16 before). A real `rk` is one entry per live opponent with
 * counts of a few digits (about 20 bytes a seat).
 * The hands filed by situation (`kf`, 2026-12-28) add, at their cap, 223 bytes (215 + 8 for the key): 57,360 bytes
 * (4,862 without `tc`), still inside the row alone; 12 fit where 13 did, and in cash 13 where 14 did. A real `kf` is
 * the size of the decision's `kh` (about 9 bytes a live opponent).
 *
 *   A  the byte count is the database's own: horseDecisionJsonbTextBytes equals Postgres's
 *      octet_length(x::jsonb::text) on values read from the production database on 2026-12-20 (exponents, escapes,
 *      unicode, empty containers, every field of the largest entry); a declared field with no pinned count fails;
 *   B  a hand of 60 largest entries: the row prints to at most 65,536 bytes, keeps the first records in order and
 *      whole, and ends with { cut: n } where kept + n = 60;
 *   C  a hand of 450 noted decisions: the hand's list keeps 400 and counts the other 50 on its last record; the
 *      settlement copy keeps that count; the row keeps at most 399 records and its marker counts every one left out;
 *   D  an ordinary hand (37 decisions of today's size) is stored exactly as before: every record, no marker;
 *   E  the writer counts the cut decisions apart from the written ones;
 *   G  a hand inside an option trial: an ordinary one keeps every record, and the largest its trial state allows is
 *      cut by count, never refused.
 * The old row step fails B (a 212 KB row, no marker) and C (no count of the 50).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => ({
      upsert: () => ({ abortSignal: async () => ({ error: null }) }),
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: vi.fn(), reportError: vi.fn() }));

import {
  HORSE_DECISION_BUDGET_STOP_REASONS,
  HORSE_DECISION_BUDGET_STOP_SITES,
  HORSE_DECISION_EV_ENTRIES_MAX,
  HORSE_DECISION_HUD_READ_INSTANTS_MAX,
  HORSE_DECISION_OPPONENT_RECORDS_MAX,
  HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
  HORSE_DECISION_RECORD_VIEW_SERIAL_MAX,
  HORSE_DECISION_OPTION_RECEIPTS_MAX,
  HORSE_DECISION_RECORDS_PER_HAND_MAX,
  HORSE_DECISION_EARLY_LOOK_ACTIONS_MAX,
  HORSE_DECISION_RNG_SEED_MAX,
  HORSE_DECISION_RECORDS_ROW_BYTES_MAX,
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  HORSE_DECISION_RECORD_SEAT_MAX,
  HORSE_DECISION_ROUTE_TRAIL_MAX,
  HORSE_DECISION_WORKER_SHARD_MAX,
  horseDecisionJsonbTextBytes,
  horseDecisionRecordEntry,
  horseDecisionRecordRow,
  horseDecisionRecordsCopy,
  noteHorseDecisionRecord,
  type HorseDecisionRecordEntry,
  horseDecisionRecordEntryInputs,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';
import {
  optionTrialReceiptOf,
  parseOptionTrialConfig,
  type OptionTrialReceipt,
} from '../engine/HorseOptionTrial.js';
import { largestTournamentContextRecord } from '../engine/HorseTournamentContextRecord.largest.test-support.js';
import { resolveHorseTournamentContextRecords } from '../engine/HorseTournamentContextRecord.js';
import {
  horseDecisionRecordsTally,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';

const HAND = '11111111-2222-3333-4444-888888888888';
const META = {
  playedAt: '2026-12-20T20:00:00.000Z',
  hasHuman: false,
  tournament: false,
  gameVariant: 'nlh',
  bigBlind: 2,
};
const ROSTER = [{ userId: 'h1', isHorse: true }];

/** A 96-character label (the longest horseDecisionRecordLabel keeps), distinct per i, never card-like. */
const longLabel = (i: number): string => `r${String(i).padStart(3, '0')}`.padEnd(96, 'x');
const seats = Array.from({ length: HORSE_DECISION_RECORD_SEAT_MAX + 1 }, (_, s) => s);
/** The largest entry the record functions build: every field at its cap, every label at its longest. */
function largestCore(): Record<string, unknown> {
  return {
    r: longLabel(0),
    rt: Array.from({ length: HORSE_DECISION_ROUTE_TRAIL_MAX }, (_, i) => longLabel(i + 1)),
    ev: Array.from({ length: HORSE_DECISION_EV_ENTRIES_MAX }, (_, i) => ({
      k: longLabel(100 + i),
      u: 'chips',
      c: -123456789.12,
      b: -987654321.98,
      ba: 'all_in',
    })),
    or: seats
      .slice(0, HORSE_DECISION_OPPONENT_RECORDS_MAX)
      .map((s) => [s, HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX]),
    cs: HORSE_DECISION_BUDGET_STOP_SITES.flatMap((site) =>
      HORSE_DECISION_BUDGET_STOP_REASONS.map((r) => `${site}:${r}`)
    ),
    gs: 0.99,
    sk: 1,
    om: { v: HORSE_DECISION_RECORD_VIEW_SERIAL_MAX, d: 'cutoff_unavailable', n: 10, h: 4096 },
    // the branch that decided (2026-12-22): the longest declared code
    b: 'o.strong_danger_never_rolled_check',
    ba: 'all_in',
    in: { s: 'mc_preflop', e: 0.1234, q: -0.5432, p: 1.2345, n: -0.9876 },
    // the live draw seed at its largest (2026-12-25, replay35)
    rs: HORSE_DECISION_RNG_SEED_MAX,
    // what the worker received of the shared record (2026-12-27, shared memory swarm), every seat and count at its cap
    rk: seats
      .slice(0, HORSE_DECISION_OPPONENT_RECORDS_MAX)
      .map((s) => [
        s,
        HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
        HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
        HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
      ]),
  };
}
/** The worker's own receipt of a decision a trial flipped: the engine's parse of a trial row, then its receipt. */
function trialReceipt(): OptionTrialReceipt {
  const { trial } = parseOptionTrialConfig(
    {
      version: 2,
      trials: [
        {
          trial_id: '7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11',
          option: 'omahaCardImpact',
          game: 'plo45',
          direction: 'turn_off',
          streets: ['turn', 'river'],
          share_bp: 2000,
          extended: false,
          starts_at: '2026-12-20T00:00:00.000Z',
          expires_at: '2027-01-10T00:00:00.000Z',
          declared_changes: ['bet>check'],
        },
      ],
    },
    Date.parse('2026-12-21T00:00:00.000Z')
  );
  if (trial === null) throw new Error('the trial fixture was refused');
  return optionTrialReceiptOf(
    { trial, treated: true, arm: 'off', game: 'plo5', handKey: `${HAND}:41` },
    { action: 'bet', amount: 244 },
    { action: 'check', amount: 0 },
    true
  );
}
function largestNode(ordinal: number) {
  return {
    seat: HORSE_DECISION_RECORD_SEAT_MAX,
    actionOrdinal: ordinal,
    executed: 'all_in',
    decided: 'raise',
    fallback: true,
    optionReceipts: Array.from({ length: HORSE_DECISION_OPTION_RECEIPTS_MAX }, (_, i) => ({
      option: `o${String(i).padStart(2, '0')}`.padEnd(64, 'X'),
      before: 'all_in',
      after: 'fold',
    })),
    hudReadInstants: seats
      .slice(0, HORSE_DECISION_HUD_READ_INSTANTS_MAX)
      .map((s) => [s, 8_640_000_000_000]),
    workerShard: HORSE_DECISION_WORKER_SHARD_MAX,
    // the own-VPIP read at its longest (2026-12-21, inputs24): the pool form, every count at its cap
    // (2026-12-25, replay33) with the floor-limp mark `fl`
    ownVpip: { f: 99.999, w: 1_000_000, h: 1_000_000, vh: 1_000_000, le: 1, ff: 1, fl: 1 },
    // what the platform held on each live opponent (2026-12-22, adapt25), every pair at its cap
    knowledgeHeld: seats
      .slice(0, HORSE_DECISION_OPPONENT_RECORDS_MAX)
      .map((x) => [
        x,
        HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
        HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX,
      ]),
    // an early look's action count at its cap (2026-12-25, replay33)
    earlyLookActions: HORSE_DECISION_EARLY_LOOK_ACTIONS_MAX,
    // every seat sat out, the widest `so` (one number, a bit per seat; 2026-12-25, seat37)
    satOutSeats: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    // the tournament context at its largest (2026-12-25, tc40): every figure at its longest, every list at its cap
    tournamentContext: largestTournamentContextRecord(),
    // the trial state (2026-12-26, trialsafe31): the engine's own receipt of a flipped decision (`tr` has one size)
    trial: trialReceipt(),
  };
}
function largestEntry(ordinal: number): HorseDecisionRecordEntry {
  const e = horseDecisionRecordEntry(largestCore(), largestNode(ordinal));
  if (e === null) throw new Error('the largest entry was refused');
  return e;
}
/** An entry of today's size (about 250 bytes). */
function ordinaryEntry(ordinal: number): HorseDecisionRecordEntry {
  const e = horseDecisionRecordEntry(
    {
      r: 'omaha_facing_bet',
      rt: ['reference', 'omaha_facing_bet'],
      or: [
        [3, 412],
        [5, 0],
      ],
    },
    {
      seat: 2,
      actionOrdinal: ordinal,
      executed: 'call',
      hudReadInstants: [[3, 1_766_260_000_000]],
      workerShard: 3,
    }
  );
  if (e === null) throw new Error('refused');
  return e;
}
const pending = (entries: HorseDecisionRecordEntry[]): PendingHorseDecisionRecord[] =>
  entries.map((entry) => ({ userId: 'h1', entry }));
const isMarker = (d: unknown): d is { cut: number } => !!d && typeof d === 'object' && 'cut' in d;

describe('a stored decision record fits its row and counts what it cut', () => {
  it('A: the byte count is the one Postgres prints (pinned on the production database, 2026-12-20)', () => {
    // octet_length(<value>::jsonb::text), read 2026-12-20 on project kuklfnapbkmacvwxktbh
    const pinned: Array<[unknown, number]> = [
      [
        { gs: 1e-7, c: 1e21, b: -2.5e-8, x: 'é"\\\n', y: [], z: {}, n: null, t: true, f: false },
        134,
      ],
      [{ k: 'r100x', u: 'chips', c: -123456789.12, b: -987654321.98, ba: 'all_in' }, 84],
      [
        [
          [0, 8_640_000_000_000],
          [1, 8_640_000_000_000],
        ],
        40,
      ],
      [['ab', 'cd'], 12],
      [{ o: 9999, s: 15 }, 20],
      [{ gs: 0.99, sk: 1, w: 63, fb: 1 }, 39],
      [
        Object.fromEntries(
          ['o', 's', 'a', 'd', 'fb', 'r', 'rt', 'op', 'ev', 'hi', 'or', 'cs', 'gs', 'sk', 'w'].map(
            (k) => [k, 1]
          )
        ),
        129,
      ],
      [{ cut: 99999 }, 14],
    ];
    for (const [v, bytes] of pinned) expect(horseDecisionJsonbTextBytes(v)).toBe(bytes);
    // every field of the largest entry, as jsonb_each printed it
    const e = largestEntry(9999) as unknown as Record<string, unknown>;
    const field: Record<string, number> = {
      a: 8,
      b: 36,
      ba: 8,
      cs: 230,
      d: 7,
      ev: 708,
      fb: 1,
      gs: 4,
      hi: 305,
      kh: 215,
      // the same value as `kh` at its cap, so the same bytes (2026-12-28: of those hands, the ones filed by situation);
      // the key adds 8 more to an entry
      kf: 215,
      // read on the same database 2026-12-22
      in: 73,
      o: 4,
      om: 48,
      op: 640,
      or: 215,
      // read on the same database 2026-12-25 (replay33): ov with `fl`, and el
      ov: 83,
      el: 3,
      // read on the same database 2026-12-25 (seat37): so
      so: 4,
      // read on the same database 2026-12-25 (replay35): the live draw seed at 4294967295
      rs: 10,
      // read on the same database 2026-12-27 (shared memory swarm): rk, 15 seats of [seat, 9999999 x 3]; the key adds
      // 8 more bytes to an entry (493 in all)
      rk: 485,
      // read on the same database 2026-12-25 (tc40): the largest tournament context, block included
      // 2026-12-26 (sat29): 52,466 plus the open-offer count `pr` at its longest; read on the same database, the key
      // adds 24 bytes (`, "pr": -999999999999999`)
      // 2026-12-28 (nashfin3): and the mark of the table's own stacks `tf` at its longest; read on the same database: 24 bytes more
      tc: 52514,
      // read on the same database 2026-12-26 (trialsafe31): the trial state, `["t-<uuid>", 1, 1]`; it has one size
      tr: 48,
      r: 98,
      rt: 1200,
      s: 2,
      sk: 1,
      w: 2,
    };
    expect(Object.keys(e).sort()).toEqual([...HORSE_DECISION_RECORD_ENTRY_FIELDS].sort());
    // a new field needs its own count, read from the database: without it this names the field
    expect(Object.keys(field).sort()).toEqual([...HORSE_DECISION_RECORD_ENTRY_FIELDS].sort());
    for (const [k, bytes] of Object.entries(field))
      expect(horseDecisionJsonbTextBytes(e[k])).toBe(bytes);
    // the whole entry, and the two below, read whole on the same database 2026-12-26
    expect(horseDecisionJsonbTextBytes(e)).toBe(57384);
    expect(horseDecisionJsonbTextBytes({ ...e, tc: undefined })).toBe(4862);
    // without its block (left out, `x: 1`; read on the same database: 247) the entry is 4,862 + 8 + 247
    const lean = { ...e, tc: { ...(e.tc as object), k: undefined, x: 1 } };
    expect(horseDecisionJsonbTextBytes(lean.tc)).toBe(247);
    expect(horseDecisionJsonbTextBytes(lean)).toBe(5117);
    // the largest entry alone still fits its row
    expect(57384 + 2).toBeLessThanOrEqual(HORSE_DECISION_RECORDS_ROW_BYTES_MAX);
  });

  it('B: 60 of the largest decisions: the row fits 65,536 bytes, keeps the first ones whole, and counts the rest', () => {
    const entries = Array.from({ length: 60 }, (_, i) => largestEntry(i));
    const row = horseDecisionRecordRow(HAND, META, pending(entries), ROSTER);
    expect(row).not.toBeNull();
    const d = row!.decisions;
    expect(horseDecisionJsonbTextBytes(d)).toBeLessThanOrEqual(
      HORSE_DECISION_RECORDS_ROW_BYTES_MAX
    );
    const last = d[d.length - 1];
    expect(isMarker(last)).toBe(true);
    const kept = d.slice(0, -1) as HorseDecisionRecordEntry[];
    // 16 before `tc` (each kept record also carries its own 247-byte tournament part; the 52 KB block is left out),
    // 15 before `tr` (56 bytes each), 14 before `rk` (493 bytes each at its cap, 2026-12-27), 13 before `kf` (223 bytes each, 2026-12-28)
    expect(kept.length).toBe(12);
    expect(kept.length + (last as { cut: number }).cut).toBe(60);
    // no field of a kept record but the block is touched: the block is left out (x: 1) before any record is cut
    expect(kept.every((e) => e.tc?.x === 1 && e.tc.k === undefined)).toBe(true);
    expect(kept).toEqual(
      entries
        .slice(0, kept.length)
        .map((e) => ({ ...e, tc: { v: 1, f: e.tc!.f, x: 1, h: e.tc!.h } }))
    );
    expect(d.filter(isMarker).length).toBe(1);
  });

  it('F: one tournament context block is stored once a hand, and a block never costs a decision its record (tc40)', () => {
    const block = (first: number) => ({
      tt: 'MTT',
      en: 419,
      pl: 300,
      sp: 63,
      sk: Array.from({ length: 300 }, (_, i) => first - i * 7),
      pc: Array.from({ length: 63 }, (_, i) => Math.round((30 - i * 0.4) * 10) / 10),
    });
    const withTc = (
      e: HorseDecisionRecordEntry,
      k: object,
      age: number
    ): HorseDecisionRecordEntry =>
      horseDecisionRecordEntry(
        ...(Object.values(
          horseDecisionRecordEntryInputs({ ...e, tc: { v: 1, f: 'mtt', k, h: { ag: age } } })!
        ) as [unknown, never])
      )!;
    // nine ordinary decisions of one hand: the first six read one snapshot, the last three the next
    const a = block(90_000);
    const b = block(91_000);
    const nine = Array.from({ length: 9 }, (_, i) =>
      withTc(ordinaryEntry(i), i < 6 ? a : b, 1000 + i)
    );
    const row = horseDecisionRecordRow(HAND, { ...META, tournament: true }, pending(nine), ROSTER)!;
    const d = row.decisions as HorseDecisionRecordEntry[];
    expect(d.some(isMarker)).toBe(false);
    expect(d.map((e) => (e.tc!.k ? 'k' : e.tc!.r !== undefined ? `r${e.tc!.r}` : 'x'))).toEqual([
      'k',
      'r0',
      'r0',
      'r0',
      'r0',
      'r0',
      'k',
      'r6',
      'r6',
    ]);
    // a reader gets every decision's own block back, and its own decision part
    expect(resolveHorseTournamentContextRecords(d)).toEqual(nine);
    // stored once: two blocks, not nine
    expect(horseDecisionJsonbTextBytes(d)).toBeLessThan(horseDecisionJsonbTextBytes(nine) / 3);
    // thirteen of the largest records without `kf` (fifteen before `rk`, 2026-12-27) leave room for one such block and
    // not for two: the second is left out, counted on each decision that read it, and no record is cut. (With `kf`,
    // 2026-12-28, thirteen leave room for none and twelve for both: neither is the case this pins.)
    const lean = (i: number) =>
      ({ ...largestEntry(i), tc: undefined, kf: undefined }) as HorseDecisionRecordEntry;
    const fifteen = Array.from({ length: 13 }, (_, i) => withTc(lean(i), i < 7 ? a : b, 2000 + i));
    const tight = horseDecisionRecordRow(
      HAND,
      { ...META, tournament: true },
      pending(fifteen),
      ROSTER
    )!;
    const t = tight.decisions as HorseDecisionRecordEntry[];
    expect(t.some(isMarker)).toBe(false);
    expect(t.length).toBe(13);
    expect(horseDecisionJsonbTextBytes(t)).toBeLessThanOrEqual(
      HORSE_DECISION_RECORDS_ROW_BYTES_MAX
    );
    expect(t.map((e) => (e.tc!.k ? 'k' : e.tc!.r !== undefined ? 'r' : 'x')).join('')).toBe(
      'krrrrrrxxxxxx'
    );
    expect(t.map((e) => ({ ...e, tc: undefined }))).toEqual(
      fifteen.map((e) => ({ ...e, tc: undefined }))
    );
    expect(t.map((e) => e.tc!.h)).toEqual(fifteen.map((e) => e.tc!.h));
  });

  it('C: 450 noted decisions: 400 kept in the list, 50 counted, the count survives the copy and reaches the row', () => {
    const list: PendingHorseDecisionRecord[] = [];
    for (let i = 0; i < 450; i++)
      noteHorseDecisionRecord(
        list,
        'h1',
        { r: 'reference' },
        { seat: 1, actionOrdinal: i, executed: 'fold' }
      );
    expect(list.length).toBe(HORSE_DECISION_RECORDS_PER_HAND_MAX);
    expect(list[list.length - 1].cut).toBe(50);
    expect(list.slice(0, -1).every((p) => p.cut === undefined)).toBe(true);
    const copy = horseDecisionRecordsCopy(list)!;
    expect(copy[copy.length - 1].cut).toBe(50);
    const row = horseDecisionRecordRow(HAND, META, copy, ROSTER)!;
    expect(row.decisions.length).toBeLessThanOrEqual(HORSE_DECISION_RECORDS_PER_HAND_MAX);
    const last = row.decisions[row.decisions.length - 1];
    expect(isMarker(last)).toBe(true);
    expect(row.decisions.length - 1 + (last as { cut: number }).cut).toBe(450);
    expect(horseDecisionJsonbTextBytes(row.decisions)).toBeLessThanOrEqual(
      HORSE_DECISION_RECORDS_ROW_BYTES_MAX
    );
  });

  it("D: an ordinary hand (37 decisions of today's size) is stored exactly as before, with no marker", () => {
    const entries = Array.from({ length: 37 }, (_, i) => ordinaryEntry(i));
    const row = horseDecisionRecordRow(HAND, META, pending(entries), ROSTER)!;
    expect(row.decisions).toEqual(entries);
    expect(row.decisions.some(isMarker)).toBe(false);
  });

  it('G: a hand inside an option trial: an ordinary one keeps every record, the largest is cut by count', () => {
    const inTrial = (e: HorseDecisionRecordEntry): HorseDecisionRecordEntry => {
      const inputs = horseDecisionRecordEntryInputs(e)!;
      return horseDecisionRecordEntry(inputs.core, { ...inputs.node, trial: trialReceipt() })!;
    };
    // the largest hand production has stored had 37 decisions
    const ordinary = Array.from({ length: 37 }, (_, i) => inTrial(ordinaryEntry(i)));
    expect(ordinary.every((e) => e.tr?.[1] === 1)).toBe(true);
    const row = horseDecisionRecordRow(HAND, META, pending(ordinary), ROSTER)!;
    expect(row.decisions).toEqual(ordinary);
    // 56 bytes a decision, and only there
    expect(horseDecisionJsonbTextBytes(ordinary)).toBe(
      horseDecisionJsonbTextBytes(Array.from({ length: 37 }, (_, i) => ordinaryEntry(i))) + 37 * 56
    );
    // the largest cash decisions, with and without the trial state
    const cash = (i: number, trial: boolean) =>
      ({
        ...largestEntry(i),
        tc: undefined,
        ...(trial ? {} : { tr: undefined }),
      }) as HorseDecisionRecordEntry;
    for (const [trial, fit] of [
      // since `kf` (2026-12-28): 13 either way. Since `rk` (2026-12-27): 14 either way (15 and 16 before it; 14 x 4,583 + separators fit, 15 do not)
      [true, 13],
      [false, 13],
    ] as const) {
      const d = horseDecisionRecordRow(
        HAND,
        META,
        pending(Array.from({ length: 60 }, (_, i) => cash(i, trial))),
        ROSTER
      )!.decisions;
      expect(horseDecisionJsonbTextBytes(d)).toBeLessThanOrEqual(
        HORSE_DECISION_RECORDS_ROW_BYTES_MAX
      );
      expect(d.length - 1).toBe(fit);
      expect((d[d.length - 1] as { cut: number }).cut).toBe(60 - fit);
      expect(d.slice(0, -1).every((e) => 'tr' in e === trial)).toBe(true);
    }
  });

  it('E: the writer counts cut decisions apart from written ones', async () => {
    resetHorseDecisionRecordsWriterForTest();
    await writeHorseDecisionRecords(
      HAND,
      META,
      pending(Array.from({ length: 60 }, (_, i) => largestEntry(i))),
      ROSTER
    );
    const t = horseDecisionRecordsTally() as unknown as Record<string, number>;
    expect(t.decisionsWritten).toBe(12);
    expect(t.decisionsCut).toBe(48);
  });
});

/**
 * LAW: a STORED Horse decision record keeps every field its entry declares. Record only.
 *
 * Why (PLO lead-24 worker recrow24, 2026-12-20): #13692 added or, cs, gs, sk and w to the decision record and #13676
 * added hi. Both were live from December 19 1:01 AM, yet 0 of 101,348 stored records carried any of them: the row
 * step (horseDecisionRecordRow) rebuilt each entry from a hand-written list ({ r, rt, ev } plus seat, ordinal,
 * action and option receipts) and dropped every newer field just before the write. The laws of both PRs tested the
 * entry, never the written row.
 *
 * Now the row step re-cleans each entry through ONE declared table (HORSE_DECISION_RECORD_ENTRY_FIELDS, mapped over
 * every key of the entry type), and this law takes a FULL entry through every step a record passes on its way to the
 * database and fails on any declared field missing at any of them:
 *   A  the fixture is full: it carries every declared field (a field added to the list must be added here);
 *   B  entry -> row: the row's entry equals the entry;
 *   C  row -> the writer -> the exact JSON handed to the database's upsert;
 *   D  the writer's disk spill (JSON lines) gives the row back whole;
 *   E  the settlement copy (horseDecisionRecordsCopy) keeps the entry whole;
 *   F  every table-side input the entry reads (seat ... hudReadInstants, workerShard) is passed at EVERY call site of
 *      noteHorseDecisionRecord: the table engine (cash and tournament tables) and the Lightning hand host. Until this
 *      date the Lightning host never passed workerShard, so its records could not carry `w` even after the row fix.
 * Nothing here reads a record to decide: these fields are built after the decision is final.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sent: [] as unknown[] }));

vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => ({
      upsert: (row: unknown) => ({
        abortSignal: async () => {
          // What supabase-js puts on the wire: JSON.stringify of the argument.
          h.sent.push(JSON.stringify(row));
          return { error: null };
        },
      }),
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: vi.fn(), reportError: vi.fn() }));

import {
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  horseDecisionRecordEntry,
  horseDecisionRecordEntryInputs,
  horseDecisionRecordRow,
  horseDecisionRecordsCopy,
  noteHorseDecisionRecord,
  type HorseDecisionRecordEntry,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';
import {
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';
import { HorseDecisionRecordsSpill } from './HorseDecisionRecordsSpill.js';

const SRC = resolve(__dirname, '..');
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
/** Production .ts files under server/src (no tests) that call noteHorseDecisionRecord, relative to server/src. */
function callerFiles(): string[] {
  const out: string[] = [];
  for (const rel of readdirSync(SRC, { recursive: true }) as string[]) {
    const file = rel.split('\\').join('/');
    if (!file.endsWith('.ts') || /\.test\.ts$|\.d\.ts$/.test(file)) continue;
    if (file === 'engine/HorseDecisionRecord.ts') continue;
    if (read(file).includes('noteHorseDecisionRecord(')) out.push(file);
  }
  return out.sort();
}
const HAND = '11111111-2222-3333-4444-777777777777';
const META = {
  playedAt: '2026-12-20T19:00:00.000Z',
  hasHuman: true,
  tournament: true,
  gameVariant: 'plo4',
  bigBlind: 2,
};
const ROSTER = [
  { userId: 'h1', isHorse: true },
  { userId: 'p1', isHorse: false },
];
const T0 = Date.UTC(2026, 11, 20, 18, 59, 0);

/** A decision that carries every field a stored entry can hold. */
function fullEntry(): HorseDecisionRecordEntry {
  const entry = horseDecisionRecordEntry(
    {
      r: 'omaha_facing_bet',
      rt: ['reference', 'omaha_facing_bet'],
      ev: [{ k: 'omaha_call', u: 'chips', c: 1.5, b: -0.5, ba: 'fold' }],
      or: [
        [3, 412],
        [5, 0],
      ],
      cs: ['phase13:operation_budget'],
      gs: 0.5,
      sk: 1,
      // which observer view the decision read (membug25, 2026-12-22)
      om: { v: 17, d: 'pooled_public', n: 6, h: 64 },
      // the branch that decided (branchrec24, 2026-12-22)
      b: 'f.ev_call',
      ba: 'call',
      in: { s: 'mc_reads', e: 0.4123, q: 0.3871, p: 0.25, n: 0.28 },
      // the live draw seed (replay35, 2026-12-25)
      rs: 2971612892,
      // what the worker received of the shared record (shared memory swarm, 2026-12-27)
      rk: [[1, 40, 3, 12]],
    },
    {
      seat: 2,
      actionOrdinal: 7,
      executed: 'fold',
      decided: 'raise',
      fallback: true,
      optionReceipts: [
        { option: 'omahaCheapCallEquityIsNodeKeyed', before: 'fold', after: 'raise' },
      ],
      hudReadInstants: [
        [3, T0],
        [5, T0 - 60_000],
      ],
      workerShard: 3,
      // the own-VPIP floor read (inputs24, 2026-12-21)
      ownVpip: { h: 10, v: 30 },
      // what the platform held on each live opponent (adapt25, 2026-12-22)
      knowledgeHeld: [
        // and how many of those hands are filed by situation (`kf`, 2026-12-28)
        [3, 226, 180],
        [5, 20054, 2210],
      ],
      // the actions the hand held when an early look was asked (replay33, 2026-12-25)
      earlyLookActions: 7,
      // the sat-out opponents still in the hand (seat37, 2026-12-25)
      satOutSeats: [3, 5],
      // the tournament context the decision read (tc40, 2026-12-25): a three-handed spin, one place paid
      tournamentContext: {
        v: 1,
        f: 'spin',
        k: {
          tt: 'SPIN',
          en: 3,
          pl: 3,
          sp: 1,
          pa: 3,
          bb: 20,
          sb: 10,
          sk: [640, 520, 340],
          pc: [100],
        },
        h: { ag: 4120, mz: 4 },
      },
      // the worker's trial receipt of the acted answer (trialsafe31, 2026-12-26): a treated hand, the flip acted on
      trial: { trialId: '7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11', treated: true, applied: true },
    }
  );
  if (entry === null) throw new Error('fixture refused');
  return entry;
}
const records = (): PendingHorseDecisionRecord[] => [
  { userId: 'h1', entry: fullEntry() },
  { userId: 'p1', entry: { o: 8, s: 4, a: 'call', r: 'reference' } },
];
const sorted = (keys: Iterable<string>): string[] => [...keys].sort();

beforeEach(() => {
  resetHorseDecisionRecordsWriterForTest();
  h.sent = [];
});
afterEach(() => vi.useRealTimers());

describe('a stored decision record keeps every entry field', () => {
  it('A: the declared list is the full entry, and the fixture carries every declared field', () => {
    expect(HORSE_DECISION_RECORD_ENTRY_FIELDS.length).toBeGreaterThanOrEqual(15);
    expect(new Set(HORSE_DECISION_RECORD_ENTRY_FIELDS).size).toBe(
      HORSE_DECISION_RECORD_ENTRY_FIELDS.length
    );
    for (const f of [
      'or',
      'cs',
      'gs',
      'sk',
      'w',
      'hi',
      'ov',
      'kh',
      'kf',
      'om',
      'b',
      'ba',
      'in',
      'el',
      'so',
      'rs',
      'rk',
      'tc',
      'tr',
    ])
      expect(HORSE_DECISION_RECORD_ENTRY_FIELDS).toContain(f);
    expect(sorted(Object.keys(fullEntry()))).toEqual(sorted(HORSE_DECISION_RECORD_ENTRY_FIELDS));
  });

  it('B: entry -> row keeps the entry whole (Horse seats only, as before)', () => {
    const row = horseDecisionRecordRow(HAND, META, records(), ROSTER);
    expect(row).not.toBeNull();
    expect(row!.decisions).toEqual([fullEntry()]);
    expect(sorted(Object.keys(row!.decisions[0]))).toEqual(
      sorted(HORSE_DECISION_RECORD_ENTRY_FIELDS)
    );
    // The inverse is total: an entry turned back into its inputs rebuilds to itself.
    const inputs = horseDecisionRecordEntryInputs(fullEntry());
    expect(horseDecisionRecordEntry(inputs!.core, inputs!.node)).toEqual(fullEntry());
    // Re-cleaning still refuses what the entry builder refuses: a junk value stays out of the row.
    const junk = {
      ...fullEntry(),
      w: 99,
      gs: 7,
      cs: ['As:operation_budget'],
      hi: [[3, -1]],
      ov: { h: -1, v: 30 },
      om: { v: -1, d: 'p', n: 6, h: 64 },
      el: -1,
      so: 3,
      rs: 0,
      rk: [[1, -5, 0, 0]],
      tc: { v: 2, k: { sk: [1, 2] } },
      // a bare id (it could start with a card: the row's no-card CHECK), and an untreated hand marked flipped
      tr: ['7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11', 1, 0],
    } as unknown as HorseDecisionRecordEntry;
    const cleaned = horseDecisionRecordRow(HAND, META, [{ userId: 'h1', entry: junk }], ROSTER);
    for (const f of ['w', 'gs', 'cs', 'hi', 'ov', 'om', 'el', 'so', 'rs', 'rk', 'tc', 'tr'])
      expect(cleaned!.decisions[0]).not.toHaveProperty(f);
  });

  it('C: the exact JSON handed to the database carries every declared field', async () => {
    expect(await writeHorseDecisionRecords(HAND, META, records(), ROSTER)).toBe(1);
    expect(h.sent).toHaveLength(1);
    const stored = JSON.parse(h.sent[0] as string) as { decisions: Record<string, unknown>[] };
    expect(stored.decisions).toHaveLength(1);
    const missing = HORSE_DECISION_RECORD_ENTRY_FIELDS.filter((f) => !(f in stored.decisions[0]));
    expect(missing).toEqual([]);
    expect(stored.decisions[0]).toEqual(JSON.parse(JSON.stringify(fullEntry())));
  });

  it("D: the writer's disk spill gives the row back whole", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recrow24-spill-'));
    try {
      const row = horseDecisionRecordRow(HAND, META, records(), ROSTER)!;
      const spill = new HorseDecisionRecordsSpill<typeof row>({
        directory: dir,
        maxRows: 16,
        maxBytes: 1 << 20,
      });
      expect(await spill.write([row])).toBe(true);
      const back = await spill.readOldest();
      expect(back?.rows).toEqual([row]);
      expect(sorted(Object.keys(back!.rows[0].decisions[0]))).toEqual(
        sorted(HORSE_DECISION_RECORD_ENTRY_FIELDS)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('E: the settlement copy keeps the entry whole', () => {
    const copy = horseDecisionRecordsCopy(records());
    expect(copy?.[0].entry).toEqual(fullEntry());
    const list: PendingHorseDecisionRecord[] = [];
    const inputs = horseDecisionRecordEntryInputs(fullEntry())!;
    noteHorseDecisionRecord(list, 'h1', inputs.core, inputs.node);
    expect(list[0].entry).toEqual(fullEntry());
  });

  it('F: every call site of noteHorseDecisionRecord passes every table-side input', () => {
    const tableInputs = Object.keys(horseDecisionRecordEntryInputs(fullEntry())!.node);
    expect(tableInputs).toEqual(
      expect.arrayContaining([
        'seat',
        'actionOrdinal',
        'executed',
        'hudReadInstants',
        'workerShard',
      ])
    );
    // every production file under server/src that calls it (found, not listed, so a new caller is held too)
    const sites = callerFiles();
    expect(sites).toEqual(
      expect.arrayContaining(['engine/ServerTableEngineTurns.ts', 'lightning/LightningHandHost.ts'])
    );
    let calls = 0;
    for (const file of sites) {
      const src = read(file);
      let at = src.indexOf('noteHorseDecisionRecord(');
      while (at >= 0) {
        // the call's own argument text, to its matching parenthesis
        let depth = 0;
        let end = at + 'noteHorseDecisionRecord'.length;
        for (; end < src.length; end++) {
          if (src[end] === '(') depth += 1;
          else if (src[end] === ')' && --depth === 0) break;
        }
        const call = src.slice(at, end + 1);
        calls += 1;
        for (const key of tableInputs)
          expect(new RegExp(`\\b${key}\\b\\s*[:,\\n]`).test(call), `${file}: ${key}`).toBe(true);
        at = src.indexOf('noteHorseDecisionRecord(', end);
      }
    }
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

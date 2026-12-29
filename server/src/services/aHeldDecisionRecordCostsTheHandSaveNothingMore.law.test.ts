/**
 * LAW: HOLDING A DECISION RECORD COSTS THE HAND SAVE NO MORE THAN SENDING IT DID (2026-12-18, PLO lead-23 worker
 * writer23; HorseDecisionRecords.ts, HorseDecisionRecordsSpill.ts).
 *
 * The record writer runs after a hand's own commit, called with `void` by the hand save
 * (everyHorseDecisionKeepsItsRecord law D). No Horse decision calls it, so no decision's timing can depend on it; what
 * it can cost is the synchronous part of its own call, on the engine's one event loop, between two hands. Since
 * 2026-12-18 it holds a row it cannot send instead of dropping it. This law holds that change to the cost the
 * writer already had, measured against the synchronous work of the writer of 2026-12-17 (build the row, read the
 * ceilings, open the request) on the same machine in the same process (testing/relativeCost.ts):
 *
 *   A. a hand SENT at once: MEASURED 1.50 to 1.61 times the December 17 writer over eight runs on the lane's Mac
 *      (Node 24.15, clock pinned; 32 hands 0.099 to 0.109 ms against 0.063 to 0.072 ms, the round's reset
 *      included): about 1.2 microseconds more per hand saved, the queue's own bookkeeping. BAR 2.5. One
 *      synchronous file call in the path (tens of microseconds) would read above 8.
 *   B. a hand HELD (the open-write ceiling here; a rest takes the same path): MEASURED 0.90 to 0.93 of the
 *      December 17 writer sending the same 512 hands (32 sent and 480 held against 512 sent). BAR 1.25: holding a
 *      hand does not cost the hand save more than sending one did.
 *   C. the writer and its spill make no synchronous file call, and nothing on the decision path imports them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';

const db = vi.hoisted(() => ({ opened: 0 }));
vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => ({
      upsert: () => ({
        // A request that is open and never answers inside the measured window, for both sides alike.
        abortSignal: () => {
          db.opened += 1;
          return new Promise(() => {});
        },
      }),
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: vi.fn(), reportError: vi.fn() }));

import { supabase } from './supabase/client.js';
import {
  HORSE_DECISION_RECORDS_IN_FLIGHT_MAX,
  HORSE_DECISION_RECORDS_TABLE,
  HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS,
  horseDecisionRecordsTally,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';
import {
  horseDecisionRecordRow,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';

const META = {
  playedAt: '2026-12-18T02:30:00.000Z',
  hasHuman: false,
  tournament: true,
  gameVariant: 'nlh',
  bigBlind: 200,
};
const ROSTER = Array.from({ length: 9 }, (_, i) => ({ userId: `h${i}`, isHorse: i !== 4 }));
// 8 Horse decisions: the measured average hand holds 8.2 (124,454 rows, 2026-12-17).
const RECORDS: PendingHorseDecisionRecord[] = Array.from({ length: 9 }, (_, i) => ({
  userId: `h${i}`,
  entry: { o: 3 + i, s: i + 1, a: i % 2 ? 'call' : 'fold', r: 'reference' },
}));
const IDS = Array.from(
  { length: 512 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
);

describe('LAW: holding a decision record costs the hand save no more than sending it did', () => {
  // One fixed instant for both sides: the writer and the December 17 reference read the same pinned clock, so
  // neither a ceiling's minute nor a rest can start inside a measured round.
  beforeAll(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 18, 2, 30, 0));
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  /** The synchronous work of one call of the writer as it stood on 2026-12-17 (#13571), line for line. */
  let inFlight = 0;
  let minuteStartedAt = 0;
  let minuteRows = 0;
  const restUntil = 0;
  function writerOfDecember17(handId: string): void {
    const row = horseDecisionRecordRow(handId, META, RECORDS, ROSTER);
    if (row === null) return;
    const now = Date.now();
    if (now < restUntil) return;
    if (now - minuteStartedAt >= 60_000) {
      minuteStartedAt = now;
      minuteRows = 0;
    }
    minuteRows += 1;
    inFlight += 1;
    void supabase
      .from(HORSE_DECISION_RECORDS_TABLE)
      .upsert(row, { onConflict: 'hand_id', ignoreDuplicates: true })
      .abortSignal(AbortSignal.timeout(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS));
  }

  it('A. a hand sent at once stays within the cost of the writer of December 17 (ratio under 2.5)', () => {
    const SENT = HORSE_DECISION_RECORDS_IN_FLIGHT_MAX;
    const subject = () => {
      resetHorseDecisionRecordsWriterForTest();
      for (let i = 0; i < SENT; i++) void writeHorseDecisionRecords(IDS[i], META, RECORDS, ROSTER);
    };
    const reference = () => {
      inFlight = 0;
      for (let i = 0; i < SENT; i++) writerOfDecember17(IDS[i]);
    };
    db.opened = 0;
    subject();
    // the subject really sent them all: nothing was held
    expect(db.opened).toBe(SENT);
    expect(horseDecisionRecordsTally().held).toBe(0);
    const cost = measureRelativeCost(subject, reference, { warmupRounds: 20, rounds: 60 });
    expect(cost.ratio, JSON.stringify(cost)).toBeLessThan(2.5);
  });

  it('B. a hand held costs no more than a hand sent (ratio under 1.25)', () => {
    const SENT = HORSE_DECISION_RECORDS_IN_FLIGHT_MAX;
    const HELD = IDS.length - SENT;
    const subject = () => {
      resetHorseDecisionRecordsWriterForTest();
      for (let i = 0; i < IDS.length; i++)
        void writeHorseDecisionRecords(IDS[i], META, RECORDS, ROSTER);
    };
    const reference = () => {
      inFlight = 0;
      for (let i = 0; i < IDS.length; i++) writerOfDecember17(IDS[i]);
    };
    db.opened = 0;
    subject();
    expect(db.opened).toBe(SENT);
    expect(horseDecisionRecordsTally()).toMatchObject({ held: HELD, heldInFlight: HELD });
    // 32 sent and 480 held, against 512 sent by the December 17 writer
    const cost = measureRelativeCost(subject, reference, { warmupRounds: 10, rounds: 40 });
    expect(cost.ratio, JSON.stringify(cost)).toBeLessThan(1.25);
    resetHorseDecisionRecordsWriterForTest();
  });

  it('C. no synchronous file call in the writer or its spill, and the decision path never imports them', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    for (const file of ['HorseDecisionRecords.ts', 'HorseDecisionRecordsSpill.ts']) {
      const src = readFileSync(join(here, file), 'utf8');
      expect(src, file).not.toMatch(/\b\w+Sync\s*\(/);
      expect(src, file).not.toMatch(/from 'node:(?:child_process|worker_threads|sqlite)'/);
    }
    expect(readFileSync(join(here, 'HorseDecisionRecordsSpill.ts'), 'utf8')).toContain(
      "import { promises as fs } from 'node:fs';"
    );
    // who imports the writer: the two hand saves, the /health payload and the process shutdown flush, and no other source file of the engine
    const root = join(here, '..');
    const importers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(path);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          if (
            /from '[./\w-]*\/HorseDecisionRecords(?:Spill)?\.js'/.test(readFileSync(path, 'utf8'))
          )
            importers.push(path.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(importers.sort()).toEqual([
      'GameServer.ts',
      'index.ts',
      'lightning/LightningHandHost.ts',
      'services/HorseDecisionRecords.ts',
      'services/supabase/handHistory.ts',
    ]);
  });
});

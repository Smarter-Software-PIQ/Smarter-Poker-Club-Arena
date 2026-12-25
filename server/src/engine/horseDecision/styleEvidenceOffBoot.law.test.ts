/**
 * styleEvidenceIsTheSameOnEveryWorker, OFF IS MAIN AT BOOT (lead-23 ruling 2026-12-18 on styleA23's open point 3: no
 * ungated load; the database is slower since the Dec 13 downsize). With the option off the decision worker's boot
 * step that this option touches (`exploit_reads`, workerRuntime.startOwnedServices; no other boot step changed)
 * issues exactly the database reads main's step issues (hydrateHorseExploitReads alone), call for call and argument
 * for argument, and files nothing into the style evidence floor. Switched on, the one added read is there (so this
 * law can see it). The file is PORTABLE: on a tree without the option (origin/main) it records main's own step, and
 * STYLE_OFF_BOOT_LOG=<file> writes the recorded off-boot reads, so the two trees' logs can be compared byte for byte.
 */
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  supabase: { from: mock.from },
}));

import { hydrateHorseExploitReads } from '../../services/HorseExploitHydrator.js';
import * as runtime from './workerRuntime.js';

const T0 = Date.parse('2026-12-17T18:00:00.000Z');
const hex = (n: number, w: number): string => n.toString(16).padStart(w, '0');
/** 3,600 hands over the last 60 hours (every second with a person), so both reads page past one page. */
const ROWS = Array.from({ length: 3600 }, (_, i) => ({
  id: `${hex(i + 1, 8)}-0000-4000-8000-${hex(i + 1, 12)}`,
  created_at: new Date(T0 - i * 60_000).toISOString().replace('Z', '+00:00'),
  table_id: `${hex((i % 13) + 1, 8)}-0000-4000-8000-000000000000`,
  hand_number: 10_000 - i,
  tournament_id: null,
  game_variant: i % 2 ? 'nlh' : 'plo4',
  players: [
    { userId: `${hex((i % 7) + 1, 8)}-0000-4000-8000-00000000000a`, seat: 1 },
    { userId: `${hex((i % 5) + 1, 8)}-0000-4000-8000-00000000000b`, seat: 2 },
  ],
  actions: [],
  winners: [],
  big_blind: 2,
  showdown: null,
  horse_exploit_dealt_count: 2,
  public_memory_domain: null,
  hole_cards: null,
  community_cards: null,
  community_cards2: null,
  bomb_pot: null,
  has_human: i % 2 === 0,
}));

/** hand_history that records every query as the chain of calls it was built from. */
function recordingSource(log: unknown[][]): void {
  mock.from.mockImplementation((table: string) => {
    const calls: unknown[] = [['from', table]];
    log.push(calls);
    const q = {
      human: false,
      limit: 1000,
      cursor: null as string | null,
      gte: null as string | null,
      lte: null as string | null,
    };
    const builder: Record<string, unknown> = {};
    const rec =
      (name: string, apply?: (...args: unknown[]) => void) =>
      (...args: unknown[]) => {
        calls.push([name, ...args]);
        apply?.(...args);
        return builder;
      };
    Object.assign(builder, {
      select: rec('select'),
      eq: rec('eq', (c, v) => {
        if (c === 'has_human' && v === true) q.human = true;
      }),
      gt: rec('gt', (_c, v) => (q.gte = String(v))),
      gte: rec('gte', (_c, v) => (q.gte = String(v))),
      lt: rec('lt'),
      lte: rec('lte', (_c, v) => (q.lte = String(v))),
      in: rec('in'),
      is: rec('is'),
      not: rec('not'),
      order: rec('order'),
      range: rec('range'),
      limit: rec('limit', (v) => (q.limit = Number(v))),
      or: rec('or', (v) => (q.cursor = String(v))),
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        let pool = ROWS.filter(
          (r) =>
            (!q.human || r.has_human) &&
            (!q.gte || Date.parse(r.created_at) > Date.parse(q.gte)) &&
            (!q.lte || Date.parse(r.created_at) <= Date.parse(q.lte))
        );
        if (q.cursor) {
          const at = /created_at\.lt\.([^,]+),/.exec(q.cursor)?.[1];
          if (at) pool = pool.filter((r) => r.created_at < at);
        }
        calls.push(['returned', Math.min(pool.length, q.limit)]);
        return Promise.resolve({ data: pool.slice(0, q.limit), error: null }).then(resolve, reject);
      },
    });
    return builder;
  });
}

type Rt = typeof runtime & {
  bootExploitReadsAndStyleEvidenceFloor?: (arming: unknown) => Promise<unknown>;
  styleEvidenceFloorArming?: (floor: unknown) => {
    useSwitchProbe(p: () => boolean): unknown;
    floor: { stats(): Record<string, number> };
  };
};
const rt = runtime as Rt;
/** This tree's `exploit_reads` boot step with the switch as given (main: its own step, the switch is not read). */
async function bootStep(
  switchOn: boolean
): Promise<{ reads: unknown[][]; floor: Record<string, number> | null }> {
  const reads: unknown[][] = [];
  recordingSource(reads);
  if (!rt.bootExploitReadsAndStyleEvidenceFloor || !rt.styleEvidenceFloorArming) {
    await hydrateHorseExploitReads();
    return { reads, floor: null };
  }
  const { HorseStyleEvidenceFloor } = await import('./styleEvidenceFloor.js');
  const arming = rt.styleEvidenceFloorArming(new HorseStyleEvidenceFloor(() => T0));
  arming.useSwitchProbe(() => switchOn);
  await rt.bootExploitReadsAndStyleEvidenceFloor(arming);
  return { reads, floor: arming.floor.stats() };
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockImplementation(() => T0 + 60_000);
  mock.from.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe('styleEvidenceIsTheSameOnEveryWorker off at boot is main', () => {
  it("with the option off the exploit_reads boot step issues exactly main's database reads and files nothing", async () => {
    const off = await bootStep(false);
    if (process.env.STYLE_OFF_BOOT_LOG)
      writeFileSync(process.env.STYLE_OFF_BOOT_LOG, JSON.stringify(off.reads, null, 1) + '\n');
    // main's step on this tree: hydrateHorseExploitReads with nothing else (the hydrator's only change asks the sink
    // after every read has run)
    const mainReads: unknown[][] = [];
    recordingSource(mainReads);
    await hydrateHorseExploitReads();
    expect(off.reads).toEqual(mainReads);
    expect(off.reads.length).toBeGreaterThan(1);
    if (off.floor)
      expect(off.floor).toEqual({
        filed: 0,
        duplicate: 0,
        seeded: 0,
        shed: 0,
        rows: 0,
        journal: 0,
        handKeys: 0,
      });
  }, 120_000);

  it.runIf(Boolean(rt.bootExploitReadsAndStyleEvidenceFloor))(
    'switched on, the one added read (the newest floor hands whoever was dealt) is issued after main reads, and nothing else changes',
    async () => {
      const off = await bootStep(false);
      const on = await bootStep(true);
      expect(on.reads.slice(0, off.reads.length)).toEqual(off.reads);
      const added = on.reads.slice(off.reads.length);
      expect(added.length).toBeGreaterThan(0);
      for (const q of added) {
        expect(q[0]).toEqual(['from', 'hand_history']);
        expect(JSON.stringify(q)).toContain('has_human');
        expect(q.some((c) => (c as unknown[])[0] === 'eq')).toBe(false);
      }
    },
    120_000
  );
});

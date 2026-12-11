/**
 * LAW (lead-19 record19 2026-12-11; omahaBetReadIsLifetime's load): a game's lifetime chain reads ONLY its game's
 * stored hands, so its load time grows with its own lifetime, not every game's.
 *
 * Before: each per-game chain paged fn_horse_own_record_page (every family) and dropped the other games' rows; on the
 * Dec 11 volume that is about 55 MB a chain, 9.2 s at the start-up law's 6 MB/s link (OpponentHudBootFamilies), and at
 * three times the volume 27.6 s, past HUD_READY_DEADLINE_MS (15 s). Now readOwnRecordPage(..., family) calls
 * fn_horse_own_record_family_page (migration with the (family, accepted_at, hand_key) index) and, until it is
 * installed, falls back to the shared page (the worker keeps its game's rows and moves the cursor on the page's last
 * row, as before).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
let familyFnInstalled = true;
const ROWS = [
  {
    hand_key: 'a',
    family: 'plo4',
    accepted_at: '2026-11-01T00:00:00Z',
    speed: null,
    version: 1,
    increments: { o: [] },
  },
  {
    hand_key: 'b',
    family: 'plo5',
    accepted_at: '2026-11-01T00:00:01Z',
    speed: null,
    version: 1,
    increments: { o: [] },
  },
  {
    hand_key: 'c',
    family: 'nlh',
    accepted_at: '2026-11-01T00:00:02Z',
    speed: null,
    version: 1,
    increments: { h: {} },
  },
];
vi.mock('./supabase.js', () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'fn_horse_own_record_family_page')
        return familyFnInstalled
          ? { data: ROWS.filter((r) => r.family === args.p_family), error: null }
          : { data: null, error: { message: 'function does not exist' } };
      return { data: ROWS, error: null };
    },
  },
}));
const { readOwnRecordPage, OWN_RECORD_PAGE_ROWS } = await import('./HorseOwnRecordStore.js');

beforeEach(() => {
  calls.length = 0;
  familyFnInstalled = true;
});

describe("a game's lifetime chain reads only its game's record page", () => {
  it('with a family: the family page, with p_family, and only that game comes back', async () => {
    const got = await readOwnRecordPage(0, 1e15, null, OWN_RECORD_PAGE_ROWS, 'plo5');
    expect(calls.map((c) => c.fn)).toEqual(['fn_horse_own_record_family_page']);
    expect(calls[0]!.args.p_family).toBe('plo5');
    expect(got!.map((r) => r.family)).toEqual(['plo5']);
  });

  it('not installed yet: falls back to the shared page (the worker keeps its game and moves the cursor)', async () => {
    familyFnInstalled = false;
    const got = await readOwnRecordPage(0, 1e15, null, OWN_RECORD_PAGE_ROWS, 'plo4');
    expect(calls.map((c) => c.fn)).toEqual([
      'fn_horse_own_record_family_page',
      'fn_horse_own_record_page',
    ]);
    expect(got!.length).toBe(3);
  });

  it('without a family (the long layer): the shared page, unchanged', async () => {
    await readOwnRecordPage(0, 1e15, null);
    expect(calls.map((c) => c.fn)).toEqual(['fn_horse_own_record_page']);
  });

  it("the worker's lifetime chain names its game to the production read", () => {
    const src = readFileSync(join(__dirname, '../engine/horseDecision/workerRuntime.ts'), 'utf8');
    expect(src).toContain(
      "readOwnRecordPage(f, t, a, l, c === 'plo4' || c === 'plo5' ? c : undefined)"
    );
    expect(src).toContain('await read(0, throughMs, after, OWN_RECORD_PAGE_ROWS, game)');
  });

  it('the start-up model at three times the Dec 11 volume: a game chain inside 15 s, the shared page past it', () => {
    // measured 2026-12-11 (record19/src/startup.mts): stored rows of the lifetime export, 1,080 B a row; build 80 ms
    // (PLO4, 9,955 rows) and 141 ms (PLO5, 22,345 rows); NLH 18,827 people cash hands taken at the same row size
    const B = 1080;
    const MBps = 6e6;
    const rows = { plo4: 9955 * 3, plo5: 22345 * 3, nlh: 18827 * 3 };
    const buildMs = { plo4: 80 * 3, plo5: 141 * 3 };
    const all = rows.plo4 + rows.plo5 + rows.nlh;
    for (const g of ['plo4', 'plo5'] as const) {
      const own = (rows[g] * B) / MBps + buildMs[g] / 1000;
      const shared = (all * B) / MBps + buildMs[g] / 1000;
      expect(own, g).toBeLessThan(15);
      expect(shared, g).toBeGreaterThan(15);
    }
  });
});

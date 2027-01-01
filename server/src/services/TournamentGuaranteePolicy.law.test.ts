import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduledTournamentService } from './ScheduledTournamentService.js';
import { supabase } from './supabase.js';
afterEach(() => vi.restoreAllMocks());
import { readFileSync } from 'node:fs';
import {
  withReducedTournamentGuarantee as apply,
  GUARANTEE_REDUCTION_START_MS as start,
} from './TournamentGuaranteePolicy.js';
const MIDWAY = 'fade0000-0000-0000-0000-000000000001';
const DIAMOND_ARENA = '002c2d27-9584-4e52-835a-bb2be148fc81';
const base = {
  club_id: MIDWAY,
  union_id: MIDWAY as string | null,
  name: 'Nightly 10K (NLH)',
  guaranteed_prize: 10000,
  buy_in_amount: 32,
  buy_in_fee: 3,
  start_time: new Date(start).toISOString(),
  starting_chips: 20000,
};
describe('November midnight tournament guarantee reduction', () => {
  it('halves the fresh guarantee at the Chicago cutoff and preserves all other terms', () => {
    expect(apply({ ...base, start_time: new Date(start - 1).toISOString() }).guaranteed_prize).toBe(
      10000
    );
    expect(apply(base)).toEqual({ ...base, name: 'Nightly 5,000 (NLH)', guaranteed_prize: 5000 });
    expect(base.guaranteed_prize).toBe(10000);
  });
  it('keeps the exact nightly 35-chip rebuy schedule at 10K', () => {
    expect(apply({ ...base, schedule_id: '099ac5a4-c866-4acb-917c-31337bf468b1' })).toEqual({
      ...base,
      schedule_id: '099ac5a4-c866-4acb-917c-31337bf468b1',
    });
    expect(apply({ ...base, schedule_id: 'another-schedule' }).guaranteed_prize).toBe(5000);
  });
  it('uses 1,500 for both 1,200 and 1,250 reduced guarantees without touching stacks', () => {
    for (const original of [2400, 2500]) {
      const result = apply({ ...base, guaranteed_prize: original, name: `${original} GTD` });
      expect(result.guaranteed_prize).toBe(1500);
      expect(result.name).toBe('1,500 GTD');
      expect(result.starting_chips).toBe(20000);
    }
    expect(apply({ ...base, guaranteed_prize: 3000 }).guaranteed_prize).toBe(1500);
    expect(
      apply({ ...base, guaranteed_prize: 500, schedule_id: '39518fc3-ee0b-4e45-83ae-3619aa9a5c07' })
        .guaranteed_prize
    ).toBe(500);
  });
  it('preserves the 200 entry 25k guarantee, but not other 200 entry amounts', () => {
    expect(
      apply({ ...base, buy_in_amount: 180, buy_in_fee: 20, guaranteed_prize: 25000 })
        .guaranteed_prize
    ).toBe(25000);
    expect(
      apply({ ...base, buy_in_amount: 180, buy_in_fee: 20, guaranteed_prize: 40000 })
        .guaranteed_prize
    ).toBe(20000);
  });
  it('halves free-entry guarantees too and leaves zero alone', () => {
    expect(
      apply({ ...base, buy_in_amount: 0, buy_in_fee: 0, guaranteed_prize: 250 }).guaranteed_prize
    ).toBe(125);
    expect(apply({ ...base, guaranteed_prize: 0 }).guaranteed_prize).toBe(0);
  });
  it('leaves the Midway daily Free Buy guarantees as the owner authored them (2026-11-04)', () => {
    const midway = 'fade0000-0000-0000-0000-000000000001';
    const freeBuy = {
      ...base,
      name: 'Afternoon Free Buy (NLH)',
      club_id: midway,
      union_id: midway,
      tournament_type: 'MTT',
      free_buy: true,
      buy_in_amount: 0,
      buy_in_fee: 0,
      guaranteed_prize: 500,
    };
    expect(apply(freeBuy)).toBe(freeBuy);
    expect(apply({ ...freeBuy, union_id: null, club_id: DIAMOND_ARENA }).guaranteed_prize).toBe(
      250
    );
  });
  it('puts the guarantee a club owner typed on the board, in a union or on its own', () => {
    const club_id = '11111111-2222-4333-8444-555555555555';
    for (const union_id of [null, '99999999-2222-4333-8444-555555555555']) {
      const owned = { ...base, club_id, union_id, name: 'Friday 1K GTD', guaranteed_prize: 1000 };
      expect(apply(owned)).toBe(owned);
    }
    expect(apply({ ...base, club_id }).guaranteed_prize).toBe(5000);
  });
  it('updates guarantee labels without changing entry prices or stack amounts', () => {
    const result = apply({
      ...base,
      guaranteed_prize: 5000,
      name: '40 Chip Freezeout - 5K GTD (NLH)',
      short_description: '5K GTD | 20K Stack | 8 Min Levels',
    });
    expect(result.name).toBe('40 Chip Freezeout - 2,500 GTD (NLH)');
    expect(result.short_description).toBe('2,500 GTD | 20K Stack | 8 Min Levels');
  });
  it('uses unchanged schedule identity so reduced 5K cannot match the separate 2.5K event', () => {
    const source = readFileSync(
      new URL('./ScheduledTournamentService.ts', import.meta.url),
      'utf8'
    );
    expect(source).toContain(".from('tournament_schedules').select('id').eq('name', name)");
    const live = source.slice(
      source.indexOf('private async resolveSatelliteTarget('),
      source.indexOf('// RESTART-EVERY')
    );
    expect(live.match(/query\.in\('schedule_id', targetSchedules\)/g)).toHaveLength(2);
    expect(live).not.toContain('guaranteeTargetNameFilter');
  });
  it('queries the original schedule ID after its displayed guarantee has changed', async () => {
    const ids: unknown[][] = [];
    const scheduleQuery: any = {
      select: vi.fn(() => scheduleQuery),
      eq: vi.fn(() => scheduleQuery),
      then: (resolve: any) =>
        Promise.resolve({ data: [{ id: 'original-five-k-schedule' }], error: null }).then(resolve),
    };
    const eventQuery: any = {
      select: vi.fn(() => eventQuery),
      eq: vi.fn(() => eventQuery),
      in: vi.fn((...args: unknown[]) => {
        ids.push(args);
        return eventQuery;
      }),
      gt: vi.fn(() => eventQuery),
      order: vi.fn(() => eventQuery),
      limit: vi.fn(() => eventQuery),
      maybeSingle: vi.fn(async () => ({
        data: {
          id: 'same-target',
          name: '40 Chip Freezeout - 2.5K GTD (NLH)',
          start_time: '2026-11-03T06:00:00Z',
        },
        error: null,
      })),
    };
    vi.spyOn(supabase, 'from').mockImplementation((table: string) =>
      table === 'tournament_schedules' ? scheduleQuery : eventQuery
    );
    const result = await (new ScheduledTournamentService() as any).cancelledSatelliteTarget(
      { club_id: 'club', union_id: 'union' },
      '40 Chip Freezeout - 5K GTD (NLH)',
      new Date('2026-11-02T06:00:00Z')
    );
    expect(scheduleQuery.eq).toHaveBeenCalledWith('name', '40 Chip Freezeout - 5K GTD (NLH)');
    expect(scheduleQuery.eq).toHaveBeenCalledWith('union_id', 'union');
    expect(ids).toContainEqual(['schedule_id', ['original-five-k-schedule']]);
    expect(result.id).toBe('same-target');
  });
  it('applies after the fixed/weekly row builder and before Diamond pricing or admission', () => {
    const source = readFileSync(
      new URL('./ScheduledTournamentService.ts', import.meta.url),
      'utf8'
    );
    const begin = source.indexOf('private async spawnInstance(');
    const body = source.slice(begin, source.indexOf('private async spawnDiamondInstance', begin));
    expect(body.indexOf('withReducedTournamentGuarantee(')).toBeGreaterThan(
      body.indexOf('await this.buildInsertRow(')
    );
    expect(body.indexOf('withReducedTournamentGuarantee(')).toBeLessThan(
      body.indexOf('diamondSpawnConfig(')
    );
  });
  it('writes the reduced guarantee as the exact figure, never abbreviated (Dan 2026-11-13)', () => {
    const named = (name: string, guaranteed_prize: number) =>
      apply({ ...base, name, guaranteed_prize }).name;
    expect(named('Sunday 50K Guarantee', 50000)).toBe('Sunday 25,000 Guarantee');
    expect(named('Main Event 25,000 GTD', 25000)).toBe('Main Event 12,500 GTD');
    expect(named('Free Roll 250 Chip Guarantee', 250)).toBe('Free Roll 125 Chip Guarantee');
    expect(named('Odd 251 GTD', 251)).toBe('Odd 125.5 GTD');
    // A figure that is not this guarantee is left as authored.
    expect(named('1,500 GTD Bonus And 500 GTD Side', 500)).toBe('1,500 GTD Bonus And 250 GTD Side');
    expect(named('Nightly 10K - 20K Stack', 10000)).toBe('Nightly 5,000 - 20K Stack');
  });
});

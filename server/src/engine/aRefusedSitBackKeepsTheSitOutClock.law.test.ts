/**
 * A SIT-BACK THE DATABASE REFUSED IS NOT A SIT-BACK (2026-12-18).
 *
 * LIGHTNING_STRANDED_ANCHOR_SEAT, NLH 1.00/2.00 Lightning, 4:14:51 PM to
 * 5:02:00 PM Chicago: horse be61d864 was on a HorseSessionRotator step-away
 * when its game turned Lightning (the conversion enters only seats that are
 * playing), so its anchor seat had no pool session. When the step-away ended,
 * engine.sitOut(false) set memory to playing first, and fn_cash_seat_sitout
 * refused the I'm Back with SESSION_CHANGED (P2S02). The row stayed sitting
 * out, memory said playing, and the parked anchor's five-minute sit-out clock
 * never saw an expired sit-out: nothing stood the seat up for 47 minutes.
 *
 * Two halves, both pinned here:
 *   1. the engine puts memory back to what the row says on a declared refusal
 *      (ServerTableEngineBase.restoreRefusedSitBack), so the ordinary clock
 *      runs and cashes the seat out;
 *   2. the database no longer refuses that I'm Back: a sitting-out anchor with
 *      no pool session is entered through fn_lightning_pool_enter
 *      (20261219020347), and only a refusal of that door raises.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from './ServerTableEngine.js';
import { DisconnectEngine } from './DisconnectEngine.js';
import { supabase } from '../services/supabase/client.js';
import { deadlineScheduler } from './DeadlineScheduler.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const CLUSTER = '66666666-6666-4666-8666-666666666666';
const HORSE = '22222222-2222-4222-8222-222222222222';
const OCCUPANCY = '33333333-3333-4333-8333-333333333333';
const POOL = '55555555-5555-4555-8555-555555555555';

let engine: any;
let answer: { code?: string; message: string } | null;
let calls: boolean[];

// One fixed instant: the sit-out clock is judged against it, never the wall clock.
const NOW = Date.UTC(2026, 11, 18, 22, 16, 0);

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  answer = null;
  calls = [];
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    // signalPlayerTimeout and other side calls are not under test here.
    if (name !== 'fn_cash_seat_sitout') return { data: null, error: null };
    calls.push(args.p_sitting_out);
    if (answer) return { data: null, error: answer };
    const out = args.p_sitting_out;
    return {
      data: {
        seat: {
          table_id: TABLE,
          user_id: HORSE,
          occupancy_id: OCCUPANCY,
          left_at: null,
          leave_pending: false,
          is_sitting_out: out,
          sit_out_at: out ? '2026-12-18T22:14:02.000Z' : null,
        },
        pool_session_id: POOL,
        cluster_id: CLUSTER,
        sitting_out: out,
        blind_off: false,
        hands_remaining: 0,
      },
      error: null,
    };
  }) as any);
  // A parked anchor of a Cluster that is Lightning.
  engine = new ServerTableEngine(TABLE) as any;
  engine.tableInfo = {
    id: TABLE,
    game_type: 'cash',
    club_id: 'club',
    cluster_id: CLUSTER,
    big_blind: 2,
    max_players: 6,
  };
  engine.dealingHaltLock = true;
  engine.dealingHaltReason = 'lightning';
  engine.handController = null;
  engine.seatedPlayers = [
    { user_id: HORSE, occupancy_id: OCCUPANCY, stack: 514.12, seat_number: 3, is_horse: true },
  ];
  engine.dealtInUserIds.add(HORSE);
  engine.hub = { emitEvent: vi.fn(), publish: vi.fn() };
  vi.spyOn(engine.chipContinuity, 'evaluate').mockResolvedValue([]);
  engine.broadcastCurrentState = vi.fn();
  // The step-away: sitting out in memory (and in the row).
  engine.disconnectEngine.registerPlayer(TABLE, HORSE);
  engine.disconnectEngine.sitOut(TABLE, HORSE, 'voluntary');
});

afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.restoreAllMocks();
});

const state = () => engine.disconnectEngine.getState(TABLE, HORSE);

describe('a sit-back the database refused leaves the seat on the sit-out clock', () => {
  it('SESSION_CHANGED (no pool session): memory goes back to sitting out', async () => {
    await flush();
    answer = { code: 'P2S02', message: 'SESSION_CHANGED' };
    const res = engine.sitOut(HORSE, false);
    expect(res.success).toBe(true); // the horse path is synchronous; the row answers later
    await flush();
    // The I'm Back that was refused, then the sit-out that puts memory back.
    expect(calls.slice(-2)).toEqual([false, true]);
    expect(state().isSittingOut).toBe(true);
    // ... and the parked anchor's five-minute clock can now expire it.
    state().sitOutSince = NOW - DisconnectEngine.SITOUT_MAX_MS - 1_000;
    expect(
      engine.disconnectEngine.tickSitOutsAndCollectEvictions(TABLE, [HORSE], { countOrbit: false })
    ).toContain(HORSE);
  });

  it('a responsible-gaming refusal (P2S01) is treated the same', async () => {
    await flush();
    answer = { code: 'P2S01', message: 'RG_LIMIT' };
    engine.sitOut(HORSE, false);
    await flush();
    expect(state().isSittingOut).toBe(true);
  });

  it('an accepted sit-back stays sat back in', async () => {
    await flush();
    engine.sitOut(HORSE, false);
    await flush();
    expect(calls.at(-1)).toBe(false);
    expect(state().isSittingOut).toBe(false);
  });

  it('an undeclared failure (network, unknown outcome) changes nothing', async () => {
    await flush();
    answer = { message: 'fetch failed' };
    engine.sitOut(HORSE, false);
    await flush();
    expect(state().isSittingOut).toBe(false);
  });

  it('a seat that has since changed hands is not touched', async () => {
    await flush();
    answer = { code: 'P2S02', message: 'SESSION_CHANGED' };
    engine.sitOut(HORSE, false);
    engine.seatedPlayers = [];
    await flush();
    expect(state().isSittingOut).toBe(false);
  });
});

describe('20261219020347: a sitting-out Lightning anchor rejoins the pool on I am back', () => {
  const dir = resolve(__dirname, '../../../supabase/migrations');
  const file = readdirSync(dir).find((f) =>
    f.startsWith('20261219020347_a_sitting_out_lightning_anchor_rejoins_the_pool_on_im_back')
  );
  const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';

  it('exists, proves itself on line 1, and pins its pre-image and the door it calls', () => {
    expect(file).toBeTruthy();
    expect(sql.split('\n')[0]).toMatch(/^-- @live-proof: /);
    // Production records 20261219002107 as "scheduled_job_watch": never that version.
    expect(dir && readdirSync(dir).some((f) => f.startsWith('20261219002107_'))).toBe(false);
    expect(sql).toContain("old_hash constant text := 'd95782478bbc68e0ddbe7bef14202714'");
    expect(sql).toContain("door_hash constant text := '06e7a46998d41e36792f61bcf4b5066a'");
    expect(sql).toContain('sitback_pool_postimage_changed');
    expect(sql).toContain('sitback_pool_authority_moved');
  });

  it('the old unconditional refusal is the text it replaces, and is not in the new branch', () => {
    const aNew = sql.slice(sql.indexOf('a_new constant text'), sql.indexOf('b_old constant text'));
    expect(sql).toContain(
      "IF pool_id IS NULL THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\\n';"
    );
    expect(aNew).not.toContain('IF pool_id IS NULL THEN RAISE');
    expect(aNew).toContain('NOT coalesce(seat.is_sitting_out, false)');
    expect(aNew).toContain('fn_cash_game_barred_seconds(cluster, p_user_id) IS NOT NULL');
  });

  it('enters through fn_lightning_pool_enter and raises only when that door refuses', () => {
    const cNew = sql.slice(sql.indexOf('c_new constant text'), sql.indexOf('meta jsonb;'));
    expect(cNew).toContain('IF NOT p_sitting_out AND pool_id IS NULL THEN');
    expect(cNew).toContain('pool_id := public.fn_lightning_pool_enter(seat.id);');
    expect(cNew).toContain(
      "IF pool_id IS NULL THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;"
    );
    // The stop withdrawal still runs for a seat that has an open pool session.
    const bNew = sql.slice(sql.indexOf('b_new constant text'), sql.indexOf('c_old constant text'));
    expect(bNew).toContain('IF pool_id IS NOT NULL THEN');
    expect(bNew).toContain('SET stop_requested_at=NULL');
  });

  it('keeps who may call it', () => {
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_cash_seat_sitout\(uuid, uuid, uuid, boolean\) FROM PUBLIC, anon, authenticated;/
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_cash_seat_sitout\(uuid, uuid, uuid, boolean\) TO service_role;/
    );
  });
});

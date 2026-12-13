/**
 * REAL ServerTableEngine + LightningRegistry + LightningPresenceReporter <-> POSTGRESQL 17 E2E (2026-12-13).
 *
 * Opt-in via `scripts/qualify-lightning-engine-e2e.mjs` (sets CA_LIGHTNING_E2E_PG_* against an
 * isolated throwaway PG 17 socket containing the real Lightning, Hit-and-Run, and occupancy-bound
 * cashout migrations). Skipped cleanly on plain Vitest shards without PostgreSQL.
 *
 * ZERO mocked SQL RPCs: `supabase.rpc` and `supabase.from` execute real parameterized SQL against
 * PostgreSQL 17 via `pg.Pool`.
 *
 * Proves the complete end-to-end solrac719 lifecycle:
 *   1. `must_move -> lightning` conversion with ZERO Lightning room WebSocket for hero;
 *   2. Real `ServerTableEngine.reportAbsentLightningPlayersWithoutSocket()` -> coalesced
 *      `LightningRegistry.unstampedPoolSessions` -> real `LightningPresenceReporter` -> real
 *      `fn_lightning_presence_report` stamps `disconnected_at` in PostgreSQL 17 (and records the
 *      stamped player ID so a second sweep skips redundant DB reads);
 *   3. Real `fn_lightning_reap_expired_disconnects` flips `hr_blind_off = true` while preserving
 *      the open pool session and slot;
 *   4. Real `fn_lightning_player_legality` + `fn_lightning_blind_off_players` + `fn_cash_session_evaluate`
 *      deal and settle the 7 remaining owed hands (only as blind-off while disconnected);
 *   5. Real `ServerTableEngine.refreshAnchorContinuity()` -> `restoreBlindOffFromSessions()` ->
 *      `releaseLeavesHeldByClock()` -> real `atomicCashoutVoluntary` -> real
 *      `fn_cashout_seat_occupancy` -> real `atomic_seat_cashout_locked` -> real
 *      `atomic_credit_wallet_and_log`;
 *   6. Verifies exact PostgreSQL 17 ledger truth: `table_seats.left_at IS NOT NULL`,
 *      `lightning_pool_session.exited_at IS NOT NULL`, `seat_cashout_receipts` row exists for the
 *      exact occupancy with stack 74.86, and `club_members.chip_balance` credited from 100.00 to
 *      174.86 to the exact cent.
 *   7. Also proves `LightningRegistry.notifyRoomAway` (`POST /away`) stamps `disconnected_at`
 *      immediately through real `fn_lightning_presence_report` in PG 17.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const pgHost = process.env.CA_LIGHTNING_E2E_PG_HOST;
const pgPort = Number(process.env.CA_LIGHTNING_E2E_PG_PORT || '5432');
const pgUser = process.env.CA_LIGHTNING_E2E_PG_USER || 'postgres';
const pgDb = process.env.CA_LIGHTNING_E2E_PG_DB || 'e2e';

const ALLOWED_TABLES = new Set([
  'cash_games',
  'lightning_pool_session',
  'table_seats',
  'cash_player_session',
  'seat_cashout_receipts',
  'club_members',
]);
const ALLOWED_RPCS = new Set([
  'fn_lightning_presence_report',
  'fn_lightning_reap_expired_disconnects',
  'fn_cash_session_evaluate',
  'fn_cash_session_set_blind_off',
  'fn_cashout_seat_occupancy',
  'fn_request_seat_departure',
  'fn_get_seat_cashout_receipt',
  'fn_lightning_hand_view_access',
  'fn_lightning_owed_leave_returns_to_pool',
  'fn_owed_leave_plays_on_in_game',
  'fn_offer_open_seat',
]);
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

let pool: pg.Pool | null = null;
const observedFromTables: string[] = [];
const observedRpcs: string[] = [];

function checkIdent(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return name;
}

function buildPgSupabaseClient() {
  return {
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      if (!pool) throw new Error('PG17 pool not initialized');
      if (!ALLOWED_RPCS.has(fn)) {
        if (fn === 'fn_offer_open_seat') return { data: { ok: false }, error: null };
        throw new Error(`Unexpected RPC in PG17 E2E: ${fn}`);
      }
      observedRpcs.push(fn);
      const keys = Object.keys(args).filter((k) => args[k] !== undefined);
      const params: unknown[] = [];
      const namedArgs = keys.map((k) => {
        checkIdent(k);
        const val = args[k];
        if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
          params.push(JSON.stringify(val));
          return `${k} => $${params.length}::jsonb`;
        }
        if (Array.isArray(val)) {
          const allUuidStrings = val.every((v) => typeof v === 'string');
          if (allUuidStrings) {
            params.push(val);
            return `${k} => $${params.length}::uuid[]`;
          }
          params.push(JSON.stringify(val));
          return `${k} => $${params.length}::jsonb`;
        }
        params.push(val);
        return `${k} => $${params.length}`;
      });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('test.engine', 'true', true)");
        const sql = `SELECT public.${checkIdent(fn)}(${namedArgs.join(', ')}) AS res`;
        const res = await client.query(sql, params);
        await client.query('COMMIT');
        return { data: res.rows[0]?.res ?? null, error: null };
      } catch (err: any) {
        await client.query('ROLLBACK').catch(() => undefined);
        return {
          data: null,
          error: {
            message: err?.message ?? String(err),
            code: err?.code,
            details: err?.detail,
          },
        };
      } finally {
        client.release();
      }
    },

    from(table: string) {
      if (!ALLOWED_TABLES.has(table)) {
        throw new Error(`Unexpected table query in PG17 E2E: ${table}`);
      }
      let selectCols = '*';
      let mode: 'select' | 'update' = 'select';
      let updatePatch: Record<string, unknown> = {};
      const whereParts: string[] = [];
      const params: unknown[] = [];
      let singleMode: 'many' | 'maybeSingle' = 'many';
      let orderSql = '';
      let rangeBounds: { from: number; to: number } | null = null;

      const execute = async () => {
        if (!pool) throw new Error('PG17 pool not initialized');
        observedFromTables.push(table);
        const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('test.engine', 'true', true)");
          let sql: string;
          if (mode === 'update') {
            const setCols = Object.keys(updatePatch).map((col) => {
              checkIdent(col);
              params.push(updatePatch[col]);
              return `${col} = $${params.length}`;
            });
            sql = `UPDATE public.${checkIdent(table)} SET ${setCols.join(', ')}${whereSql} RETURNING *`;
          } else {
            const cols = selectCols
              .split(',')
              .map((c) => c.trim())
              .map((c) => (c === '*' ? '*' : checkIdent(c)))
              .join(', ');
            let limitSql = '';
            if (rangeBounds) {
              const limit = Math.max(0, rangeBounds.to - rangeBounds.from + 1);
              const offset = Math.max(0, rangeBounds.from);
              limitSql = ` LIMIT ${limit} OFFSET ${offset}`;
            }
            sql = `SELECT ${cols} FROM public.${checkIdent(table)}${whereSql}${orderSql}${limitSql}`;
          }
          const res = await client.query(sql, params);
          await client.query('COMMIT');
          if (singleMode === 'maybeSingle') {
            return { data: res.rows[0] ?? null, error: null };
          }
          return { data: res.rows, error: null };
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => undefined);
          return {
            data: null,
            error: { message: err?.message ?? String(err), code: err?.code },
          };
        } finally {
          client.release();
        }
      };

      const chain: any = {
        select(cols = '*') {
          selectCols = cols;
          return chain;
        },
        update(patch: Record<string, unknown>) {
          mode = 'update';
          updatePatch = patch;
          return chain;
        },
        eq(col: string, val: unknown) {
          checkIdent(col);
          params.push(val);
          whereParts.push(`${col} = $${params.length}`);
          return chain;
        },
        in(col: string, vals: unknown[]) {
          checkIdent(col);
          params.push(vals);
          whereParts.push(`${col} = ANY($${params.length})`);
          return chain;
        },
        is(col: string, val: null | boolean) {
          checkIdent(col);
          if (val === null) whereParts.push(`${col} IS NULL`);
          else whereParts.push(`${col} IS ${val ? 'TRUE' : 'FALSE'}`);
          return chain;
        },
        not(col: string, op: string, val: unknown) {
          checkIdent(col);
          if (op === 'is' && val === null) whereParts.push(`${col} IS NOT NULL`);
          else throw new Error(`Unsupported .not(${col}, ${op}, ${String(val)})`);
          return chain;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          checkIdent(col);
          orderSql = ` ORDER BY ${col} ${opts?.ascending === false ? 'DESC' : 'ASC'}`;
          return chain;
        },
        range(from: number, to: number) {
          if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) {
            throw new Error(`Invalid .range(${from}, ${to})`);
          }
          rangeBounds = { from, to };
          return chain;
        },
        maybeSingle() {
          singleMode = 'maybeSingle';
          return execute();
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

const pgSupabase = buildPgSupabaseClient();

vi.mock('../services/supabase/client.js', () => ({
  supabase: pgSupabase,
  maintenanceSupabase: pgSupabase,
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
vi.mock('../services/financialPush.js', () => ({
  pushFinancialUpdate: vi.fn(),
}));

const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('../engine/ServerTableEngineDealing.js');
const { deadlineScheduler } = await import('../engine/DeadlineScheduler.js');
const { LightningRegistry } = await import('./LightningRegistry.js');
const { LightningPresenceReporter } = await import('./LightningPresenceReporter.js');
const { setLightningAnchorAbsenceSink } = await import('./LightningEngineInputDevice.js');

const CLUB = 'c0000000-0000-4000-8000-000000000001';
const CLUSTER = '70000000-0000-4000-8000-000000000001';
const TABLE = '30000000-0000-4000-8000-000000000001';
const HERO = '10000000-0000-4000-8000-000000000001';
const HALT = '2026-01-01T02:08:53.548Z';
// Fixed instant strictly in the past so fn_lightning_presence_report's LEAST(p_now, clock_timestamp()) accepts it.
const FIXED_NOW = Date.UTC(2026, 0, 1, 2, 10, 0);

async function sql<T extends pg.QueryResultRow = any>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  if (!pool) throw new Error('PG17 pool not initialized');
  const res = await pool.query<T>(text, params);
  return res.rows;
}

describe.skipIf(!pgHost)('real ServerTableEngine + LightningRegistry <-> PostgreSQL 17 E2E', () => {
  let clock = FIXED_NOW;

  beforeAll(async () => {
    pool = new pg.Pool({
      host: pgHost,
      port: pgPort,
      user: pgUser,
      database: pgDb,
      max: 4,
    });
    const ver = await sql<{ version: string }>('SELECT version()');
    expect(ver[0].version).toContain('PostgreSQL 17');
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
      pool = null;
    }
  });

  beforeEach(async () => {
    clock = FIXED_NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    observedFromTables.length = 0;
    observedRpcs.length = 0;
    await sql(`
      TRUNCATE clubs, cash_games, cash_cluster_epoch, tables, table_seats,
        seat_departure_requests, seat_cashout_receipts, cash_player_session,
        lightning_pool_session, lightning_pool_slot, lightning_instance,
        lightning_reservation, lightning_hand_player, cash_cluster_events,
        responsible_gaming_limits, club_members, wallets, wallet_transactions,
        chip_transactions, wallet_credit_idempotency, session_closes;
    `);
  });

  afterEach(() => {
    deadlineScheduler.cancelAll(TABLE);
    setLightningAnchorAbsenceSink(null);
    vi.restoreAllMocks();
  });

  async function seedMustMoveAndConvertToLightning() {
    // 1. Seed cluster in MUST MOVE mode first with 6 seated players (hero up +14.86, 3 of 10 hands played).
    await sql(`INSERT INTO clubs(id, hit_run_enabled, hit_run_hands) VALUES ($1, true, 10)`, [
      CLUB,
    ]);
    await sql(
      `INSERT INTO cash_games(id, cluster_mode, lightning_enabled, cluster_epoch) VALUES ($1, 'must_move', true, 1)`,
      [CLUSTER]
    );
    await sql(`INSERT INTO cash_cluster_epoch(cluster_id, epoch, ended_at) VALUES ($1, 1, NULL)`, [
      CLUSTER,
    ]);
    await sql(
      `INSERT INTO tables(id, club_id, cluster_id, current_players) VALUES ($1, $2, $3, 6)`,
      [TABLE, CLUB, CLUSTER]
    );

    let heroOccupancyId = '';
    for (let i = 1; i <= 6; i++) {
      const uid = `10000000-0000-4000-8000-00000000000${i}`;
      const isHero = i === 1;
      const stack = isHero ? 74.86 : 40.0;
      const baseline = isHero ? 60.0 : 40.0;
      await sql(
        `INSERT INTO club_members(user_id, club_id, chip_balance, status) VALUES ($1, $2, 100.00, 'active')`,
        [uid, CLUB]
      );
      await sql(
        `INSERT INTO cash_player_session(
           player_id, scope_type, scope_id, table_id, cluster_id, baseline,
           hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at
         ) VALUES ($1, 'table', $2, $2, $3, $4, true, $5, $6, $7, $8)`,
        [
          uid,
          TABLE,
          CLUSTER,
          baseline,
          isHero ? 10 : 0,
          isHero ? 3 : 0,
          isHero ? stack : null,
          isHero ? new Date(FIXED_NOW - 60_000).toISOString() : null,
        ]
      );
      const inserted = await sql<{ occupancy_id: string }>(
        `INSERT INTO table_seats(table_id, user_id, seat_number, stack, club_id, status)
         VALUES ($1, $2, $3, $4, $5, 'active') RETURNING occupancy_id`,
        [TABLE, uid, i, stack, CLUB]
      );
      if (isHero) heroOccupancyId = inserted[0].occupancy_id;
    }

    // Confirm zero pool sessions exist while cluster is in must_move.
    const beforeConvert = await sql<{ n: string }>(
      `SELECT count(*) AS n FROM lightning_pool_session`
    );
    expect(Number(beforeConvert[0].n)).toBe(0);

    // 2. Convert must_move -> lightning and enter all 6 anchor seats into the Lightning pool.
    await sql(`UPDATE cash_games SET cluster_mode = 'lightning' WHERE id = $1`, [CLUSTER]);
    await sql(
      `SELECT public.fn_lightning_pool_enter(ts.id) FROM public.table_seats ts WHERE ts.table_id = $1 AND ts.left_at IS NULL`,
      [TABLE]
    );
    const poolSessions = await sql<{
      id: string;
      player_id: string;
      disconnected_at: string | null;
    }>(
      `SELECT id, player_id, disconnected_at FROM public.lightning_pool_session WHERE cluster_id = $1 AND exited_at IS NULL ORDER BY player_id`,
      [CLUSTER]
    );
    expect(poolSessions).toHaveLength(6);
    const heroPool = poolSessions.find((s) => s.player_id === HERO)!;
    expect(heroPool.disconnected_at).toBeNull();
    return { heroOccupancyId, heroPoolSessionId: heroPool.id };
  }

  function buildRealAnchorEngine(heroOccupancyId: string) {
    const e = new ServerTableEngine(TABLE) as any;
    e.tableInfo = {
      id: TABLE,
      club_id: CLUB,
      small_blind: 0.25,
      big_blind: 0.5,
      game_variant: 'plo4',
      game_type: 'cash',
      tournament_id: null,
      cluster_id: CLUSTER,
      dealing_halted_reason: 'lightning',
    };
    e.dealingHaltedAt = HALT;
    e.dealingHaltObservedFor = HALT;
    e.dealingHaltLock = true;
    e.dealingHaltReason = 'lightning';
    e.clusterLightningEnabled = true;
    e.handController = null;
    e.postHandTasksPromise = null;
    e.seatedPlayers = [
      {
        user_id: HERO,
        username: 'solrac719',
        seat_number: 1,
        occupancy_id: heroOccupancyId,
        stack: 74.86,
        is_horse: false,
        is_sitting_out: false,
        leave_pending: false,
      },
    ];
    e.isTournamentTable = () => false;
    e.lifecycleCanMutate = () => true;
    e.hub = { emitEvent: vi.fn(), publish: vi.fn() };
    e.broadcastCurrentState = vi.fn(async () => undefined);
    e.disconnectEngine.registerPlayer(TABLE, HERO);
    e.disconnectEngine.markDisconnected(TABLE, HERO);
    return e;
  }

  it('proves full solrac719 lifecycle: must_move -> lightning -> absence report -> reaper blind-off -> 7 hands dealt -> atomic cashout to exact cent', async () => {
    const { heroOccupancyId, heroPoolSessionId } = await seedMustMoveAndConvertToLightning();
    const engine = buildRealAnchorEngine(heroOccupancyId);

    const reporter = new LightningPresenceReporter({
      rpc: (fn, args) => pgSupabase.rpc(fn, args),
      logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
      now: () => clock,
      debounceMs: 60_000,
    });
    const registry = new LightningRegistry({
      presenceReport: reporter,
      anchorPresence: () => [engine.lightningPresenceReport()],
      now: () => clock,
    });
    setLightningAnchorAbsenceSink({
      isConnectedAnywhere: (c, p) => registry.isPlayerConnectedAnywhere(c, p),
      reportAbsent: (c, p) => registry.engineAnchorPlayerAbsent(c, p),
      unstampedPoolSessions: (c, ids) => registry.unstampedPoolSessions(c, ids),
    });

    // Step 3: Real engine parked-anchor sweep detects absent hero with no room WS, queries PG17
    // via coalesced LightningRegistry.unstampedPoolSessions, and reports disconnect through
    // real LightningPresenceReporter -> real fn_lightning_presence_report.
    await engine.reportAbsentLightningPlayersWithoutSocket();
    expect(reporter.pendingCount()).toBe(1);
    await reporter.flush(CLUSTER);

    const afterStamp = await sql<{ disconnected_at: string | null; state: string }>(
      `SELECT disconnected_at, state FROM public.lightning_pool_session WHERE id = $1`,
      [heroPoolSessionId]
    );
    expect(afterStamp[0].disconnected_at).not.toBeNull();
    expect(afterStamp[0].state).toBe('disconnected');

    // Confirm stamped-ID tracking skips redundant DB reads on the next sweep window.
    const readsBeforeSecondSweep = observedFromTables.filter(
      (t) => t === 'lightning_pool_session'
    ).length;
    clock += ServerTableEngineDealing.ENGINE_PRESENCE_CHECK_MS;
    await engine.reportAbsentLightningPlayersWithoutSocket();
    const readsAfterSecondSweep = observedFromTables.filter(
      (t) => t === 'lightning_pool_session'
    ).length;
    expect(readsAfterSecondSweep).toBe(readsBeforeSecondSweep);

    // Step 4: Age disconnected_at past disconnect_timeout_ms (180s) and run real reaper in PG17.
    await sql(
      `UPDATE public.lightning_pool_session
          SET disconnected_at = clock_timestamp() - interval '10 minutes'
        WHERE id = $1`,
      [heroPoolSessionId]
    );
    const reapRes = await sql<{ res: any }>(
      `SELECT public.fn_lightning_reap_expired_disconnects($1, clock_timestamp(), 200) AS res`,
      [CLUSTER]
    );
    expect(reapRes[0].res.expired).toBe(0);
    expect(reapRes[0].res.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          player_id: HERO,
          reason: 'blind_off_hands_owed',
          hands_owed: 7,
        }),
      ])
    );

    const afterReap = await sql<{
      hr_blind_off: boolean;
      exited_at: string | null;
      open_slots: string;
    }>(
      `SELECT cs.hr_blind_off, ps.exited_at,
              (SELECT count(*) FROM public.lightning_pool_slot sl WHERE sl.player_id = $1 AND sl.closed_at IS NULL) AS open_slots
         FROM public.cash_player_session cs
         JOIN public.lightning_pool_session ps ON ps.cash_player_session_id = cs.id
        WHERE ps.id = $2`,
      [HERO, heroPoolSessionId]
    );
    expect(afterReap[0].hr_blind_off).toBe(true);
    expect(afterReap[0].exited_at).toBeNull();
    expect(Number(afterReap[0].open_slots)).toBe(1);

    // Step 5: Deal & settle the 7 remaining owed hands in PG17 while hero is disconnected.
    const dealt = await sql<{ n: number }>(`SELECT sim.deal_many(10, ARRAY[$1::uuid]) AS n`, [
      HERO,
    ]);
    expect(dealt[0].n).toBe(7);

    const afterHands = await sql<{
      hr_hands_played: number;
      hr_hands_required: number;
      hr_completed: boolean;
      hr_blind_off: boolean;
    }>(
      `SELECT hr_hands_played, hr_hands_required, hr_completed, hr_blind_off
         FROM public.cash_player_session
        WHERE player_id = $1 AND table_id = $2 AND closed_at IS NULL`,
      [HERO, TABLE]
    );
    expect(afterHands[0]).toEqual({
      hr_hands_played: 10,
      hr_hands_required: 10,
      hr_completed: true,
      hr_blind_off: true,
    });

    // Step 6: Real ServerTableEngine refreshes continuity from PG17, restores blind-off hold,
    // and releases the held leave via real atomicCashoutVoluntary -> fn_cashout_seat_occupancy ->
    // atomic_seat_cashout_locked -> atomic_credit_wallet_and_log!
    await engine.refreshAnchorContinuity();
    engine.restoreBlindOffFromSessions();
    expect(engine.leaveHeldByClock.get(HERO)).toBe(heroOccupancyId);

    await engine.releaseLeavesHeldByClock();

    // Step 7: Assert exact PostgreSQL 17 persistence & penny-accurate financial ledger!
    expect(observedRpcs).toContain('fn_lightning_presence_report');
    expect(observedRpcs).toContain('fn_cash_session_evaluate');
    expect(observedRpcs).toContain('fn_cashout_seat_occupancy');

    const seatRow = await sql<{ left_at: string | null; leave_pending: boolean }>(
      `SELECT left_at, leave_pending FROM public.table_seats WHERE occupancy_id = $1`,
      [heroOccupancyId]
    );
    expect(seatRow[0].left_at).not.toBeNull();
    expect(seatRow[0].leave_pending).toBe(false);

    const poolAfterCashout = await sql<{ exited_at: string | null }>(
      `SELECT exited_at FROM public.lightning_pool_session WHERE id = $1`,
      [heroPoolSessionId]
    );
    expect(poolAfterCashout[0].exited_at).not.toBeNull();

    const receiptRows = await sql<{
      occupancy_id: string;
      user_id: string;
      table_id: string;
      seat_number: number;
      receipt: Record<string, unknown>;
    }>(
      `SELECT occupancy_id, user_id, table_id, seat_number, receipt
         FROM public.seat_cashout_receipts
        WHERE occupancy_id = $1`,
      [heroOccupancyId]
    );
    expect(receiptRows).toHaveLength(1);
    expect(receiptRows[0].user_id).toBe(HERO);
    expect(receiptRows[0].table_id).toBe(TABLE);
    expect(receiptRows[0].seat_number).toBe(1);
    expect(Number(receiptRows[0].receipt.stack)).toBe(74.86);
    expect(receiptRows[0].receipt.credited).toBe(true);

    const memberRow = await sql<{ chip_balance: string }>(
      `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
      [HERO, CLUB]
    );
    expect(Number(memberRow[0].chip_balance)).toBe(174.86);

    const walletTx = await sql<{ amount: string; balance_after: string; category: string }>(
      `SELECT amount::text, balance_after::text, category
         FROM public.wallet_transactions
        WHERE user_id = $1`,
      [HERO]
    );
    expect(walletTx).toHaveLength(1);
    expect(Number(walletTx[0].amount)).toBe(74.86);
    expect(Number(walletTx[0].balance_after)).toBe(174.86);
    expect(walletTx[0].category).toBe('cashout');

    // Engine in-memory state matches DB truth.
    expect(engine.seatedPlayers).toHaveLength(0);
    expect(engine.leaveHeldByClock.has(HERO)).toBe(false);
    expect(engine.hub.emitEvent).toHaveBeenCalledWith(
      TABLE,
      expect.objectContaining({ type: 'seat_left', user_id: HERO, seat: 1 })
    );

    await reporter.stop();
  });

  it('POST /away via LightningRegistry.notifyRoomAway stamps disconnected_at immediately in real PG17', async () => {
    const { heroOccupancyId, heroPoolSessionId } = await seedMustMoveAndConvertToLightning();
    const engine = buildRealAnchorEngine(heroOccupancyId);

    const reporter = new LightningPresenceReporter({
      rpc: (fn, args) => pgSupabase.rpc(fn, args),
      logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
      now: () => clock,
      debounceMs: 60_000,
    });
    const registry = new LightningRegistry({
      presenceReport: reporter,
      viewAccess: async (roomId, userId) => roomId === heroPoolSessionId && userId === HERO,
      anchorPresence: () => [engine.lightningPresenceReport()],
      now: () => clock,
    });

    const access = await registry.authorize(heroPoolSessionId, HERO);
    expect(access.allowed).toBe(true);
    registry.connect(heroPoolSessionId, HERO);
    await reporter.flush(CLUSTER);

    // Tab closes and sends POST /away before WS FIN arrives (1 socket still open on room, anchor disconnected).
    const tracked = await registry.notifyRoomAway(heroPoolSessionId, HERO);
    expect(tracked).toBe(true);
    await reporter.flush(CLUSTER);

    const stamped = await sql<{ disconnected_at: string | null; state: string }>(
      `SELECT disconnected_at, state FROM public.lightning_pool_session WHERE id = $1`,
      [heroPoolSessionId]
    );
    expect(stamped[0].disconnected_at).not.toBeNull();
    expect(stamped[0].state).toBe('disconnected');

    // Symmetric foreground return (RESYNC over same still-open WS): clears disconnected_at in real PG17!
    const resumed = registry.notifyRoomResumed(heroPoolSessionId, HERO);
    expect(resumed).toBe(true);
    await reporter.flush(CLUSTER);

    const restored = await sql<{ disconnected_at: string | null; state: string }>(
      `SELECT disconnected_at, state FROM public.lightning_pool_session WHERE id = $1`,
      [heroPoolSessionId]
    );
    expect(restored[0].disconnected_at).toBeNull();
    expect(restored[0].state).toBe('active');

    await reporter.stop();
  });
});

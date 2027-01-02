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
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const pgHost = process.env.CA_LIGHTNING_E2E_PG_HOST;
const pgPort = Number(process.env.CA_LIGHTNING_E2E_PG_PORT || '5432');
const pgUser = process.env.CA_LIGHTNING_E2E_PG_USER || 'postgres';
const pgDb = process.env.CA_LIGHTNING_E2E_PG_DB || 'e2e';

const ALLOWED_TABLES = new Set([
  'cash_games',
  'clubs',
  'tables',
  'lightning_pool_session',
  'table_seats',
  'cash_player_session',
  'seat_departure_requests',
  'seat_admin_departure_authorizations',
  'seat_cashout_receipts',
  'club_members',
]);
const ALLOWED_RPCS = new Set([
  'fn_lightning_presence_report',
  'fn_lightning_reap_expired_disconnects',
  'fn_lightning_player_live_hand',
  'fn_cash_session_evaluate',
  'fn_cash_session_set_blind_off',
  'fn_cash_seat_sitout',
  'fn_cashout_seat_occupancy',
  'fn_request_seat_departure',
  'fn_request_admin_seat_departure',
  'fn_get_seat_cashout_receipt',
  'fn_get_admin_seat_cashout_receipt',
  'fn_lightning_hand_view_access',
  'fn_lightning_owed_leave_returns_to_pool',
  'fn_owed_leave_plays_on_in_game',
  'fn_offer_open_seat',
]);
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

const WAVE1_EXPECTED_POST_IMAGES: ReadonlyArray<readonly [string, string]> = [
  [
    'public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb)',
    '840a4181ddadc3e12be82c5768f79780',
  ],
  [
    'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)',
    '1c9ad5a5905372a8807f7ce8d7ae8885',
  ],
  [
    'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)',
    'c8f783c6f1a0fd2cf63cdd87880dc0ff',
  ],
  [
    'public.fn_lightning_pool_enter(uuid,timestamp with time zone)',
    'ce08ecdc5514e572819999d98823fc1d',
  ],
  ['public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', '36ca8468c5ee55c623861f6e54f02365'],
  [
    'public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)',
    '9076ac41b24afb562ce4f17074f32331',
  ],
  ['public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', '40e87bbe416879987558db61ae9bc22f'],
  // The body production held when these were installed: the table is taken before the seat (20261123024034).
  ['public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)', 'bc2872837ed14e560495c3e39c7af454'],
  ['public.fn_cash_session_evaluate(uuid,jsonb)', 'c7739019f40ed86358ff4b4c60b7231e'],
  ['public.fn_lightning_alert_sweep(timestamp with time zone)', 'cc9429ddf1ce4d9c79f5fca5ce3df039'],
  ['public.fn_cash_game_lobby(uuid)', 'a75d5fa328a88ca04c906075919962cb'],
];

let pool: pg.Pool | null = null;
const observedFromTables: string[] = [];
const observedRpcs: string[] = [];

function checkIdent(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return name;
}

function serializePgRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

function buildPgSupabaseClient() {
  return {
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      if (!pool) throw new Error('PG17 pool not initialized');
      if (!ALLOWED_RPCS.has(fn)) {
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
      let limitCount: number | null = null;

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
          } else if (table === 'tables' && selectCols.includes('arena:clubs!fk_tables_club_id')) {
            const qualifiedWhere = whereParts.map((w) => `t.${w}`).join(' AND ');
            sql = `SELECT t.club_id, t.union_id, t.tournament_id,
              jsonb_build_object('id', c.id, 'asset', c.asset, 'is_platform', c.is_platform, 'union_id', c.union_id) AS arena
              FROM public.tables t LEFT JOIN public.clubs c ON c.id = t.club_id${
                qualifiedWhere ? ` WHERE ${qualifiedWhere}` : ''
              }`;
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
            } else if (limitCount !== null) {
              limitSql = ` LIMIT ${limitCount}`;
            }
            sql = `SELECT ${cols} FROM public.${checkIdent(table)}${whereSql}${orderSql}${limitSql}`;
          }
          const res = await client.query(sql, params);
          await client.query('COMMIT');
          const rows = res.rows.map((r) => serializePgRow(r));
          if (singleMode === 'maybeSingle') {
            return { data: rows[0] ?? null, error: null };
          }
          return { data: rows, error: null };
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
        gt(col: string, val: unknown) {
          checkIdent(col);
          params.push(val);
          whereParts.push(`${col} > $${params.length}`);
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
        limit(count: number) {
          if (!Number.isInteger(count) || count < 0) {
            throw new Error(`Invalid .limit(${count})`);
          }
          limitCount = count;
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
vi.mock('../services/playerTimeoutSignal.js', () => ({
  signalPlayerTimeout: vi.fn(),
}));

const adminAuthMock = {
  userId: 'a0000000-0000-4000-8000-000000000001',
};
vi.mock('../http/auth.js', () => ({
  authenticateRequest: vi.fn(async () => ({ userId: adminAuthMock.userId })),
}));

const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('../engine/ServerTableEngineDealing.js');
const { deadlineScheduler } = await import('../engine/DeadlineScheduler.js');
const { handleAdminKickOccupancy } = await import('../handlers/admin.js');
const { LightningRegistry } = await import('./LightningRegistry.js');
const { LightningPresenceReporter } = await import('./LightningPresenceReporter.js');
const { setLightningAnchorAbsenceSink } = await import('./LightningEngineInputDevice.js');

const CLUB = 'c0000000-0000-4000-8000-000000000001';
const CLUSTER = '70000000-0000-4000-8000-000000000001';
const TABLE = '30000000-0000-4000-8000-000000000001';
const HERO = '10000000-0000-4000-8000-000000000001';
const ADMIN_USER = 'a0000000-0000-4000-8000-000000000001';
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
    for (const [sig, expectedMd5] of WAVE1_EXPECTED_POST_IMAGES) {
      const rows = await sql<{ h: string }>(
        `SELECT md5(pg_get_functiondef($1::regprocedure)) AS h`,
        [sig]
      );
      expect(rows[0]?.h, `Wave 1 post-image MD5 mismatch for ${sig}`).toBe(expectedMd5);
    }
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
        seat_departure_requests, seat_admin_departure_authorizations,
        seat_cashout_receipts, anti_cheat_events, cash_player_session,
        lightning_pool_session, lightning_pool_slot, lightning_instance,
        lightning_reservation, lightning_hand, lightning_hand_player,
        lightning_blind_ledger, cash_cluster_events,
        ca_operator_policy, ca_player_restrictions, responsible_gaming_limits,
        smarter_private.lightning_top_up_intents, table_pending_addons,
        hand_history, hand_state_snapshots, financial_alerts,
        club_members, wallets, wallet_transactions,
        chip_transactions, wallet_credit_idempotency, session_closes;
    `);
    await sql(`INSERT INTO public.ca_operator_policy(restrictions_enforced) VALUES (true)`);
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
    let heroSeatId = '';
    let heroJoinedAt = '';
    for (let i = 1; i <= 6; i++) {
      const uid = `10000000-0000-4000-8000-00000000000${i}`;
      const isHero = i === 1;
      const stack = isHero ? 74.86 : 40.0;
      const baseline = isHero ? 60.0 : 40.0;
      await sql(
        `INSERT INTO club_members(user_id, club_id, role, chip_balance, status) VALUES ($1, $2, 'member', 100.00, 'active')`,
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
      const inserted = await sql<{ id: string; occupancy_id: string; joined_at: Date }>(
        `INSERT INTO table_seats(table_id, user_id, seat_number, stack, club_id, status)
         VALUES ($1, $2, $3, $4, $5, 'active') RETURNING id, occupancy_id, joined_at`,
        [TABLE, uid, i, stack, CLUB]
      );
      if (isHero) {
        heroSeatId = inserted[0].id;
        heroOccupancyId = inserted[0].occupancy_id;
        heroJoinedAt = inserted[0].joined_at.toISOString();
      }
    }
    await sql(
      `INSERT INTO club_members(user_id, club_id, role, chip_balance, status) VALUES ($1, $2, 'admin', 0, 'active')`,
      [ADMIN_USER, CLUB]
    );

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
    return { heroSeatId, heroOccupancyId, heroJoinedAt, heroPoolSessionId: heroPool.id };
  }

  function buildRealAnchorEngine(
    heroOccupancyId: string,
    opts: { heroSeatId?: string; heroJoinedAt?: string } = {}
  ) {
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
        seat_id: opts.heroSeatId,
        seat_joined_at: opts.heroJoinedAt,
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

  // Both eviction paths dispatch the PostgreSQL write through detachTableWork.
  // The sweep resolving does not mean a second pool connection can read it yet.
  function captureBlindOff(engine: ReturnType<typeof buildRealAnchorEngine>) {
    const detached: Promise<unknown>[] = [];
    const origDetach = engine.detachTableWork.bind(engine);
    let writes = 0;
    engine.detachTableWork = (label: string, work: PromiseLike<unknown>) => {
      if (label === 'setCashSessionBlindOff') writes++;
      detached.push(Promise.resolve(work));
      return origDetach(label, work);
    };
    return async () => {
      await Promise.all(detached);
      expect(writes).toBe(1);
      // A refused write is kept to be asked again on the next pass, so a count of one does not say it was saved.
      expect([...(engine.lightningBlindOffDbSyncPending ?? [])], 'blind-off refused').toEqual([]);
    };
  }

  it('(a) standUpPlayersWhosePoolSessionEnded on closed pool session with owed hands enters blind-off, plays 7 hands, and cashes out atomically', async () => {
    const { heroSeatId, heroOccupancyId, heroJoinedAt, heroPoolSessionId } =
      await seedMustMoveAndConvertToLightning();
    const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });

    // Close hero's pool session externally (e.g. legacy exit) while hero still owes 7 hands.
    await sql(
      `UPDATE public.lightning_pool_session
          SET exited_at = clock_timestamp() - interval '30 seconds',
              exit_reason = 'disconnect_expired',
              state = 'exited'
        WHERE id = $1`,
      [heroPoolSessionId]
    );
    await sql(
      `UPDATE public.lightning_pool_slot
          SET closed_at = clock_timestamp() - interval '30 seconds'
        WHERE pool_session_id = $1 AND closed_at IS NULL`,
      [heroPoolSessionId]
    );

    const awaitBlindOff = captureBlindOff(engine);

    // First sweep observes ended pool session; second sweep after confirmation window stands hero up
    // with confirmHandCount: true -> real PG17 fn_cash_session_set_blind_off re-enters pool & flips hr_blind_off!
    await engine.standUpPlayersWhosePoolSessionEnded();
    clock +=
      Math.max(
        ServerTableEngineDealing.POOL_ENDED_CHECK_MS,
        ServerTableEngineDealing.POOL_ENDED_CONFIRM_MS
      ) + 1_000;
    await engine.standUpPlayersWhosePoolSessionEnded();
    await awaitBlindOff();

    const afterHold = await sql<{
      hr_blind_off: boolean;
      open_sessions: string;
      open_slots: string;
    }>(
      `SELECT cs.hr_blind_off,
              (SELECT count(*) FROM public.lightning_pool_session ps WHERE ps.player_id = $1 AND ps.exited_at IS NULL) AS open_sessions,
              (SELECT count(*) FROM public.lightning_pool_slot sl WHERE sl.player_id = $1 AND sl.closed_at IS NULL) AS open_slots
         FROM public.cash_player_session cs
        WHERE cs.player_id = $1 AND cs.table_id = $2 AND cs.closed_at IS NULL`,
      [HERO, TABLE]
    );
    expect(afterHold[0].hr_blind_off).toBe(true);
    expect(Number(afterHold[0].open_sessions)).toBe(1);
    expect(Number(afterHold[0].open_slots)).toBe(1);

    // Deal the 7 owed hands while disconnected, then release held leave to exact cent.
    const dealt = await sql<{ n: number }>(`SELECT sim.deal_many(10, ARRAY[$1::uuid]) AS n`, [
      HERO,
    ]);
    expect(dealt[0].n).toBe(7);

    await engine.refreshAnchorContinuity();
    engine.restoreBlindOffFromSessions();
    await engine.releaseLeavesHeldByClock();

    const seatRow = await sql<{ left_at: string | null }>(
      `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
      [heroOccupancyId]
    );
    expect(seatRow[0].left_at).not.toBeNull();
    const memberRow = await sql<{ chip_balance: string }>(
      `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
      [HERO, CLUB]
    );
    expect(Number(memberRow[0].chip_balance)).toBe(174.86);
  });

  it('(b) lightning -> must_move reversion restores 0-owed blind-off and cashes out atomically', async () => {
    const { heroSeatId, heroOccupancyId, heroJoinedAt, heroPoolSessionId } =
      await seedMustMoveAndConvertToLightning();
    const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });

    // Hero is already blinded off and completed all 10 hands, then cluster reverts lightning -> must_move.
    await sql(
      `UPDATE public.cash_player_session
          SET hr_blind_off = true, hr_hands_played = 10, hr_completed = true
        WHERE player_id = $1 AND table_id = $2 AND closed_at IS NULL`,
      [HERO, TABLE]
    );
    await sql(
      `UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = $1`,
      [CLUSTER]
    );
    await sql(
      `UPDATE public.lightning_pool_session SET exited_at = clock_timestamp(), exit_reason = 'cluster_reverted'
        WHERE id = $1`,
      [heroPoolSessionId]
    );
    await sql(
      `UPDATE public.lightning_pool_slot SET closed_at = clock_timestamp()
        WHERE pool_session_id = $1 AND closed_at IS NULL`,
      [heroPoolSessionId]
    );

    // Physical table engine unhalts (must_move), evaluates continuity, restores blind-off hold, and cashes out!
    engine.dealingHaltLock = false;
    engine.dealingHaltReason = null;
    engine.dealingHaltedAt = null;
    engine.clusterLightningEnabled = false;
    engine.tableInfo.dealing_halted_reason = null;

    await engine.chipContinuity.evaluate([{ user_id: HERO, active: false }]);
    engine.restoreBlindOffFromSessions();
    expect(engine.leaveHeldByClock.get(HERO)).toBe(heroOccupancyId);

    await engine.releaseLeavesHeldByClock();

    const seatRow = await sql<{ left_at: string | null }>(
      `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
      [heroOccupancyId]
    );
    expect(seatRow[0].left_at).not.toBeNull();
    const memberRow = await sql<{ chip_balance: string }>(
      `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
      [HERO, CLUB]
    );
    expect(Number(memberRow[0].chip_balance)).toBe(174.86);
  });

  it.each(['RESTRICTED', 'RG_EXCLUDED'] as const)(
    '(c) %s reaper waiver closes pool session and standUpPlayersWhosePoolSessionEnded cashes out atomically',
    async (waiverMode) => {
      const { heroSeatId, heroOccupancyId, heroJoinedAt, heroPoolSessionId } =
        await seedMustMoveAndConvertToLightning();
      const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });

      // Apply compliance block and age disconnect past timeout.
      if (waiverMode === 'RESTRICTED') {
        await sql(
          `INSERT INTO public.ca_player_restrictions(user_id, scope, reason_code) VALUES ($1, 'cash', 'compliance_hold')`,
          [HERO]
        );
      } else {
        await sql(`INSERT INTO public.responsible_gaming_limits(user_id) VALUES ($1)`, [HERO]);
      }
      await sql(
        `UPDATE public.lightning_pool_session
            SET disconnected_at = clock_timestamp() - interval '10 minutes', state = 'disconnected'
          WHERE id = $1`,
        [heroPoolSessionId]
      );

      // Wave 1 reaper waives owed hands via fn_lightning_blind_off_waive and exits the pool session!
      const reapRes = await sql<{ res: any }>(
        `SELECT public.fn_lightning_reap_expired_disconnects($1, clock_timestamp(), 200) AS res`,
        [CLUSTER]
      );
      expect(reapRes[0].res.expired).toBe(1);

      const psAfterReap = await sql<{ exited_at: string | null; exit_reason: string | null }>(
        `SELECT exited_at, exit_reason FROM public.lightning_pool_session WHERE id = $1`,
        [heroPoolSessionId]
      );
      expect(psAfterReap[0].exited_at).not.toBeNull();

      // Anchor engine stands hero up after confirmation window -> real PG17 cashout to exact cent!
      await engine.standUpPlayersWhosePoolSessionEnded();
      clock +=
        Math.max(
          ServerTableEngineDealing.POOL_ENDED_CHECK_MS,
          ServerTableEngineDealing.POOL_ENDED_CONFIRM_MS
        ) + 1_000;
      await engine.standUpPlayersWhosePoolSessionEnded();

      const seatRow = await sql<{ left_at: string | null }>(
        `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
        [heroOccupancyId]
      );
      expect(seatRow[0].left_at).not.toBeNull();
      const memberRow = await sql<{ chip_balance: string }>(
        `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
        [HERO, CLUB]
      );
      expect(Number(memberRow[0].chip_balance)).toBe(174.86);
    }
  );

  it('(d) sat-out owed seat enters blind-off via evictExpiredSitOuts, completes 7 hands, and cashes out atomically', async () => {
    const { heroSeatId, heroOccupancyId, heroJoinedAt } = await seedMustMoveAndConvertToLightning();
    const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });

    // Sit hero out on the anchor seat (DB + DisconnectEngine) and age past cash sit-out eviction window.
    await sql(`UPDATE public.table_seats SET is_sitting_out = true WHERE occupancy_id = $1`, [
      heroOccupancyId,
    ]);
    engine.seatedPlayers[0].is_sitting_out = true;
    engine.disconnectEngine.sitOut(TABLE, HERO, 'voluntary');
    engine.disconnectEngine.markClientSitOut(TABLE, HERO);
    // Advance clock past cash sit-out timeout (15m+) and run real evictExpiredSitOuts.
    clock += 20 * 60 * 1000;
    const awaitBlindOff = captureBlindOff(engine);
    await engine.evictExpiredSitOuts({ sitOutOnly: true });
    await awaitBlindOff();

    // Real fn_cash_session_set_blind_off flipped hr_blind_off = true, cleared is_sitting_out, and re-entered pool!
    const afterEvict = await sql<{
      is_sitting_out: boolean;
      hr_blind_off: boolean;
      open_sessions: string;
    }>(
      `SELECT ts.is_sitting_out, cs.hr_blind_off,
              (SELECT count(*) FROM public.lightning_pool_session ps WHERE ps.player_id = $1 AND ps.exited_at IS NULL) AS open_sessions
         FROM public.table_seats ts
         JOIN public.cash_player_session cs ON cs.table_id = ts.table_id AND cs.player_id = ts.user_id AND cs.closed_at IS NULL
        WHERE ts.occupancy_id = $2`,
      [HERO, heroOccupancyId]
    );
    expect(afterEvict[0].hr_blind_off).toBe(true);
    expect(afterEvict[0].is_sitting_out).toBe(false);
    expect(Number(afterEvict[0].open_sessions)).toBe(1);

    // Deal the 7 remaining owed hands while disconnected -> releaseLeavesHeldByClock cashes out to exact cent!
    const dealt = await sql<{ n: number }>(`SELECT sim.deal_many(10, ARRAY[$1::uuid]) AS n`, [
      HERO,
    ]);
    expect(dealt[0].n).toBe(7);

    await engine.refreshAnchorContinuity();
    engine.restoreBlindOffFromSessions();
    await engine.releaseLeavesHeldByClock();

    const seatRow = await sql<{ left_at: string | null }>(
      `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
      [heroOccupancyId]
    );
    expect(seatRow[0].left_at).not.toBeNull();
    const memberRow = await sql<{ chip_balance: string }>(
      `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
      [HERO, CLUB]
    );
    expect(Number(memberRow[0].chip_balance)).toBe(174.86);
  });

  it('(d2) a sit-out still being saved and the blind-off after it never deadlock, whichever came first', async () => {
    // 2027-01-02: case (d) failed twice in two hours with "deadlock detected". Blind-off takes the table, then the seat.
    // A sit-out that took the seat first and the table second closed the circle. The order is forced here, not awaited.
    const args = (on: string, value: boolean) => ({
      p_table_id: TABLE,
      p_user_id: HERO,
      [on]: value,
    });
    for (const first of ['blind-off', 'sit-out']) {
      await sql(`TRUNCATE clubs, cash_games, cash_cluster_epoch, tables, table_seats, cash_player_session,
        lightning_pool_session, lightning_pool_slot, club_members`);
      const { heroOccupancyId } = await seedMustMoveAndConvertToLightning();
      const blindOff = () => pgSupabase.rpc('fn_cash_session_set_blind_off', args('p_on', true));
      const sitOut = () =>
        pgSupabase.rpc('fn_cash_seat_sitout', {
          ...args('p_sitting_out', true),
          p_occupancy_id: heroOccupancyId,
        });
      const waiting = async (n: number) => {
        for (;;) {
          const [{ c }] = await sql<{ c: string }>(
            `SELECT count(*) AS c FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
          );
          if (Number(c) >= n) return;
          await new Promise((done) => setImmediate(done));
        }
      };
      const hand = await pool!.connect();
      const answers: Promise<{ error: { message: string } | null }>[] = [];
      try {
        // A hand lane holds the table while both arrive.
        await hand.query('BEGIN');
        await hand.query('SELECT 1 FROM public.tables WHERE id = $1 FOR NO KEY UPDATE', [TABLE]);
        for (const ask of first === 'blind-off' ? [blindOff, sitOut] : [sitOut, blindOff]) {
          answers.push(ask());
          await waiting(answers.length);
        }
      } finally {
        await hand.query('COMMIT');
        hand.release();
      }
      for (const { error } of await Promise.all(answers)) expect(error, first).toBeNull();
      const [after] = await sql<{ hr_blind_off: boolean; is_sitting_out: boolean }>(
        `SELECT cs.hr_blind_off, ts.is_sitting_out FROM public.table_seats ts
           JOIN public.cash_player_session cs ON cs.table_id = ts.table_id AND cs.player_id = ts.user_id AND cs.closed_at IS NULL
          WHERE ts.occupancy_id = $1`,
        [heroOccupancyId]
      );
      expect(after, first).toEqual({ hr_blind_off: true, is_sitting_out: false });
    }
  });

  it('(e) POST /admin/kick-occupancy executes immediate forced cashout AND mid-Lightning-hand deferral -> cashout', async () => {
    const invokeKick = async (
      engine: any,
      occupancyId: string,
      reason: string
    ): Promise<{ status: number; body: any }> => {
      let status = 0;
      let body: any = null;
      const payload = JSON.stringify({
        tableId: TABLE,
        userId: HERO,
        seatNumber: 1,
        occupancyId,
        reason,
      });
      const req = Readable.from([payload]) as any;
      req.headers = { authorization: 'Bearer test-admin' };
      const res = {
        statusCode: 0,
        setHeader: vi.fn(),
        end: (raw: string) => {
          status = res.statusCode;
          body = JSON.parse(raw);
        },
        writeHead: (code: number) => {
          res.statusCode = code;
        },
      } as any;
      await handleAdminKickOccupancy(req, res, {
        gameServer: {
          getTableEngine: (id: string) => (id === TABLE ? engine : undefined),
        },
      });
      return { status, body };
    };

    // Case 1: Immediate admin kick on parked Lightning anchor (even though hero owes 7 Hit-and-Run hands!).
    {
      const { heroSeatId, heroOccupancyId, heroJoinedAt } =
        await seedMustMoveAndConvertToLightning();
      const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });
      const kicked = await invokeKick(engine, heroOccupancyId, 'immediate admin removal');
      expect(kicked.status).toBe(200);
      expect(kicked.body.success).toBe(true);
      expect(kicked.body.immediate).toBe(true);
      expect(Number(kicked.body.cashout?.stack)).toBe(74.86);

      const seatRow = await sql<{ left_at: string | null }>(
        `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
        [heroOccupancyId]
      );
      expect(seatRow[0].left_at).not.toBeNull();
      const memberRow = await sql<{ chip_balance: string }>(
        `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
        [HERO, CLUB]
      );
      expect(Number(memberRow[0].chip_balance)).toBe(174.86);
    }

    // Reset DB cleanly for Case 2: Mid-Lightning-hand admin kick on a blinded-off player -> deferred -> completes after hand!
    await sql(`
      TRUNCATE clubs, cash_games, cash_cluster_epoch, tables, table_seats,
        seat_departure_requests, seat_admin_departure_authorizations,
        seat_cashout_receipts, anti_cheat_events, cash_player_session,
        lightning_pool_session, lightning_pool_slot, lightning_instance,
        lightning_reservation, lightning_hand, lightning_hand_player,
        lightning_blind_ledger, cash_cluster_events,
        ca_operator_policy, ca_player_restrictions, responsible_gaming_limits,
        smarter_private.lightning_top_up_intents, table_pending_addons,
        hand_history, hand_state_snapshots, financial_alerts,
        club_members, wallets, wallet_transactions,
        chip_transactions, wallet_credit_idempotency, session_closes;
    `);
    await sql(`INSERT INTO public.ca_operator_policy(restrictions_enforced) VALUES (true)`);

    {
      const { heroSeatId, heroOccupancyId, heroJoinedAt } =
        await seedMustMoveAndConvertToLightning();
      const engine = buildRealAnchorEngine(heroOccupancyId, { heroSeatId, heroJoinedAt });
      // Mark hero as blinded off in memory AND in a live dealing Lightning hand in PG17.
      engine.leaveHeldByClock.set(HERO, heroOccupancyId);
      const liveHandId = '88000000-0000-4000-8000-000000000001';
      const liveInstId = '89000000-0000-4000-8000-000000000001';
      await sql(
        `INSERT INTO public.lightning_instance(id, cluster_id, hand_id, state) VALUES ($1, $2, $3, 'dealing')`,
        [liveInstId, CLUSTER, liveHandId]
      );
      await sql(`INSERT INTO public.lightning_hand_player(hand_id, player_id) VALUES ($1, $2)`, [
        liveHandId,
        HERO,
      ]);

      const deferred = await invokeKick(engine, heroOccupancyId, 'mid-hand admin kick');
      expect(deferred.status).toBe(200);
      expect(deferred.body.success).toBe(true);
      expect(deferred.body.immediate).toBe(false);
      // Admin kick immediately dropped blind-off hold so restoreBlindOffFromSessions never fights it.
      expect(engine.leaveHeldByClock.has(HERO)).toBe(false);
      expect(engine.seatedPlayers[0].leave_pending).toBe(true);

      const sdr = await sql<{ leave_mode: string }>(
        `SELECT leave_mode FROM public.seat_departure_requests WHERE occupancy_id = $1`,
        [heroOccupancyId]
      );
      expect(sdr).toEqual([{ leave_mode: 'forced' }]);

      // Settle the live Lightning hand, then run the engine's halted queued-leave sweep -> forced cashout lands!
      await sql(`UPDATE public.lightning_instance SET state = 'settled' WHERE id = $1`, [
        liveInstId,
      ]);
      engine.preparedLeavePending = null;
      const departed = await engine.takePreparedLeavePending();
      engine.releaseDepartedSeats(departed);

      expect(departed).toHaveLength(1);
      const seatRow = await sql<{ left_at: string | null }>(
        `SELECT left_at FROM public.table_seats WHERE occupancy_id = $1`,
        [heroOccupancyId]
      );
      expect(seatRow[0].left_at).not.toBeNull();
      const memberRow = await sql<{ chip_balance: string }>(
        `SELECT chip_balance::text FROM public.club_members WHERE user_id = $1 AND club_id = $2`,
        [HERO, CLUB]
      );
      expect(Number(memberRow[0].chip_balance)).toBe(174.86);
    }
  });
});

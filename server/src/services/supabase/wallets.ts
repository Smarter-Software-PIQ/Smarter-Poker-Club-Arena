import { isMaximumHorseCashStake } from '../HorseBehavior.js';
/**
 * Supabase helpers — player/horse wallet funding (rebuys and top-ups).
 *
 * Split out of the 1,474-line `src/services/supabase.ts` module on 2026-08-08
 * (deploy tooling caps a single file at ~50 KB). This is a pure move: function
 * bodies are byte-identical to the original — the only edits are module
 * boundaries and the import of the shared client from `./client.js`.
 * `src/services/supabase.ts` remains as a barrel re-exporting every submodule,
 * so no import anywhere else in the codebase changed.
 */

import { v5 as uuidv5 } from 'uuid';
import {
  MAXIMUM_CASH_AUTO_TOP_UP_SHARE,
  PLO5_AUTO_TOP_UP_SHARE,
  balancedHorseAutoTopUps,
  cappedAutoTopUp,
  horseAutoTopUpWanted,
  isPlo5Variant,
} from '../HorseTopUpStyle.js';
import { supabase } from './client.js';
import { runWithEventDbPriority } from './eventDatabaseBulkhead.js';
import { reportError } from '../errorReporter.js';
import { isMaintenanceFrozen } from '../../maintenance/freezeState.js';

export type HorseRebuyResult =
  | { status: 'funded'; stack: number }
  /* A HORSE IS NEVER FUNDED OVER A PENDING REBUY (2026-11-30). The seat already
     has an unresolved table_pending_addons row, exactly as a human's browser
     rebuy leaves one: nothing moved here, the pending row is the chips, and
     the ledger sweep delivers it. Never a reason to stand the horse up. */
  | { status: 'pending' }
  | { status: 'declined' }
  | { status: 'unknown' };

/** One bust is one funding operation, including a retry through the idle path. */
export async function autoRebuyHorse(
  tableId: string,
  userId: string,
  rebuyAmount: number,
  clubId: string,
  handNumber: number,
  /* A between-hands TOP-UP of a live stack (HorseTopUpStyle, PLO5) is its own
     purchase with its own key: a horse that busts and rebuys in a hand must
     never present the rebuy's key for a top-up of a different size. */
  purpose: 'rebuy' | 'topup' = 'rebuy'
): Promise<HorseRebuyResult> {
  if (isMaintenanceFrozen()) return { status: 'unknown' };
  if (
    !Number.isSafeInteger(handNumber) ||
    handNumber < 0 ||
    !Number.isFinite(rebuyAmount) ||
    rebuyAmount <= 0 ||
    Math.round(rebuyAmount * 100) / 100 !== rebuyAmount
  ) {
    reportError(
      new Error('Invalid horse rebuy identity or amount'),
      'DB.horse_treasury_rebuy_failed'
    );
    return { status: 'unknown' };
  }
  const opId = uuidv5(
    (purpose === 'topup' ? 'horse-topup:' : 'horse-rebuy:') +
      tableId +
      ':' +
      userId +
      ':' +
      handNumber,
    uuidv5.URL
  );
  const payload = { p_table_id: tableId, p_user_id: userId, p_amount: rebuyAmount, p_op_id: opId };
  let lastError = 'missing or mismatched funding receipt';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (isMaintenanceFrozen()) return { status: 'unknown' };
    try {
      const { data, error } = await runWithEventDbPriority('high', () =>
        supabase.rpc('fn_horse_fund_from_treasury', payload)
      );
      if (
        !error &&
        data?.success === true &&
        data.op_id === opId &&
        data.table_id === tableId &&
        data.user_id === userId &&
        /* `club_id` IS THE TABLE'S CLUB, AND MUST STAY THAT WAY. The receipt
           names the table's club here and the funding TREASURY separately in
           `treasury_club_id`, because a union table's own club row holds no
           wallets and no treasury worth drawing on: Midway's is 0.50 against
           JAQK's 937k, which is why no Midway horse had reloaded in nine days.
           The database resolves the treasury from `table_seats.club_id` - the
           wallet the seat's buy-in actually left - and the two differ on every
           union table. Do not "simplify" this comparison to the treasury club:
           an engine that ships before the receipt carries the new field must
           still recognise its own funding. */
        data.club_id === clubId &&
        (data.treasury_club_id === undefined ||
          (typeof data.treasury_club_id === 'string' && data.treasury_club_id.length > 0)) &&
        Number(data.amount) === rebuyAmount &&
        typeof data.new_stack === 'number' &&
        Number.isFinite(data.new_stack) &&
        data.new_stack >= rebuyAmount
      ) {
        invalidateCachedHorseTopUpFinancials(tableId, userId);
        return { status: 'funded', stack: data.new_stack };
      }
      const message = String(error?.message || data?.error || '');
      if (
        data?.deferred === true ||
        /PLATFORM_FROZEN|scheduled maintenance/i.test(message) ||
        isMaintenanceFrozen()
      ) {
        return { status: 'unknown' };
      }
      if (!error && data?.success === false && data.error === 'rebuy_already_pending') {
        invalidateCachedHorseTopUpFinancials(tableId, userId);
        return { status: 'pending' };
      }
      if (
        !error &&
        data?.success === false &&
        ['insufficient club treasury', 'no active seat for user at table'].includes(data.error)
      ) {
        return { status: 'declined' };
      }
      lastError = message || 'missing or mismatched funding receipt';
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (isMaintenanceFrozen()) return { status: 'unknown' };
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
  reportError(new Error(lastError), 'DB.horse_treasury_rebuy_unknown');
  return { status: 'unknown' };
}

/**
 * What each of these players could actually bring back to a CASH table.
 *
 * Dan 2026-08-28: "IN A CASH GAME, CHECK IF THEY HAVE ENOUGH CHIPS TO REBUY,
 * (40 BB MINIMUM). IF THEY DO, YOU GIVE THEM THE 5 SECOND PERIOD TO REBUY OR
 * DECLINE." This is the read behind that check.
 *
 * `club_members.chip_balance` is the live chip pool — the same column
 * `atomic_table_buyin` debits and `atomic_seat_cashout_locked` credits.
 * NOT `public.wallets`, which has been frozen since 2026-08-21 with 732m chips
 * stranded in it and nothing reading it (CLAUDE.md 11.5).
 *
 * Returns a Map so a caller can distinguish "balance is zero" from "we could
 * not read this player" — an ABSENT key means unknown. That distinction is the
 * whole point: an unreadable balance must never be treated as "cannot afford a
 * rebuy", because the consequence of that mistake is standing a player up who
 * had the money all along. Callers treat unknown as CAN afford, and the worst
 * case is then a five-second pause nobody needed.
 */
/**
 * The club a live seat was bought from - `table_seats.club_id`, the wallet
 * the buy-in actually left. A union table's `tables.club_id` is the union row,
 * which holds no member wallet, so a roll read against it is always unknown.
 * Returns null when the seat cannot be read; the caller falls back.
 */
export async function readSeatWalletClub(tableId: string, userId: string): Promise<string | null> {
  if (!tableId || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('table_seats')
      .select('club_id')
      .eq('table_id', tableId)
      .eq('user_id', userId)
      .is('left_at', null)
      .limit(1)
      .maybeSingle();
    if (error) {
      reportError(error, 'DB.read_seat_wallet_club_failed');
      return null;
    }
    const club = (data as { club_id?: string | null } | null)?.club_id;
    return typeof club === 'string' && club.length > 0 ? club : null;
  } catch (err) {
    reportError(err, 'DB.read_seat_wallet_club_threw');
    return null;
  }
}

export async function readClubChipBalances(
  clubId: string,
  userIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!clubId || userIds.length === 0) return out;
  try {
    const { data, error } = await supabase
      .from('club_members')
      .select('user_id, chip_balance')
      .eq('club_id', clubId)
      .in('user_id', userIds);
    if (error) {
      reportError(error, 'DB.read_club_chip_balances_failed');
      return out; // Empty -> every player reads as UNKNOWN -> nobody is stood up.
    }
    for (const row of (data ?? []) as Array<{ user_id: string; chip_balance: number | null }>) {
      out.set(String(row.user_id), Number(row.chip_balance ?? 0));
    }
  } catch (err) {
    reportError(err, 'DB.read_club_chip_balances_threw');
  }
  return out;
}

/**
 * Each seated player's balance in the wallet THEIR SEAT was bought from.
 *
 * `readClubChipBalances(tableInfo.club_id, ...)` asks the table's club. At a
 * union table that is the union row, which holds no member wallet, so every
 * player read as unknown and the bust check failed open for everybody: a
 * player with nothing left was treated as able to rebuy (2026-11-09). The
 * wallet a rebuy debits is `table_seats.club_id`, so that is the one read
 * here. A seat that names no club is left unknown.
 *
 * Same contract as readClubChipBalances: an ABSENT key means unknown, never
 * zero. A failed seat read returns an empty map.
 */
export async function readSeatWalletBalances(
  tableId: string,
  userIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = userIds.filter(Boolean);
  if (!tableId || ids.length === 0) return out;
  const usersByClub = new Map<string, string[]>();
  try {
    const { data, error } = await supabase
      .from('table_seats')
      .select('user_id, club_id')
      .eq('table_id', tableId)
      .in('user_id', ids)
      .is('left_at', null);
    if (error) {
      reportError(error, 'DB.read_seat_wallet_balances_failed');
      return out;
    }
    for (const row of (data ?? []) as Array<{ user_id: string; club_id?: string | null }>) {
      /* No club on the seat: atomic_table_rebuy would resolve one through
         fn_seat_club_for_user, which this read does not reproduce, so the
         wallet is UNKNOWN (absent), never the table club's. */
      const club = typeof row.club_id === 'string' && row.club_id.length > 0 ? row.club_id : '';
      if (!club) continue;
      const users = usersByClub.get(club) ?? [];
      users.push(String(row.user_id));
      usersByClub.set(club, users);
    }
  } catch (err) {
    reportError(err, 'DB.read_seat_wallet_balances_threw');
    return out;
  }
  const reads = await Promise.all(
    [...usersByClub].map(([club, users]) => readClubChipBalances(club, users))
  );
  for (const balances of reads) for (const [user, balance] of balances) out.set(user, balance);
  return out;
}

// REMOVED 2026-08-26: ensureHorseWallet.
//
// It had ZERO call sites in server/src or src - the "called during fleet
// startup" in its doc block had not been true since AutoRebuyService was
// retired. And its first branch was a bare INSERT of `balance: minBalance`
// into public.wallets: a mint, with no ledger row and no offsetting debit.
// public.wallets has been frozen since 2026-08-21 with the chips in it
// stranded and nothing reading it, so this was a loaded gun pointed at chip
// conservation, waiting for someone to wire it up. Horses are funded from the
// club treasury (fn_horse_seat_from_treasury / fn_horse_fund_from_treasury).

export interface HorseTopUpContext {
  autoTopUp: boolean;
  clubId: string | null;
  invested: number | undefined;
  wallet: number | undefined;
  sittingOut: boolean;
  leaving: boolean;
}

/**
 * Per-cluster TTL cache for the expensive cluster-wide 4-table JOIN + auto_rebuy
 * quota rebalance (Wave 4B). Within TTL, normal cash hands query ONLY `tableId`'s
 * own seated horses (`table_seats`), eliminating 2-20 cluster pagination round trips
 * per hand while invalidating immediately on horse seat joins/leaves or unknown seats.
 */
export const HORSE_TOP_UP_CLUSTER_TTL_MS = 60_000;

interface ClusterTopUpSeat {
  id: string;
  table_id: string;
  user_id: string;
  club_id: string | null;
  stack: number;
  auto_rebuy: boolean | null;
  is_sitting_out: boolean;
  leave_pending: boolean;
  table?: {
    cluster_id: string | null;
    game_variant: unknown;
    small_blind?: unknown;
    big_blind?: unknown;
    tournament_id: string | null;
    is_deleted: boolean | null;
    arena: { asset: string } | null;
    cluster: { lightning_enabled: boolean } | null;
  } | null;
}

interface CachedHorseTopUpFinancials {
  wallet: number | undefined;
  invested: number | undefined;
}

interface ClusterTopUpPlanCacheEntry {
  expiresAtMs: number;
  chosen: Set<string>;
  knownUserIds: Set<string>;
  tablesWithPendingWrites: Set<string>;
  financialsByTableUser: Map<string, CachedHorseTopUpFinancials>;
}

interface ClusterTopUpScanResult {
  allSeats: ClusterTopUpSeat[];
  cohort: ClusterTopUpSeat[];
  chosen: Set<string>;
  plan: ClusterTopUpPlanCacheEntry;
}

const clusterTopUpPlanCache = new Map<string, ClusterTopUpPlanCacheEntry>();
const inFlightClusterTopUpScans = new Map<string, Promise<ClusterTopUpScanResult | null>>();
let clusterTopUpCacheGeneration = 0;

export function invalidateHorseTopUpClusterCache(clusterId?: string | null): void {
  clusterTopUpCacheGeneration++;
  if (!clusterId) {
    clusterTopUpPlanCache.clear();
    inFlightClusterTopUpScans.clear();
    return;
  }
  clusterTopUpPlanCache.delete(`${clusterId}:plo5`);
  clusterTopUpPlanCache.delete(`${clusterId}:max`);
  clusterTopUpPlanCache.delete(`table:${clusterId}:plo5`);
  clusterTopUpPlanCache.delete(`table:${clusterId}:max`);
  inFlightClusterTopUpScans.delete(`${clusterId}:plo5`);
  inFlightClusterTopUpScans.delete(`${clusterId}:max`);
}

export function invalidateCachedHorseTopUpFinancials(tableId: string, userId?: string): void {
  if (!tableId) return;
  const prefix = `${tableId}:`;
  for (const entry of clusterTopUpPlanCache.values()) {
    if (userId) {
      entry.financialsByTableUser.delete(`${prefix}${userId}`);
    } else {
      for (const key of [...entry.financialsByTableUser.keys()]) {
        if (key.startsWith(prefix)) entry.financialsByTableUser.delete(key);
      }
    }
  }
}

export interface CachedHorseTopUpSkipPlayer {
  readonly user_id: string;
  readonly stack: number;
  readonly is_sitting_out?: boolean;
  readonly leave_pending?: boolean;
  readonly auto_rebuy?: boolean | null;
}

/**
 * Zero-query warm-cache skip check for `topUpPlo5Horses` (`CA-P5-3`):
 * returns `true` when `clusterTopUpPlanCache` is warm (within 60s TTL),
 * `!cachedPlan.tablesWithPendingWrites.has(tableId)`, every pre-filtered seated
 * horse in `horsePlayers` is already in `cachedPlan.knownUserIds` (with no
 * `auto_rebuy` flag mismatch), and zero `cachedPlan.chosen` entries in
 * `horsePlayers` (with `stack > 0`, not leaving/sitting out, not reloaded this
 * hand) want a non-sliver reload (`>= bigBlind` on PLO5, or `> 0` on 1/2 maximum cash).
 */
export function canSkipCachedHorseTopUpBatch(params: {
  tableId: string;
  clusterId?: string | null;
  maximumCash?: boolean;
  variant: unknown;
  minBuyIn?: unknown;
  maxBuyIn: number;
  smallBlind?: unknown;
  bigBlind?: unknown;
  horsePlayers: readonly CachedHorseTopUpSkipPlayer[];
  horsesReloadedThisHand?: ReadonlySet<string>;
  onCappedRefusal?: () => void;
  nowMs?: number;
}): boolean {
  const {
    tableId,
    clusterId,
    maximumCash = false,
    variant,
    minBuyIn,
    maxBuyIn,
    smallBlind,
    bigBlind,
    horsePlayers,
    horsesReloadedThisHand,
    onCappedRefusal,
    nowMs = Date.now(),
  } = params;
  if (!tableId || !Number.isFinite(maxBuyIn) || !(maxBuyIn > 0) || isMaintenanceFrozen()) {
    return false;
  }
  const clusterKey = clusterId ? `${clusterId}:${maximumCash ? 'max' : 'plo5'}` : null;
  const planKey = clusterKey ?? `table:${tableId}:${maximumCash ? 'max' : 'plo5'}`;
  const cachedPlan = clusterTopUpPlanCache.get(planKey) ?? null;
  if (!cachedPlan || nowMs >= cachedPlan.expiresAtMs) {
    return false;
  }
  if (cachedPlan.tablesWithPendingWrites.has(tableId)) {
    return false;
  }
  const bb = Number(bigBlind);
  const resolvedBb = Number.isFinite(bb) && bb > 0 ? bb : 0;
  const resolvedMinBuyIn = Number(minBuyIn) > 0 ? Number(minBuyIn) : resolvedBb * 40;
  // On non-maximumCash PLO5 tables, `topUpAllowance` (`HorseBankroll.ts`) refuses any reload
  // under `Math.max(1, minBuyIn * 0.1)` regardless of wallet or session baseline. On 0.10/0.25
  // PLO5 (`minBuyIn = 10`, `bigBlind = 0.25`), folding a single Big Blind leaves `wanted = 0.25`,
  // which is mathematically guaranteed to yield `cappedAutoTopUp === 0` even before financials load.
  const minEffectiveReload = maximumCash
    ? Number.EPSILON
    : Math.max(resolvedBb > 0 ? resolvedBb : Number.EPSILON, 1, resolvedMinBuyIn * 0.1);
  let cappedRefusalCount = 0;
  for (const player of horsePlayers) {
    if (!cachedPlan.knownUserIds.has(player.user_id)) {
      return false;
    }
    const isChosen = cachedPlan.chosen.has(player.user_id);
    if (typeof player.auto_rebuy === 'boolean' && player.auto_rebuy !== isChosen) {
      return false;
    }
    if (!isChosen) continue;
    if (horsesReloadedThisHand?.has(player.user_id)) continue;
    if (player.is_sitting_out === true || player.leave_pending === true) continue;
    const stack = Number(player.stack);
    if (!Number.isFinite(stack) || stack <= 0) continue;
    const wanted = horseAutoTopUpWanted({
      userId: player.user_id,
      variant,
      stack,
      maxBuyIn,
      autoTopUp: true,
      smallBlind,
      bigBlind,
    });
    if (wanted <= 0) continue;
    if (!maximumCash && wanted < minEffectiveReload) {
      if (wanted >= (resolvedBb > 0 ? resolvedBb : Infinity)) {
        cappedRefusalCount++;
      }
      continue;
    }
    if (wanted >= minEffectiveReload) {
      const cachedFinancials = cachedPlan.financialsByTableUser.get(`${tableId}:${player.user_id}`);
      if (!cachedFinancials) {
        return false;
      }
      const capped = cappedAutoTopUp({
        userId: player.user_id,
        wanted,
        wallet: cachedFinancials.wallet,
        investedThisTable: cachedFinancials.invested,
        smallBlind,
        bigBlind: resolvedBb,
        minBuyIn: resolvedMinBuyIn,
        maxBuyIn,
      });
      if (capped > 0) {
        return false;
      }
      if (wanted >= (resolvedBb > 0 ? resolvedBb : Infinity)) {
        cappedRefusalCount++;
      }
    }
  }
  if (cappedRefusalCount > 0 && onCappedRefusal) {
    for (let i = 0; i < cappedRefusalCount; i++) onCappedRefusal();
  }
  return true;
}

function scanClusterHorseTopUp(
  clusterId: string,
  clusterKey: string,
  maximumCash: boolean
): Promise<ClusterTopUpScanResult | null> {
  const existing = inFlightClusterTopUpScans.get(clusterKey);
  if (existing) return existing;
  const gen = clusterTopUpCacheGeneration;
  const pending = (async (): Promise<ClusterTopUpScanResult | null> => {
    const allSeats: ClusterTopUpSeat[] = [];
    let cursor: string | undefined;
    let complete = false;
    for (let page = 0; page < 20; page++) {
      let query = supabase
        .from('table_seats')
        .select(
          'id,table_id,user_id,club_id,stack,auto_rebuy,is_sitting_out,leave_pending,profile:profiles!fk_table_seats_user_id_profiles!inner(is_horse)' +
            ',table:tables!table_seats_table_id_fkey!inner(cluster_id,game_variant,small_blind,big_blind,tournament_id,is_deleted,arena:clubs!fk_tables_club_id!inner(asset),cluster:cash_games!cluster_id(lightning_enabled))'
        )
        .is('left_at', null)
        .eq('profile.is_horse', true)
        .eq('table.cluster_id', clusterId)
        .order('id', { ascending: true })
        .limit(500);
      if (cursor) query = query.gt('id', cursor);
      const roster = await query;
      if (roster.error || !roster.data || isMaintenanceFrozen()) return null;
      const rows = roster.data as unknown as ClusterTopUpSeat[];
      if (rows.length && cursor && rows[rows.length - 1].id <= cursor) return null;
      allSeats.push(...rows);
      if (rows.length < 500) {
        complete = true;
        break;
      }
      cursor = rows[rows.length - 1].id;
    }
    if (!complete) return null;
    if (
      !maximumCash &&
      allSeats.some(
        (seat) =>
          !seat.table ||
          seat.table.cluster_id !== clusterId ||
          !seat.table.arena ||
          typeof seat.table.arena.asset !== 'string' ||
          seat.table.cluster?.lightning_enabled !== false
      )
    )
      return null;
    const cohort = allSeats.filter(
      (seat) =>
        (maximumCash
          ? isMaximumHorseCashStake(seat.table) &&
            !!seat.table?.arena &&
            typeof seat.table.arena.asset === 'string' &&
            seat.table.cluster_id === clusterId &&
            seat.table.cluster?.lightning_enabled === false
          : isPlo5Variant(seat.table!.game_variant)) &&
        seat.table!.tournament_id === null &&
        seat.table!.is_deleted !== true &&
        seat.table!.arena!.asset !== 'diamonds'
    );
    const chosen = balancedHorseAutoTopUps(
      cohort.map((seat) => ({ userId: seat.user_id, autoTopUp: seat.auto_rebuy === true })),
      maximumCash ? MAXIMUM_CASH_AUTO_TOP_UP_SHARE : undefined
    );
    const tablesWithPendingWrites = new Set<string>();
    const knownUserIds = new Set<string>();
    for (const s of cohort) {
      knownUserIds.add(s.user_id);
      if ((s.auto_rebuy === true) !== chosen.has(s.user_id)) {
        tablesWithPendingWrites.add(s.table_id);
      }
    }
    const plan: ClusterTopUpPlanCacheEntry = {
      expiresAtMs: Date.now() + HORSE_TOP_UP_CLUSTER_TTL_MS,
      chosen,
      knownUserIds,
      tablesWithPendingWrites,
      financialsByTableUser: new Map(),
    };
    if (cohort.length > 0 && clusterTopUpCacheGeneration === gen) {
      if (clusterTopUpPlanCache.size >= 256) {
        const nowMs = Date.now();
        for (const [k, v] of clusterTopUpPlanCache) {
          if (v.expiresAtMs <= nowMs) clusterTopUpPlanCache.delete(k);
        }
        if (clusterTopUpPlanCache.size >= 256) {
          const oldestKey = clusterTopUpPlanCache.keys().next().value;
          if (oldestKey !== undefined) clusterTopUpPlanCache.delete(oldestKey);
        }
      }
      clusterTopUpPlanCache.set(clusterKey, plan);
    }
    return { allSeats, cohort, chosen, plan };
  })();
  inFlightClusterTopUpScans.set(clusterKey, pending);
  return pending.finally(() => {
    if (inFlightClusterTopUpScans.get(clusterKey) === pending) {
      inFlightClusterTopUpScans.delete(clusterKey);
    }
  });
}

/**
 * Plan across the whole Classic cash game (PLO5 quota or all 1/2 horses),
 * then apply only this table's
 * choices at its own hand boundary. Per-table rounding can turn 30% into 40%
 * across a game of short tables. Funding and immutable seat writes stay local;
 * no human preference moves. Bounded keyset pages never silently truncate the
 * cohort. Failed/partial reads and lost lifecycle purchase nothing.
 */
export async function readHorseTopUpBatch(
  tableId: string,
  canMutate: () => boolean,
  maxBuyIn: number,
  clusterId?: string | null,
  maximumCash = false
): Promise<Map<string, HorseTopUpContext> | null> {
  if (!tableId || !canMutate() || isMaintenanceFrozen()) return null;
  return runWithEventDbPriority('high', async () => {
    try {
      type Seat = ClusterTopUpSeat;
      const genAtStart = clusterTopUpCacheGeneration;
      const clusterKey = clusterId ? `${clusterId}:${maximumCash ? 'max' : 'plo5'}` : null;
      const planKey = clusterKey ?? `table:${tableId}:${maximumCash ? 'max' : 'plo5'}`;
      const nowMs = Date.now();
      let cachedPlan = clusterTopUpPlanCache.get(planKey) ?? null;
      if (cachedPlan && nowMs >= cachedPlan.expiresAtMs) {
        clusterTopUpPlanCache.delete(planKey);
        cachedPlan = null;
      }

      let seats: Seat[] | null = null;
      let chosen: Set<string> | null = null;
      let shouldWriteTableFlags = true;

      if (cachedPlan) {
        // Fast path within 60s per-cluster TTL: query ONLY this table's seated horses
        // (single-table read, no 4-table cluster JOIN, no cluster pagination).
        const localRoster = await supabase
          .from('table_seats')
          .select(
            'id,table_id,user_id,club_id,stack,auto_rebuy,is_sitting_out,leave_pending,profile:profiles!fk_table_seats_user_id_profiles!inner(is_horse)'
          )
          .eq('table_id', tableId)
          .is('left_at', null)
          .eq('profile.is_horse', true)
          .order('id', { ascending: true })
          .limit(500);
        if (localRoster.error || !localRoster.data || !canMutate() || isMaintenanceFrozen())
          return null;
        const localRows = localRoster.data as unknown as Seat[];
        // Wave 7B: When 1+ new horses sit down within the 60s cluster TTL,
        // update cachedPlan incrementally in memory using the deterministic
        // share rule instead of invalidating the cluster cache and firing a
        // 20-page cluster JOIN scan on the hot settlement path. Full rescans
        // still run on TTL expiry (or explicit cache invalidation).
        const unknownSeats = localRows.filter(
          (seat) => !cachedPlan!.knownUserIds.has(seat.user_id)
        );
        if (unknownSeats.length > 0) {
          const uniqueNew = new Map<string, boolean>();
          for (const seat of unknownSeats) {
            if (seat.user_id) {
              uniqueNew.set(
                seat.user_id,
                (uniqueNew.get(seat.user_id) ?? false) || seat.auto_rebuy === true
              );
            }
          }
          if (uniqueNew.size > 0) {
            const share = maximumCash ? MAXIMUM_CASH_AUTO_TOP_UP_SHARE : PLO5_AUTO_TOP_UP_SHARE;
            const totalAfter = cachedPlan.knownUserIds.size + uniqueNew.size;
            const targetChosen = Math.round(totalAfter * share);
            const slotsAvailable = Math.max(0, targetChosen - cachedPlan.chosen.size);
            if (slotsAvailable > 0) {
              const newPicked = balancedHorseAutoTopUps(
                [...uniqueNew].map(([userId, autoTopUp]) => ({ userId, autoTopUp })),
                Math.min(1, slotsAvailable / uniqueNew.size)
              );
              for (const id of newPicked) cachedPlan.chosen.add(id);
            }
            for (const userId of uniqueNew.keys()) cachedPlan.knownUserIds.add(userId);
          }
        }
        seats = localRows;
        chosen = cachedPlan.chosen;
        const hasFlagMismatch = localRows.some(
          (seat) => (seat.auto_rebuy === true) !== chosen!.has(seat.user_id)
        );
        shouldWriteTableFlags = cachedPlan.tablesWithPendingWrites.has(tableId) || hasFlagMismatch;
      }

      if (!seats || !chosen) {
        if (clusterKey && clusterId) {
          // Coalesce concurrent cluster-TTL misses into a single cluster scan
          // (matching inFlightTournamentBlinds in tables.ts).
          const scanned = await scanClusterHorseTopUp(clusterId, clusterKey, maximumCash);
          if (!scanned || !canMutate() || isMaintenanceFrozen()) return null;
          if (
            maximumCash &&
            scanned.allSeats
              .filter((seat) => seat.table_id === tableId)
              .some(
                (seat) =>
                  !seat.table ||
                  !isMaximumHorseCashStake(seat.table) ||
                  seat.table.tournament_id !== null ||
                  seat.table.is_deleted === true ||
                  !seat.table.arena ||
                  seat.table.arena.asset === 'diamonds' ||
                  (seat.table.cluster_id && seat.table.cluster?.lightning_enabled !== false)
              )
          )
            return null;
          seats = scanned.cohort.filter((seat) => seat.table_id === tableId);
          if (!seats.length) return new Map<string, HorseTopUpContext>();
          chosen = scanned.chosen;
          cachedPlan = scanned.plan;
        } else {
          const allSeats: Seat[] = [];
          let cursor: string | undefined;
          let complete = false;
          for (let page = 0; page < 20; page++) {
            let query = supabase
              .from('table_seats')
              .select(
                'id,table_id,user_id,club_id,stack,auto_rebuy,is_sitting_out,leave_pending,profile:profiles!fk_table_seats_user_id_profiles!inner(is_horse)' +
                  (maximumCash
                    ? ',table:tables!table_seats_table_id_fkey!inner(cluster_id,game_variant,small_blind,big_blind,tournament_id,is_deleted,arena:clubs!fk_tables_club_id!inner(asset),cluster:cash_games!cluster_id(lightning_enabled))'
                    : '')
              )
              .is('left_at', null)
              .eq('profile.is_horse', true)
              .eq('table_id', tableId)
              .order('id', { ascending: true })
              .limit(500);
            if (cursor) query = query.gt('id', cursor);
            const roster = await query;
            if (roster.error || !roster.data || !canMutate() || isMaintenanceFrozen()) return null;
            const rows = roster.data as unknown as Seat[];
            if (rows.length && cursor && rows[rows.length - 1].id <= cursor) return null;
            allSeats.push(...rows);
            if (rows.length < 500) {
              complete = true;
              break;
            }
            cursor = rows[rows.length - 1].id;
          }
          if (!complete) return null;
          if (
            maximumCash &&
            allSeats.some(
              (seat) =>
                !seat.table ||
                !isMaximumHorseCashStake(seat.table) ||
                seat.table.tournament_id !== null ||
                seat.table.is_deleted === true ||
                !seat.table.arena ||
                seat.table.arena.asset === 'diamonds' ||
                (seat.table.cluster_id && seat.table.cluster?.lightning_enabled !== false)
            )
          )
            return null;
          seats = allSeats;
          if (!seats.length) return new Map<string, HorseTopUpContext>();
          chosen = balancedHorseAutoTopUps(
            allSeats.map((seat) => ({ userId: seat.user_id, autoTopUp: seat.auto_rebuy === true })),
            maximumCash ? MAXIMUM_CASH_AUTO_TOP_UP_SHARE : undefined
          );
          const tablesWithPendingWrites = new Set<string>();
          const knownUserIds = new Set<string>();
          for (const s of allSeats) {
            knownUserIds.add(s.user_id);
            if ((s.auto_rebuy === true) !== chosen.has(s.user_id)) {
              tablesWithPendingWrites.add(s.table_id);
            }
          }
          const standalonePlan: ClusterTopUpPlanCacheEntry = {
            expiresAtMs: Date.now() + HORSE_TOP_UP_CLUSTER_TTL_MS,
            chosen,
            knownUserIds,
            tablesWithPendingWrites,
            financialsByTableUser: new Map(),
          };
          if (clusterTopUpCacheGeneration === genAtStart) {
            clusterTopUpPlanCache.set(planKey, standalonePlan);
            cachedPlan = standalonePlan;
          }
        }
      }

      const out = new Map<string, HorseTopUpContext>();
      if (!seats.length) return out;
      if (shouldWriteTableFlags) {
        // Wave 7B: Parallelize the disjoint [false, true] auto_rebuy PATCHes
        // via Promise.all so a mixed table sync costs 1 RTT instead of 2.
        const flagBatches = ([false, true] as const)
          .map((enabled) => ({
            enabled,
            ids: seats!
              .filter(
                (s) => chosen!.has(s.user_id) === enabled && (s.auto_rebuy === true) !== enabled
              )
              .map((s) => s.id),
          }))
          .filter((b) => b.ids.length > 0);
        if (flagBatches.length > 0) {
          if (!canMutate() || isMaintenanceFrozen()) return null;
          const results = await Promise.all(
            flagBatches.map(async ({ enabled, ids }) => ({
              expected: ids.length,
              updated: await supabase
                .from('table_seats')
                .update({ auto_rebuy: enabled })
                .eq('table_id', tableId)
                .in('id', ids)
                .is('left_at', null)
                .select('id'),
            }))
          );
          for (const { updated, expected } of results) {
            if (updated.error || !updated.data || updated.data.length !== expected) return null;
          }
        }
        if (cachedPlan) cachedPlan.tablesWithPendingWrites.delete(tableId);
      }
      if (!canMutate() || isMaintenanceFrozen()) return null;
      for (const seat of seats)
        out.set(seat.user_id, {
          autoTopUp: chosen.has(seat.user_id),
          clubId: seat.club_id,
          invested: undefined,
          wallet: undefined,
          sittingOut: seat.is_sitting_out === true,
          leaving: seat.leave_pending === true,
        });
      // A full, busted, sitting-out, leaving, or clubless stack cannot need an
      // optional live-stack top-up. Skip club_members + cash_player_session
      // queries completely when zero local horses qualify.
      const eligibleSeats = seats.filter(
        (seat) =>
          chosen.has(seat.user_id) &&
          Boolean(seat.club_id) &&
          Number.isFinite(Number(seat.stack)) &&
          Number(seat.stack) > 0 &&
          Number(seat.stack) < maxBuyIn &&
          !seat.is_sitting_out &&
          !seat.leave_pending
      );
      if (!eligibleSeats.length) return out;
      const userIds = eligibleSeats.map((s) => s.user_id);
      const clubs = [
        ...new Set(eligibleSeats.map((s) => s.club_id).filter((id): id is string => !!id)),
      ];
      const [sessions, wallets] = await Promise.all([
        maximumCash
          ? Promise.resolve({ data: [], error: null })
          : supabase
              .from('cash_player_session')
              .select('player_id,baseline')
              .eq('table_id', tableId)
              .in('player_id', userIds)
              .is('closed_at', null)
              .order('opened_at', { ascending: false }),
        clubs.length
          ? supabase
              .from('club_members')
              .select('user_id,club_id,chip_balance')
              .in('user_id', userIds)
              .in('club_id', clubs)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (
        sessions.error ||
        wallets.error ||
        !sessions.data ||
        !wallets.data ||
        !canMutate() ||
        isMaintenanceFrozen()
      )
        return null;
      const invested = new Map<string, number>();
      for (const row of sessions.data) {
        if (
          !invested.has(row.player_id) &&
          row.baseline !== null &&
          Number.isFinite(Number(row.baseline)) &&
          Number(row.baseline) >= 0
        )
          invested.set(row.player_id, Number(row.baseline));
      }
      const balances = new Map<string, number>();
      for (const row of wallets.data) {
        if (
          row.chip_balance !== null &&
          Number.isFinite(Number(row.chip_balance)) &&
          Number(row.chip_balance) >= 0
        )
          balances.set(`${row.club_id}:${row.user_id}`, Number(row.chip_balance));
      }
      const eligibleUserIds = new Set(userIds);
      for (const [userId, seat] of out) {
        seat.invested = invested.get(userId);
        seat.wallet = balances.get(`${seat.clubId}:${userId}`);
        if (
          cachedPlan &&
          clusterTopUpCacheGeneration === genAtStart &&
          eligibleUserIds.has(userId)
        ) {
          cachedPlan.financialsByTableUser.set(`${tableId}:${userId}`, {
            wallet: seat.wallet,
            invested: seat.invested,
          });
        }
      }
      return out;
    } catch (error) {
      reportError(error, 'DB.read_horse_top_up_batch_failed');
      return null;
    }
  });
}

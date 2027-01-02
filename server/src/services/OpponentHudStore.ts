/**
 * OPPONENT HUD STORE (2026-11-20, PLO-OWNER lane OPPONENT-HUD): the engine main thread's warm shared memory of every
 * opponent's lifetime public profile (engine/opponentHud/OpponentHudProfile.ts).
 *
 * Owner 3:20 PM Chicago Nov 20: "ALL HORSES SHOULD START THIS AS SOON AS A PLAYER JOINS A TABLE, FOR LIGHTNING GAMES
 * AS WELL ... AS WELL AS WHEN THEY MOVE TABLES ... THIS ALL NEEDS TO HAPPEN IN THE FIRST 15 SECONDS". So profiles are
 * loaded by EVENT, ahead of any decision: a player seated at a PLO4/PLO5 cash table (warmHud 'sit'), every dealt
 * player at each hand start (table and Lightning: a Lightning hand is a new table every hand), and at engine boot the
 * profiles updated in the last HUD_BOOT_WINDOW_MS (prewarm). A decision never waits for the database: it takes what is
 * warm (packetFor) and the decision proceeds on the population prior for an opponent that is not.
 *
 * One shared memory for every Horse: the cache is keyed by player and family, not by table or Horse, and every
 * accepted PLO4/PLO5 cash hand is applied to the profiles of everyone dealt in (onAcceptedHand), so a hand any Horse
 * played against him counts for all of them. Persons and Horses are loaded, updated and served identically (nothing
 * here reads a kind flag).
 *
 * Hardening ("SO THEY NEVER BREAK, REGRESS OR MAKE MISTAKES"):
 * - nothing here throws to a caller and nothing blocks one: every database call is bounded (HUD_DB_TIMEOUT_MS), runs
 *   behind the caller and failures are counted (opponent_hud_load_failed / _persist_failed) and retried after a
 *   cool-down;
 * - a hand is applied exactly once, in any order (OpponentHudProfile.applyHudHand: the hand id is the idempotency key,
 *   held in the id ring and the day lists); a load that succeeds after the ring of recent hands has moved past the
 *   time the player was first asked for is followed by a hand_history catch-up from that time (loadGapCatchUp), so an
 *   outage longer than the ring loses no hand; the nightly job only VERIFIES (rebuild from raw rows and compare: it
 *   never writes a count; any difference raises OpponentHudDrift); a profile that failed to
 *   load is never updated (so a partial profile can never be written over the lifetime row); the database upsert
 *   refuses any row with fewer hands or an older watermark than the stored one, and a refused profile is reloaded;
 * - hands accepted while a profile loads are kept in a bounded ring (HUD_RING_MS) and applied to it once it arrives;
 * - the cache is bounded (HUD_CACHE_MAX profiles, least recently used evicted after persisting);
 * - stored rows carry the profile version: a row of another version is ignored (rebuilt by the backfill).
 */
import {
  HUD_FAMILIES,
  HUD_STORE_FAMILIES,
  HUD_STORE_ONLY_FAMILIES,
  applyHudHand,
  emptyHudProfile,
  extractHandDeltas,
  familyForVariant,
  storeFamilyForVariant,
  storeHandRecordFromRow,
  hudDayOf,
  hudHandDigest,
  hudIdPrefix,
  hudProfileBytesBound,
  isHudFamily,
  validHudProfile,
  type HudFamily,
  type HudHandRecord,
  type HudReadFamily,
  type HudStreet,
  type OpponentHudProfile,
  storedRecordHandsFiled,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { validShownJams } from '../engine/opponentHud/ShownJamRecord.js';
import type { ShownJamsField } from '../engine/opponentHud/ShownJamDecision.js';
import {
  OPPONENT_HUD_OPTION,
  buildHudPacket,
  buildHudPacketOpponent,
  hudStakeBand,
  type HudPacketOpponent,
  type HudPriors,
  type HudPopulation,
  parseHudPopulation,
  priorsForStake,
  type OpponentHudPacket,
} from '../engine/opponentHud/OpponentHud.js';
import {
  HUD_BACKFILL_MIN_PAGE_LIMIT,
  HUD_BACKFILL_PAGE_LIMIT,
  isTransientBackfillError,
  withTransientBackfillRetry,
} from '../engine/opponentHud/OpponentHudBackfillPlan.js';
import { noteFire } from '../engine/BrainTelemetry.js';
import { detachPlain } from '../lib/detachPlain.js';
import { keepImmutable } from '../lib/keptImmutable.js';
import { RecentlyUsed } from '../lib/recentlyUsed.js';
import { setOpponentRecordSections } from '../engine/opponentHud/OpponentHudProfile.js';
import type { RecordBetRows } from '../engine/opponentRecord/RecordBetRead.js';
import {
  OPPONENT_RECORD_OPTION,
  recordSizeOf,
  type RecordMode,
  type RecordSpeed,
  recordBetRowsForRead,
  recordPfForRead,
  recordSectionsHandsFiled,
  recordStyleForRead,
  type RecordPfRead,
  type RecordStyleRead,
} from '../engine/opponentRecord/OpponentRecordSections.js';
import {
  wagerCellsOfProfile,
  type WagerCells,
} from '../engine/opponentRecord/OpponentWagerRead.js';
import {
  opponentRecordRead,
  type OpponentRecordPacket,
  type OpponentRecordRead,
  type RecordReadConstants,
} from '../engine/opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from '../engine/opponentRecord/OpponentRecordConstants.js';
import { optionSwitchDecisionOpts, parseOptionSwitchConfig } from '../engine/HorseOptionSwitch.js';
import {
  currentBackgroundDbLaneSource,
  runInBackgroundDbLane,
  runWithServiceDbSource,
} from './supabase/backgroundDatabaseBulkhead.js';
import {
  bindToProcessRoot,
  bindToProcessRootPreservingBackgroundLane,
} from './supabase/dataActorContext.js';

export const HUD_DB_TIMEOUT_MS = 2_000;
/**
 * Seat loads sent at once (alert 466430, 2026-12-31). After an engine cutover every table asks for its seats in the
 * same second, far more reads than the service database lane (SERVICE_DB_MAX_IN_FLIGHT) lets out. HUD_DB_TIMEOUT_MS
 * ran while a read was still parked in that lane, so on December 31 at 07:05Z 153 reads were given up and asked for
 * again although the gateway answered every read it was sent, the slowest in 615 ms. The rest now wait HERE, before
 * their clock starts. Eight is the lane's own bound and about what the measured peak needs (32 reads a second at
 * 265 ms each); it also keeps this store from filling the lane's park queue, which every other service read shares.
 */
export const HUD_SEAT_LOADS_IN_FLIGHT = 8;
export const HUD_RETRY_MS = 15_000;
/**
 * AUDIT-C item 4 (OPPONENT-HUD-FIX-1): a failed or timed-out load is retried on its own timer at these delays (from
 * the failure), so one slow read cannot push readiness past HUD_READY_DEADLINE_MS: even three consecutive 2-second
 * timeouts leave the fourth read inside 15 seconds (2 + 0.5 + 2 + 1.5 + 2 + 3 + 2 = 13 s). Past the schedule the
 * cool-down is HUD_RETRY_MS and the next seat, hand or decision event retries, as before.
 */
export const HUD_RETRY_SCHEDULE_MS: readonly number[] = [500, 1_500, 3_000];
export const HUD_CACHE_MAX = 6_000;
export const HUD_RING_MS = 45 * 60 * 1000;
export const HUD_RING_MAX = 20_000;
/** a load-gap catch-up starts this long before the time the player was first asked for */
export const HUD_LATE_WINDOW_SLACK_MS = 5 * 60_000;
/** a profile is a few tens of KB of JSON: it is written at most every 30 minutes (and caught up from hand_history at
 *  boot, HUD_BOOT_CATCHUP_MS), so the write volume stays small and a restart loses nothing */
export const HUD_PERSIST_MS = 30 * 60_000;
/** Opportunistic mid-session checkpoint: persist a dirty profile once it accumulates at least 25 unsaved deals and 2 minutes
 *  since its last DB read/persist, eliminating 35+-hand active-session crash exposure without DB write churn. */
export const HUD_DIRTY_HANDS_CHECKPOINT = 25;
export const HUD_DIRTY_MIN_INTERVAL_MS = 2 * 60_000;
/** A clean cached profile older than this is re-read on its next hand/decision event (the bound on how long one engine
 *  process can serve a profile during ongoing play without the hands another process saved). */
export const HUD_REFRESH_MS = 30 * 60_000;
/** A clean cached profile older than this is re-read on a seat-arrival event ('sit', 'move', 'lightning'), so hands
 *  saved by another engine process or an operator backfill reach Hand #1 without waiting 30 minutes. */
export const HUD_SEAT_ARRIVAL_REFRESH_MS = 15_000;
/** Profiles per refresh read: smaller than initial seat loads so multi-MB JSONB reads do not abort under bulkhead load. */
export const HUD_REFRESH_BATCH = 20;
/** Timeout for a refresh read (3x HUD_DB_TIMEOUT_MS = 6s) so multi-MB JSONB reads complete cleanly. */
export const HUD_REFRESH_TIMEOUT_MS = HUD_DB_TIMEOUT_MS * 3;
/** Per-key cooldown after a failed refresh read so warm() does not retry-storm on every dealt hand. */
export const HUD_REFRESH_RETRY_MS = 60_000;
/** Bounded fast retries per refresh batch on transient DB pooler / timeout / 5xx contention. */
export const HUD_REFRESH_MAX_RETRIES = 1;
/** Base backoff (ms) before the bounded refresh retry; combined with deterministic jitter (zero Math.random). */
export const HUD_REFRESH_RETRY_BASE_MS = 40;

const TRANSIENT_HUD_REFRESH_ERR_RE =
  /abort|timed?\s*out|pool|too many clients|53300|57014|57p01|08006|08003|40001|econnrefused|epipe|network/i;

/** Deterministic retry backoff in [40, 89] ms so concurrent batches stagger without Math.random(). */
export function hudRefreshRetryDelayMs(attempt: number, batchSize: number): number {
  const a = Math.max(1, Math.floor(attempt));
  const b = Math.max(1, Math.floor(batchSize));
  return HUD_REFRESH_RETRY_BASE_MS + ((a * 37 + b * 13) % 50);
}

/** True when a refresh read failed due to transient DB pooler contention, timeout, abort or 5xx/network hiccup. */
export function isTransientHudRefreshError(err: unknown, aborted = false): boolean {
  if (err instanceof Error && err.message === HUD_SCHEMA_MISSING) return false;
  if (aborted || isTransientBackfillError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return TRANSIENT_HUD_REFRESH_ERR_RE.test(msg);
}
/** Rows per save call (each row is copied when the call is made, so a hand arriving mid-save is never half-sent). */
export const HUD_PERSIST_BATCH = 25;
/** ... and at most this many bytes of profiles per save call, by hudProfileBytesBound (a busy Horse's three day lists
 *  make his row several times the median). */
export const HUD_PERSIST_BATCH_BYTES = 1_500_000;
/** A refused save is merged onto the stored row and retried this many times inside the same persistence. */
export const HUD_PERSIST_MERGE_ROUNDS = 3;
/** Bounded transient retry delays (ms) for a failing persist batch or #sync upsert (up to 2 retries = 3 attempts). */
export const HUD_PERSIST_RETRY_MS: readonly number[] = [200, 600];
export const HUD_BOOT_CATCHUP_MS = 45 * 60_000;
/** Daily 24-hour engine cutover window plus a 2-hour overlap safety margin so every player active in the previous day
 *  is pre-warmed before Hand #1 after the daily restart. */
export const HUD_BOOT_WINDOW_MS = 26 * 3600 * 1000;
/**
 * Boot pages (2026-12-08): rows per read and the page cap of one family. A stored profile is about 47 KB (PLO4/PLO5)
 * to 57 KB (NLH) of JSON, so a 100-row page is at most about 6 MB to receive and parse on the main thread (the
 * 500-row page it replaces was about 28 MB). The cap keeps the former bound of 20,000 rows per family (40 x 500).
 */
export const HUD_BOOT_PAGE_ROWS = 100;
export const HUD_BOOT_MAX_PAGES = 200;
/** One family's boot load (lastBoot): milliseconds are from the activation's start. */
export interface HudBootFamilyStats {
  loaded: number;
  pages: number;
  firstReadyMs: number | null;
  doneMs: number | null;
  failed: boolean;
}
export interface HudBootStats {
  startedAt: number;
  firstReadyMs: number | null;
  families: Partial<Record<HudFamily, HudBootFamilyStats>>;
}
export const HUD_READY_DEADLINE_MS = 15_000;
/** the stored row whose watermark is the sync point (user id not a uuid; never a profile) */
export const HUD_SYNC_ROW = '#sync';
/** switching on more than this long after the last sync point catches up only this much and asks for a backfill */
export const HUD_ACTIVATION_MAX_CATCHUP_MS = 48 * 3600_000;
/**
 * Switch-on catch-up rate limit (VERIFIER 01:45Z / lead 01:50Z): the catch-up reads at most HUD_CATCHUP_PAGE_ROWS hand
 * rows per page and pauses HUD_CATCHUP_PAUSE_MS between pages; a page slower than HUD_CATCHUP_SLOW_MS doubles the pause
 * (up to HUD_CATCHUP_MAX_PAUSE_MS), a fast page halves it back. Seated players come first: while a seat/hand warm load
 * is in flight the catch-up waits (bounded) before its next read. Applying yields the event loop every
 * HUD_CATCHUP_APPLY_SLICE hands, so a decision's packet is never queued behind it.
 */
export const HUD_CATCHUP_PAGE_ROWS = 250;
export const HUD_CATCHUP_MAX_PAGES = 160;
/**
 * AUDIT-24H P1-2: reconcileDay and catchUp never request > 500 rows/page (1,000-row pages
 * cross Supabase PostgREST's 8s statement_timeout), adaptively halve on transient timeouts,
 * and raise the reconcile page cap so daily PLO4+PLO5+NLH volume never trips page limits.
 */
export const HUD_RECONCILE_PAGE_ROWS = HUD_BACKFILL_PAGE_LIMIT;
export const HUD_RECONCILE_MAX_PAGES = 1_600;
/** Live boot prewarm & IPC snapshot families with active decision consumers (PLO4/PLO5 cash). */
export const HUD_LIVE_SNAPSHOT_FAMILIES: readonly HudFamily[] = ['plo4', 'plo5'];
/**
 * NLH cash consumers of the lifetime river record (lead-8 2026-11-27). While one of these options has a switch row that
 * is not off (on, shadow or on_shadow) AND the store is armed, the HEADS-UP RIVER decision of an NLH cash hand carries
 * its opponent's packet (the option reads r.fb.sm.hu / r.fb.bg.hu). Every other NLH decision, and every NLH decision
 * while none is switched, carries nothing, exactly as before (AUDIT-24H P1-2).
 */
export const HUD_NLH_RIVER_CONSUMERS: readonly string[] = [
  'holdemRiverBluffIsPricedOnPeople',
  // sweep41 2026-12-25 (default off): the opening bluff reads the same sized river record
  'holdemOpeningBluffIsPriced',
  'holdemFacingBetIsTwoSidedAndRecencyPriced',
  // holdem-honest-v2 2026-12-08: the facing bet priced on his own evidence (HUD honesty/value shift)
  'holdemFacingBetIsPlannedOnOwnEvidence',
  'holdemCashAdaptationParityIsPriced',
  // lead-14 AGGREAD (default off): the river facing-wager call priced on his wager frequency (t/r stab/lead .hu)
  'opponentWagerFrequencyPricesTheCall',
];
/**
 * NLH cash consumers of the lifetime turn record (lead-9 2026-11-27), the same rule one street earlier: while one of
 * these options has a switch row that is not off AND the store is armed, the HEADS-UP TURN decision of an NLH cash
 * hand carries its opponent's packet (the option reads t.fb.sm.hu / t.fb.bg.hu). Nothing else changes.
 */
export const HUD_NLH_TURN_CONSUMERS: readonly string[] = [
  'holdemTurnBluffIsPricedOnPeople',
  // sweep41 2026-12-25 (default off): the opening bluff reads the same sized turn record
  'holdemOpeningBluffIsPriced',
  'holdemFacingBetIsTwoSidedAndRecencyPriced',
  // holdem-honest-v2 2026-12-08: the facing bet priced on his own evidence (HUD honesty/value shift)
  'holdemFacingBetIsPlannedOnOwnEvidence',
  'holdemCashAdaptationParityIsPriced',
  'opponentWagerFrequencyPricesTheCall',
  // holdemreads20 2026-12-13: the flop/turn first bet priced on a change-aware read of the bettor (lifetime + recency)
  'holdemFlopTurnCallReadsTheBettorChangeAware',
];
/**
 * NLH cash consumers of the lifetime flop record (2026-12-06 NLH cash parity): while one of these options has a
 * switch row that is not off AND the store is armed, the HEADS-UP FLOP decision of an NLH cash hand carries its
 * opponent's packet. Nothing else changes.
 */
export const HUD_NLH_FLOP_CONSUMERS: readonly string[] = [
  'holdemCashAdaptationParityIsPriced',
  // holdemreads20 2026-12-13: the flop/turn first bet priced on a change-aware read of the bettor (lifetime + recency)
  'holdemFlopTurnCallReadsTheBettorChangeAware',
  'cashDefenceTrimColdCalls',
  'holdemFlopTurnClosingRaiseCallIsPriced',
];
/**
 * NLH cash preflop & multiway adaptation parity consumers (N-C1, X-C4): while any of these options is active
 * (on, shadow, on_shadow, or an active split trial), NLH cash decisions on preflop and multiway flop/turn/river
 * (live seats >= 2) carry the opponents' HUD packet. When off, nothing attaches (byte-identical {}).
 */
export const HUD_NLH_PREFLOP_CONSUMERS: readonly string[] = [
  'holdemCashAdaptationParityIsPriced',
  'cashDefenceTrimColdCalls',
  'holdemFlopTurnClosingRaiseCallIsPriced',
];
/**
 * NLH tournament consumers (N-C1, X-C4): while any of these options is active (on, shadow, on_shadow, or an
 * active split trial), NLH tournament decisions on preflop/flop/turn/river (live seats >= 2) carry the opponents'
 * HUD packet. When off, nothing attaches (byte-identical {}).
 */
export const HUD_NLH_TOURNAMENT_CONSUMERS: readonly string[] = [
  OPPONENT_HUD_OPTION,
  'holdemTournamentPostflopParityIsPriced',
  'holdemTournamentShortStackAndBountyIsPriced',
];
/**
 * THE SHOWN RE-JAM RECORD's reader (rejam38, 2026-12-25): while this option is active (on, shadow, on_shadow, or an
 * active split trial) the store is maintained and a Hold'em tournament preflop decision facing ONE all-in opponent
 * carries that opponent's 18 shown re-jam counts (shownJamsSnapshotField). Off: nothing attaches (byte-identical {}).
 */
export const HUD_SHOWN_JAM_CONSUMERS: readonly string[] = [
  'holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams',
];
/**
 * Omaha lifetime HUD consumers (X-C4): while any of these options is active (on, shadow, on_shadow, or an active
 * split trial), the store arms and attaches PLO4/PLO5 cash packets.
 */
export const HUD_OMAHA_CONSUMERS: readonly string[] = [
  OPPONENT_HUD_OPTION,
  'omahaOpponentLifetimeHudDecides',
  'omahaHudReadsAreRecencyBlended',
  'omahaRiverFreqIsRecencyBlended',
  'omahaRiverOpeningIsRecencyAndRaisePriced',
  'omahaSmallBetRangeIsProtected',
  'omahaDeepTurnRealizationIsDynamic',
  'omahaBetSizeReadsFoldElasticity',
  'omahaSeatRelativeAggressionIsPriced',
];
/**
 * OMAHA TOURNAMENT consumers of the lifetime HUD packet (2026-12-28, shared memory swarm, worker shm-store). While one
 * of these options is active (on, shadow, on_shadow, or the active split trial) and the store is armed, a PLO4 / PLO5
 * TOURNAMENT decision (heads-up Sit & Go, Spin, multi-table; preflop to river) carries its opponents' lifetime HUD
 * packet: the by-size counters a tournament price needs (how often he bets when checked to and how big, his fold to
 * a bet by size, the share of his shown bets that were strong). Until Dec 28 the packet reached Omaha in cash only
 * (measured Dec 27: 0 of 45 Omaha tournament first decisions carried it). The first reader is the facing-bet price
 * that reads the bettor (#14828, default OFF): without its name here it was on in no hand, because no tournament
 * decision held the record it reads. A reader adds its name here in its own change. With none of them on nothing is
 * attached and every snapshot is byte-identical.
 * WHAT A READER THAT ADDS ITS NAME BRINGS WITH IT: the packet then stands in front of every Omaha HUD reader that is on
 * for cash. They stay silent in a tournament: aCashOmahaReaderIsSilentInATournament.law.test.ts, and 0 of 3,934
 * recorded tournament decisions moved with all of them on and extreme packets (2026-12-28).
 */
export const HUD_OMAHA_TOURNAMENT_CONSUMERS: readonly string[] = [
  OPPONENT_HUD_OPTION,
  'omahaTournamentFacingBetPriceReadsTheBettor',
];
/**
 * SIX-CARD OMAHA consumers of the one opponent record (2026-12-28). Its own list, apart from
 * OPPONENT_RECORD_CONSUMERS, because the law theLifetimeStoreKeepsSixCardOmaha (item 4) was amended on 2026-12-28
 * (countersigned by lead-28) to allow a named default-OFF six-card reader option here while keeping the HUD packet
 * and read instants closed for PLO6. Pinned by aSixCardOmahaDecisionCarriesTheSharedRecord.law.test.ts.
 */
export const OPPONENT_RECORD_SIX_CARD_CONSUMERS: readonly string[] = [
  'plo6OpponentRecordStartsFromHisSharedRecord',
];
export const HUD_CATCHUP_PAUSE_MS = 200;
export const HUD_CATCHUP_SLOW_MS = 1_000;
export const HUD_CATCHUP_MAX_PAUSE_MS = 10_000;
export const HUD_CATCHUP_APPLY_SLICE = 50;
export const HUD_CATCHUP_SEAT_WAIT_MS = 4_000;
export const HUD_SCHEMA_MISSING = 'opponent hud schema missing';
/** what a page read says when the option went off between its attempts (never transient: nothing is retried) */
export const HUD_SWITCHED_OFF = 'opponent hud switched off';

/** where a nightly verification that could not complete stopped */
export type HudReconcileFailureStage = 'hands_page' | 'page_limit' | 'compare';

/**
 * Every alert this store can raise. Production Alerts files an alert by NAME (smarter_private.reliability_alert_classes):
 * a name with no row there arrives unclassified. everyOpponentRecordAlertHasAClass.law.test.ts fails on a name here
 * that no migration classifies, so a new alert brings its class with it.
 */
export const HUD_ALERT_NAMES = [
  'OpponentHudLoadFailing',
  'OpponentHudProfileLate',
  'OpponentHudPersistFailing',
  'OpponentHudDrift',
  'OpponentHudSyncHeld',
  'OpponentHudPlayerHudSaveFailing',
  'OpponentRecordNotDelivered',
  'OpponentRecordSectionsNotKept',
  'OpponentRecordStoredEmpty',
] as const;
export type HudAlertName = (typeof HUD_ALERT_NAMES)[number];
/** THE DAILY READ-BACK of stored rows (readBackStoredRecords): rows read per game, and the fewest that judge a game */
export const RECORD_READBACK_ROWS = 20;
export const RECORD_READBACK_MIN_ROWS = 5;
/** the store has run this long before its saved rows are judged: hands applied, and more than one save cycle */
export const RECORD_READBACK_WARMUP_MS = 2 * 3600_000;
/** a game that could not be judged (too few saved rows, or a failed read) is asked again after this long */
export const RECORD_READBACK_RETRY_MS = 3600_000;
/** failed read-backs in a row before "the stored record could not be read back" is itself the alert */
export const RECORD_READBACK_MAX_FAILURES = 3;
/** What the last read-back of one game's stored rows found. */
export interface RecordReadBack {
  /** the Chicago day it judged */
  day: string;
  rows: number;
  /** of those rows, the ones holding at least one hand filed by situation */
  filed: number;
  verdict: 'kept' | 'empty' | 'too_few_rows';
}
/** decisions of one game and format in one alert window before "none of them was handed the record" is an alert */
export const MEMORY_DELIVERY_ALERT_MIN_DECISIONS = 30;
/** player-hands applied in one alert window before "none of them was filed by situation" is an alert */
export const RECORD_SECTIONS_ALERT_MIN_HANDS = 50;
export type MemoryDeliveryMode = 'cash' | 'tournament';
/** One game and format's count in a window: decisions asked, and how many were handed each packet. */
export interface MemoryDeliveryCount {
  asked: number;
  record: number;
  hud: number;
  /** decisions asked while a consumer made the packet due on EVERY decision of this game and format */
  recordDue: number;
  hudDue: number;
}
/** load failures (timeouts and errors) in one alert window that raise OpponentHudLoadFailing */
export const HUD_ALERT_LOAD_FAILURES = 5;
export const HUD_ALERT_WINDOW_MS = 5 * 60_000;
/** how often a process that keeps fewer store-only families than exist asks the database again (plo6mem31) */
export const HUD_STORE_FAMILIES_RETRY_MS = 10 * 60_000;
/** the nightly reconciliation runs for the previous Chicago day from this Chicago hour */
export const HUD_RECONCILE_HOUR = 4;
export const HUD_RECONCILE_MINUTE = 40;

export type { OpponentRecordPacket } from '../engine/opponentRecord/OpponentRecordRead.js';
export type HudEvent = 'sit' | 'move' | 'lightning' | 'boot' | 'hand' | 'decision' | 'hud';
const EVENTS: readonly HudEvent[] = ['sit', 'move', 'lightning', 'boot', 'hand', 'decision'];
/**
 * THE SMARTER HUD's read of a cold profile (handlers/playerHud.ts). It is NOT a Horse readiness event: it has its own
 * counter, it never enters `asked` (the 15-second readiness clock, the ready-latency histogram and the late counter
 * are the Horse events' only), and it does nothing at all while the Horse reason is armed, because then every seat is
 * already warmed by the seat and hand events and a HUD request must not move when a Horse's opponent becomes ready.
 */
export const HUD_PLAYER_HUD_EVENT = 'hud' as const;

export interface HudStoredRow {
  user_id: string;
  family: string;
  version: number;
  hands: number;
  wm_ms: number;
  /** the row revision (opponent_hud_profiles.rev): a save names the revision it was built on and is refused when the
   *  stored row has moved (another engine process or the backfill wrote it) */
  rev?: number;
  profile: unknown;
}
export interface OpponentHudStoreDeps {
  read(userIds: string[], family: HudFamily, signal: AbortSignal): Promise<HudStoredRow[]>;
  recent(
    family: HudFamily,
    sinceIso: string,
    afterUser: string | null,
    limit: number,
    signal: AbortSignal
  ): Promise<HudStoredRow[]>;
  upsert(rows: object[], signal: AbortSignal): Promise<string[]>;
  /** public-fields hand rows after (afterAt, afterId), oldest first (fn_opponent_hud_hands_page); optional */
  handsPage?(
    afterAt: string,
    afterId: string,
    limit: number,
    signal: AbortSignal,
    untilIso?: string
  ): Promise<{ id: string; created_at: string }[]>;
  /**
   * The same page as `handsPage` with the hands of the store-only families in it (fn_opponent_hud_hands_page_v3;
   * plo6mem31, 2026-12-25). Read by the store ONLY while it keeps a store-only family; `handsPage` stays the page of
   * the three decision families, for the store before it keeps one and for the player HUD's catch-up, which reads
   * `handsPage` and nothing else. Optional: absent, the store pages `handsPage` and a store-only family is caught up
   * by its backfill alone.
   */
  storeHandsPage?(
    afterAt: string,
    afterId: string,
    limit: number,
    signal: AbortSignal,
    untilIso?: string
  ): Promise<{ id: string; created_at: string }[]>;
  /**
   * The families the DATABASE accepts a profile row for (fn_opponent_hud_store_families; plo6mem31, 2026-12-25).
   * Optional: absent, failing or not yet installed, the store keeps the decision families only (plo4, plo5, nlh),
   * exactly as before a store-only family existed, so an engine released before its migration writes no row the
   * database would refuse.
   */
  storeFamilies?(signal: AbortSignal): Promise<readonly string[]>;
  /** Production Alerts (engine_alerts -> operational_alert_events; never a phone page): raise or resolve one named
   *  condition. Optional; absent, conditions are counted only. */
  alert?(name: HudAlertName, firing: boolean, summary: string): void;
  /** Is the condition open in Production Alerts now, whichever process raised it? Optional; absent, only this
   *  process's own raises are known. */
  alertIsOpen?(name: HudAlertName): boolean;
  now(): number;
  warn?(message: string): void;
  /** pause used by the catch-up rate limit (tests inject a recorder); absent, a real unref'd timer */
  sleep?(ms: number): Promise<void>;
  /** run `fn` after `ms` (the load retry schedule; tests inject a recorder); absent, a real unref'd timer */
  schedule?(ms: number, fn: () => void): void;
}

type Entry =
  | {
      state: 'ready';
      profile: OpponentHudProfile;
      dirty: boolean;
      since: number;
      /** revision of the stored row this profile was built on (0: no stored row) */
      rev: number;
      /** bumped on every change, so a save that was in flight when a hand arrived does not mark it saved */
      seq: number;
      /** time of the oldest hand not yet saved (null: none) */
      dirtyFrom: number | null;
      /** count of accepted deals applied in memory since the last DB read or persist */
      dirtyDeals: number;
      /** last time an opportunistic dirty-hand checkpoint was queued for this entry */
      lastCheckpointAt: number;
      /** when the stored row was last read or written by this process */
      readAt: number;
    }
  /** requestedAt: when the read was sent; Infinity while it still waits for a seat slot */
  | { state: 'loading'; requestedAt: number }
  | { state: 'failed'; retryAt: number };

const key = (family: HudFamily, user: string) => `${family}|${user}`;
type ReadyEntry = Extract<Entry, { state: 'ready' }>;
/** One player's part of a record packet, and exactly what it was built from. */
interface RecordPacketPart {
  constants: RecordReadConstants;
  /** per family read: its warm entry at this change count and this profile, or null when it was not ready */
  from: readonly ({ e: ReadyEntry; seq: number; profile: OpponentHudProfile } | null)[];
  read: OpponentRecordRead;
  bet: RecordBetRows | null;
  sty: RecordStyleRead;
  wag: Partial<Record<HudFamily, WagerCells>>;
  pf: RecordPfRead | null;
}
const storedRev = (r: { rev?: unknown }): number => {
  const n = Number(r.rev);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
/** a hand changed this profile: unsaved from now, and from the hand's time for the read-back after a refused save */
function markChanged(e: ReadyEntry, at: number): void {
  e.dirty = true;
  e.dirtyDeals += 1;
  e.seq += 1;
  if (e.dirtyFrom === null || at < e.dirtyFrom) e.dirtyFrom = at;
}
const UUIDISH = /^[0-9a-f-]{8,64}$/i;

/**
 * Freezes a parsed hand's plain objects and arrays, all the way down (review 2026-12-03, named change 1). The record
 * is kept in the ring and replayed into every later load, and the same record and deltas are handed to the player
 * HUD's recorder (takeParsedHand): frozen, a second consumer cannot change what the lifetime store later reads, and an
 * attempt throws (modules are strict) instead of corrupting a profile. Nothing in the lifetime store writes to them:
 * handRecordFromRow builds them, extractHandDeltas only reads the record (positionsOf sorts a copy), applyHudHand only
 * reads both (bump starts a new tuple, instances are spread into profile.last) and the ring only pushes references.
 * A Map (a delta's stats and xc) cannot be frozen and is left as it is: the store never reads a hand's deltas again
 * after onAcceptedHand returns (a ring replay re-extracts them from the frozen record), so only the record and the
 * delta objects themselves need to hold still.
 */
function deepFreezeParsed<T>(v: T): T {
  if (
    v === null ||
    typeof v !== 'object' ||
    v instanceof Map ||
    v instanceof Set ||
    Object.isFrozen(v)
  )
    return v;
  Object.freeze(v);
  for (const x of Object.values(v as object)) deepFreezeParsed(x);
  return v;
}

function bucket(ms: number): string {
  return ms <= 100
    ? 'le100'
    : ms <= 1000
      ? 'le1000'
      : ms <= 5000
        ? 'le5000'
        : ms <= 15000
          ? 'le15000'
          : 'gt15000';
}

export class OpponentHudStore {
  private readonly cache = new Map<string, Entry>();
  /** first time each player was asked for (event time), cleared when ready: the 15-second clock. Horse events only:
   *  entered only while the Horse reason is armed (review 2026-12-03, named change 2) */
  private readonly asked = new Map<string, { at: number; event: HudEvent }>();
  /**
   * The same first-asked time for a seat, hand, boot, move or lightning event that ran while the Horse reason was OFF
   * (the store maintaining profiles for the player HUD alone). It feeds ONLY the load-gap catch-up check in load(),
   * exactly as `asked` does, and its own counters (opponent_hud_maintain_event_*, opponent_hud_maintain_ready_ms_*):
   * never the Horse readiness clock, the ready-latency histogram (readyLatencies), the late counter, or the Horse-graded
   * opponent_hud_event_* / opponent_hud_ready_* counters. Empty for as long as the Horse reason is armed.
   */
  private readonly maintainAsked = new Map<string, number>();
  private ring: HudHandRecord[] = [];
  private ringHead = 0;
  /** Per-(family|user) index over live `ring` entries so load()/reloadMerge() visit only
   *  the player's own recent hands instead of scanning all 20,000 ring hands per user
   *  synchronously on the main event loop (incident 5dce66d5). */
  private readonly ringByPlayer = new Map<string, HudHandRecord[]>();
  private readonly priors: Record<HudFamily, HudPopulation> = {
    plo4: { family: {}, stakes: {} },
    plo5: { family: {}, stakes: {} },
    nlh: { family: {}, stakes: {} },
    // six-card Omaha's own population (plo6mem31, 2026-12-25): its own '*' row, never PLO5's
    plo6: { family: {}, stakes: {} },
  };
  /** failures and late profiles in the current alert window; the alert states raised */
  private window = { loadFailed: 0, late: 0, persistFailed: 0, schemaMissing: 0 };
  private readonly alerting = new Set<HudAlertName>();
  private reconciledDay: string | null = null;
  private reconciling = false;
  private alertTimer: ReturnType<typeof setInterval> | null = null;
  /** the last nightly verification: day, profiles compared, players that differ, hands hand_history holds that a
   *  profile did not count (missed), hands a profile counted that hand_history does not hold (extra), players whose
   *  day sum differs from the rebuild with the same hands (miscounted). Nothing is ever repaired here. */
  lastReconcile: {
    day: string;
    compared: number;
    drifted: number;
    missed: number;
    extra: number;
    miscounted: number;
  } | null = null;
  /** the last nightly verification that could NOT complete (null once a later one completes): its day, where it
   *  stopped ('hands_page': a hand_history page could not be read, after the bounded retries; 'page_limit': the day
   *  holds more pages than HUD_RECONCILE_MAX_PAGES; 'compare': loading or comparing the profiles) and one bounded
   *  line of the error. Its zero counts mean "not verified", never "clean". */
  lastReconcileFailure: {
    day: string;
    stage: HudReconcileFailureStage;
    reason: string;
    at: number;
  } | null = null;
  /** nightly verifications that could not complete since the process started (operator report) */
  reconcileFailures = 0;
  /** the time of the newest hand the ring has dropped: a profile first asked for before it may have missed hands */
  private ringDroppedAt = -1;
  /** failed load attempts per player since his last ready profile (the retry schedule's position) */
  private readonly loadAttempts = new Map<string, number>();
  /**
   * AUDIT-C items 9/10 (OPPONENT-HUD-FIX-1): why the sync point may not move. 'activating': the switch-on catch-up
   * has not finished; 'catchup': it finished incomplete (a page or a player's load failed; it is re-run on the next
   * alert tick); 'capped': the stored sync point was missing or older than HUD_ACTIVATION_MAX_CATCHUP_MS, so hands
   * between it and the catch-up horizon are counted nowhere. While held, profiles are still saved (each hand once)
   * but '#sync' is never written, so no later activation can start after an uncounted gap; 'capped' raises
   * OpponentHudSyncHeld until the backfill (scripts/opponent-hud-build.ts --apply) has written a fresh sync point.
   */
  private syncHold: 'activating' | 'catchup' | 'capped' | null = null;
  private syncHeldFloor = 0;
  private persistRun: Promise<void> | null = null;
  private gapCatchUp: Promise<void> | null = null;
  private gapFrom: number | null = null;
  /** load-gap catch-ups run (operator report) */
  gapCatchUps = 0;
  /**
   * TWO ARMING REASONS, ONE STORE (2026-12-03, lane ENGINE-FIX, review M5).
   *   horseArmedState      the Horse option omahaOpponentLifetimeHud reads on (setArmed, fed by lane.ts). It alone
   *                        turns on the DECISION CONSUMERS: packetFor, the snapshot field, the NLH river and turn
   *                        consumers, armed().
   *   playerHudArmedState  the player HUD is recording (setPlayerHudReason, fed by services/playerHud). It turns on
   *                        NO decision consumer and changes no decision.
   * armedState is "either": the profiles are loaded, updated by accepted hands, saved and verified exactly as before
   * while it is true. So the paid HUD no longer depends on a Horse strategy switch, and a Horse decision's inputs
   * are the same whatever the second reason reads (OpponentHudPlayerHudReason.test.ts).
   */
  private armedState = false;
  private horseArmedState = false;
  private playerHudArmedState = false;
  /**
   * THE ONE OPPONENT RECORD's CARRY (a consumer of OPPONENT_RECORD_CONSUMERS is not off): a third maintenance reason.
   * On, every seat event warms the player's rows of EVERY family (a first PLO5 hand is read from his PLO4/NLH rows)
   * and decisions carry the record's read. Off: no decision is handed the record.
   *
   * THE RECORD ITSELF IS KEPT WHENEVER THE STORE RUNS (2026-12-27, shared memory swarm, worker shm-store). Its
   * per-context sections were written only while this reason was on, and the only option behind it failed its grade
   * on Dec 5 and has had no switch row since: on Dec 27, 0 of 3,957 stored profiles held a section, so the shared
   * record a reader would be handed was empty for every player
   * (docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md). The sections now follow
   * the store's own arming (applyArming): any reason that keeps the profiles keeps the record. Nothing reads a
   * section unless a consumer is on, so no decision changes.
   */
  private recordArmedState = false;
  setRecordReason(on: boolean): void {
    const next = on === true;
    if (next === this.recordArmedState) return;
    this.recordArmedState = next;
    noteFire(next ? 'opponent_record_reason_on' : 'opponent_record_reason_off');
    this.applyArming();
  }
  recordOn(): boolean {
    return this.recordArmedState && this.armedState;
  }
  /** Omaha HUD consumer flag (null = legacy default true while horseArmedState is true, explicit boolean when set by armOpponentHudFromSwitch). */
  private omahaConsumerState: boolean | null = null;
  setOmahaConsumer(on: boolean | null): void {
    this.omahaConsumerState = on === null ? null : on === true;
  }
  /** True while armed and an Omaha HUD consumer is active: PLO4/PLO5 cash decisions then carry a packet. */
  omahaConsumer(): boolean {
    return this.horseArmedState && (this.omahaConsumerState ?? true);
  }
  /** an NLH river consumer (HUD_NLH_RIVER_CONSUMERS) has a switch row that is not off */
  private nlhRiverConsumerState = false;
  setNlhRiverConsumer(on: boolean): void {
    this.nlhRiverConsumerState = on === true;
  }
  /** True while armed and an NLH river consumer is switched: heads-up NLH cash river decisions then carry a packet. */
  nlhRiverConsumer(): boolean {
    return this.horseArmedState && this.nlhRiverConsumerState;
  }
  /** an NLH turn consumer (HUD_NLH_TURN_CONSUMERS) has a switch row that is not off */
  private nlhTurnConsumerState = false;
  setNlhTurnConsumer(on: boolean): void {
    this.nlhTurnConsumerState = on === true;
  }
  /** True while armed and an NLH turn consumer is switched: heads-up NLH cash turn decisions then carry a packet. */
  nlhTurnConsumer(): boolean {
    return this.horseArmedState && this.nlhTurnConsumerState;
  }
  /** an NLH flop consumer (HUD_NLH_FLOP_CONSUMERS) has a switch row that is not off */
  private nlhFlopConsumerState = false;
  setNlhFlopConsumer(on: boolean): void {
    this.nlhFlopConsumerState = on === true;
  }
  /** True while armed and an NLH flop consumer is switched: heads-up NLH cash flop decisions then carry a packet. */
  nlhFlopConsumer(): boolean {
    return this.horseArmedState && this.nlhFlopConsumerState;
  }
  /** an NLH preflop / multiway cash consumer (HUD_NLH_PREFLOP_CONSUMERS) is active */
  private nlhPreflopConsumerState = false;
  setNlhPreflopConsumer(on: boolean): void {
    this.nlhPreflopConsumerState = on === true;
  }
  /** True while armed and an NLH preflop/adaptation consumer is active (preflop + multiway flop/turn/river NLH cash). */
  nlhPreflopConsumer(): boolean {
    return this.horseArmedState && this.nlhPreflopConsumerState;
  }
  /** an NLH tournament consumer (HUD_NLH_TOURNAMENT_CONSUMERS) is active */
  private nlhTournamentConsumerState = false;
  setNlhTournamentConsumer(on: boolean): void {
    this.nlhTournamentConsumerState = on === true;
  }
  /** True while armed and an NLH tournament HUD consumer is active (preflop/flop/turn/river NLH tournaments). */
  nlhTournamentConsumer(): boolean {
    return this.horseArmedState && this.nlhTournamentConsumerState;
  }
  /** an Omaha tournament consumer (HUD_OMAHA_TOURNAMENT_CONSUMERS) is active */
  private omahaTournamentConsumerState = false;
  setOmahaTournamentConsumer(on: boolean): void {
    this.omahaTournamentConsumerState = on === true;
  }
  /** True while armed and an Omaha tournament HUD consumer is active (PLO4/PLO5 tournaments, every street). */
  omahaTournamentConsumer(): boolean {
    return this.horseArmedState && this.omahaTournamentConsumerState;
  }
  /**
   * a six-card Omaha record consumer (OPPONENT_RECORD_SIX_CARD_CONSUMERS) is active: a maintenance reason of its own
   * (a PLO6 table keeps the store running and a PLO6 seat warms his other games). Never set by the other record
   * consumers: a PLO6 decision is handed the record only through this.
   */
  private sixCardRecordState = false;
  setSixCardRecordConsumer(on: boolean): void {
    const next = on === true;
    if (next === this.sixCardRecordState) return;
    this.sixCardRecordState = next;
    this.applyArming();
  }
  sixCardRecordOn(): boolean {
    return this.sixCardRecordState && this.armedState;
  }
  /** an Omaha tournament record consumer (OPPONENT_RECORD_OMAHA_TOURNAMENT_CONSUMERS) is active */
  private omahaTournamentRecordState = false;
  setOmahaTournamentRecordConsumer(on: boolean): void {
    const next = on === true;
    if (next === this.omahaTournamentRecordState) return;
    this.omahaTournamentRecordState = next;
    this.applyArming();
  }
  omahaTournamentRecordOn(): boolean {
    return this.omahaTournamentRecordState && this.armedState;
  }
  /** A six-card seat's other games: warm his rows of the three decision families (the six-card record reads them). */
  warmDecisionFamilies(userIds: readonly string[], event: HudEvent): void {
    for (const f of HUD_FAMILIES) this.warm(userIds, f, event);
  }
  /** Is the one opponent record handed to decisions of this family (and format) now? */
  recordOnFor(family: HudFamily, mode: MemoryDeliveryMode = 'cash'): boolean {
    if (!isHudFamily(family)) return this.sixCardRecordOn() && this.keeps(family);
    if (
      mode === 'tournament' &&
      (family === 'plo4' || family === 'plo5') &&
      this.omahaTournamentRecordOn()
    ) {
      return true;
    }
    return this.recordOn();
  }
  /**
   * WHO WAS HANDED WHAT, BY GAME AND FORMAT (2026-12-28). Root cause, docs/horse-root-causes.d/
   * the-shared-record-was-kept-only-while-a-dead-option-was-on.md: for three weeks no decision outside PLO4/PLO5 cash
   * was handed the lifetime record and nothing counted it. Every decision snapshot built while the store runs is
   * counted here by game family and format: asked, handed the record packet, handed the HUD packet, and whether a
   * consumer made each packet due on every decision. tickAlerts raises OpponentRecordNotDelivered when a game and
   * format with a packet due was handed none in a whole window. Counts only: no player, no card; nothing reads it to
   * decide.
   */
  private memoryWindow = new Map<string, MemoryDeliveryCount>();
  private readonly memoryTotals = new Map<string, MemoryDeliveryCount>();
  private sectionsWindow = { applied: 0, filed: 0 };
  private readonly sectionsTotals = { applied: 0, filed: 0 };
  /** player-hands applied per game since the store last started running (readBackStoredRecords) */
  private readonly appliedByFamily = new Map<HudFamily, number>();
  private runningSince: number | null = null;
  noteDecisionDelivery(
    family: HudFamily,
    mode: MemoryDeliveryMode,
    what: 'asked' | 'record' | 'hud',
    due?: { record: boolean; hud: boolean }
  ): void {
    if (!this.armedState) return;
    const k = `${family}.${mode}`;
    for (const m of [this.memoryWindow, this.memoryTotals]) {
      let c = m.get(k);
      if (!c) m.set(k, (c = { asked: 0, record: 0, hud: 0, recordDue: 0, hudDue: 0 }));
      c[what] += 1;
      if (what === 'asked' && due) {
        if (due.record) c.recordDue += 1;
        if (due.hud) c.hudDue += 1;
      }
    }
    noteFire(`opponent_memory_${what}_${family}_${mode}`);
  }
  /** Is the HUD packet due on EVERY decision of this family and format now (a consumer with no street condition)? */
  hudDueOnEveryDecision(family: HudFamily, mode: MemoryDeliveryMode): boolean {
    if (!isHudFamily(family)) return false;
    if (mode === 'tournament')
      return family === 'nlh' ? this.nlhTournamentConsumer() : this.omahaTournamentConsumer();
    return family === 'nlh' ? this.nlhPreflopConsumer() : this.omahaConsumer();
  }
  /** Operator / law snapshot of the delivery counts since this process started, by `${family}.${mode}`. */
  deliveryCounts(): Record<string, MemoryDeliveryCount> {
    const out: Record<string, MemoryDeliveryCount> = {};
    for (const [k, c] of [...this.memoryTotals].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
      out[k] = { ...c };
    return out;
  }
  /** Player-hands applied to warm profiles since this process started, and how many left the profile with sections. */
  sectionCounts(): { applied: number; filed: number } {
    return { ...this.sectionsTotals };
  }
  /** the shown re-jam record's reader (HUD_SHOWN_JAM_CONSUMERS) is active */
  private shownJamConsumerState = false;
  setShownJamConsumer(on: boolean): void {
    this.shownJamConsumerState = on === true;
  }
  /** True while the profiles are maintained and the shown re-jam record's reader is active. */
  shownJamConsumer(): boolean {
    return this.armedState && this.shownJamConsumerState;
  }
  /** True while armed and any NLH HUD consumer (cash or tournament) is active. */
  anyNlhConsumer(): boolean {
    return (
      this.horseArmedState &&
      (this.nlhRiverConsumerState ||
        this.nlhTurnConsumerState ||
        this.nlhFlopConsumerState ||
        this.nlhPreflopConsumerState ||
        this.nlhTournamentConsumerState)
    );
  }
  /** the migration is not installed: nothing is read or written until this time (re-probed every 10 minutes) */
  private disabledUntil = 0;
  private persisting = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** One packet entry per (family, user, street), with what it was built from: the main thread builds an opponent's
   *  entry once per minute, street and hand he plays, not once per decision. Only the newest is kept. */
  private readonly packetCache = new RecentlyUsed<{
    hands: number;
    wm: number;
    minute: number;
    entry: HudPacketOpponent;
  }>();
  /** event -> ready latencies (ms) of the last loads, for the operator report */
  readonly readyLatencies: number[] = [];

  constructor(private readonly deps: OpponentHudStoreDeps) {}

  /**
   * Main-side option state (lane.ts feeds the switch reading the workers get). OFF, THE STORE DOES NOTHING AT ALL
   * (VERIFIER 2026-11-20): no database statement, no warm, no after-hand update, no persistence, no reconciliation, no
   * alert, and no packet, so decisions, their keys and the database load are exactly a build without the HUD
   * (OpponentHudStore.test.ts, "option off" law). Switching ON starts the work: the population priors are read, the
   * hands since the last saved sync point (the backfill's end, or the last persistence) are caught up into the stored
   * profiles of everyone who played them, and from then on every seat event warms and every hand updates. Until a
   * player's profile is ready his decisions use the population prior (receipts packet_opponent_missing / _late).
   * Switching OFF saves what changed once and drops the cache.
   */
  setArmed(on: boolean): void {
    const wasHorse = this.horseArmedState;
    this.horseArmedState = on === true;
    // Horse off while the HUD reason keeps the store maintaining: the players still waiting stop counting as Horse
    // readiness (their gap check carries on from maintainAsked). With the HUD reason off, deactivate clears both.
    if (wasHorse && !this.horseArmedState && this.asked.size) {
      for (const [k, v] of this.asked)
        if (!this.maintainAsked.has(k)) this.maintainAsked.set(k, v.at);
      this.asked.clear();
    }
    this.applyArming();
  }
  /**
   * The second arming reason: the player HUD is recording (see the two reasons above). Loads and maintains the
   * profiles exactly as setArmed does; turns on no decision consumer. Off, with the Horse reason also off, the store
   * saves once and drops everything, as before.
   */
  setPlayerHudReason(on: boolean): void {
    const next = on === true;
    if (next === this.playerHudArmedState) return;
    this.playerHudArmedState = next;
    noteFire(next ? 'opponent_hud_player_hud_reason_on' : 'opponent_hud_player_hud_reason_off');
    this.applyArming();
  }
  playerHudReason(): boolean {
    return this.playerHudArmedState;
  }
  private applyArming(): void {
    const next =
      this.horseArmedState ||
      this.playerHudArmedState ||
      this.recordArmedState ||
      this.omahaTournamentRecordState ||
      this.sixCardRecordState;
    if (next === this.armedState) return;
    this.armedState = next;
    this.runningSince = next ? this.deps.now() : null;
    this.appliedByFamily.clear();
    // the record is kept whenever the store runs, before the activation applies its first hand (see recordArmedState)
    setOpponentRecordSections(next);
    if (next) {
      noteFire('opponent_hud_activated');
      void this.activate();
    } else {
      noteFire('opponent_hud_deactivated');
      void this.deactivate();
    }
  }
  private activating: Promise<void> | null = null;
  private activationPending = false;
  private priorsReadFailed = false;
  /**
   * THE STORE-ONLY FAMILIES THIS PROCESS KEEPS (plo6mem31, 2026-12-25): the ones of HUD_STORE_ONLY_FAMILIES the
   * database said it accepts (deps.storeFamilies). Empty until it has answered. A family outside it is not parsed,
   * warmed, applied, saved or counted: the store behaves exactly as it did before the family existed. Nothing that
   * reaches a decision reads this (a decision family is always kept and never listed here).
   */
  private readonly storeOnlyKept = new Set<HudFamily>();
  private storeFamiliesAskedAt = Number.NEGATIVE_INFINITY;
  /** Does this process keep a profile for the family: a decision family always, a store-only one once accepted. */
  keeps(family: HudFamily): boolean {
    return isHudFamily(family) || this.storeOnlyKept.has(family);
  }
  /** The store's parser for a hand row: a hand of a family this process does not keep is refused as before. */
  private recordOfRow(row: unknown): ReturnType<typeof storeHandRecordFromRow> {
    const rec = storeHandRecordFromRow(row);
    return typeof rec !== 'string' && !this.keeps(rec.family) ? 'not_plo45' : rec;
  }
  /**
   * Ask the database which store-only families it accepts (bounded; never throws). An unreadable answer changes
   * nothing. A family that is no longer accepted is dropped with its warm profiles (they could not be saved).
   */
  async refreshStoreFamilies(): Promise<void> {
    if (!this.deps.storeFamilies) return;
    this.storeFamiliesAskedAt = this.deps.now();
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS);
    (t as { unref?: () => void }).unref?.();
    try {
      const named = await this.deps.storeFamilies(ac.signal);
      if (!Array.isArray(named)) return;
      for (const family of HUD_STORE_ONLY_FAMILIES) {
        if (named.includes(family)) {
          if (!this.storeOnlyKept.has(family)) noteFire(`opponent_hud_store_family_kept_${family}`);
          this.storeOnlyKept.add(family);
        } else if (this.storeOnlyKept.delete(family)) {
          noteFire(`opponent_hud_store_family_dropped_${family}`);
          const prefix = `${family}|`;
          for (const k of [...this.cache.keys()]) if (k.startsWith(prefix)) this.cache.delete(k);
        }
      }
    } catch {
      noteFire('opponent_hud_store_families_failed');
    } finally {
      clearTimeout(t);
    }
  }
  /** the last activation catch-up: from, hands applied, players loaded, milliseconds */
  lastActivation: {
    fromMs: number;
    applied: number;
    loaded: number;
    ms: number;
    capped: boolean;
  } | null = null;
  private async activate(): Promise<void> {
    if (this.activating) return this.activating;
    this.activating = (async () => {
      const startedAt = this.deps.now();
      try {
        const syncMs = await this.loadPriors();
        if (this.priorsReadFailed) {
          // the database could not be read: retried on the next alert tick (counted as a load failure)
          this.activationPending = true;
          this.window.loadFailed += 1;
          noteFire('opponent_hud_activation_failed');
          return;
        }
        this.activationPending = false;
        const floor = startedAt - HUD_ACTIVATION_MAX_CATCHUP_MS;
        const capped = syncMs === null || !(syncMs > floor);
        const fromMs = Math.max(floor, (syncMs ?? floor) - HUD_RING_MS);
        if (this.syncHold !== 'capped' || !capped) this.syncHold = 'activating';
        if (capped) {
          noteFire('opponent_hud_catchup_capped');
          noteFire('opponent_hud_sync_held');
          this.syncHold = 'capped';
          this.syncHeldFloor = floor;
          this.setAlert(
            'OpponentHudSyncHeld',
            true,
            'opponent HUD switched on with no sync point or one older than 48 hours: the hands before the catch-up are counted nowhere, so the sync point is held until the backfill runs (scripts/opponent-hud-build.ts --apply)'
          );
        }
        // boot / cutover: every profile updated in the last HUD_BOOT_WINDOW_MS is warm before the catch-up reads a
        // page (AUDIT-C item 5: the 'boot' trigger, measured as opponent_hud_ready_boot_ms_*)
        await this.prewarmProfiles(startedAt);
        const r = await this.catchUpInto(fromMs, null);
        const { complete, ...counts } = r;
        this.lastActivation = { fromMs, ...counts, ms: this.deps.now() - startedAt, capped };
        if (!complete) {
          // re-run on the next alert tick (idempotent: each hand is applied once); the sync point stays where it is
          noteFire('opponent_hud_catchup_incomplete');
          this.window.loadFailed += 1;
          this.activationPending = true;
          if (this.syncHold !== 'capped') this.syncHold = 'catchup';
        } else if (!capped) {
          this.syncHold = null;
          this.setAlert('OpponentHudSyncHeld', false, 'opponent HUD sync point is current');
        }
        noteFire('opponent_hud_activation_done');
        if (this.armedState) await this.persist();
      } catch {
        noteFire('opponent_hud_activation_failed');
        this.activationPending = true;
        if (this.syncHold !== 'capped') this.syncHold = 'catchup';
      } finally {
        this.activating = null;
      }
    })();
    return this.activating;
  }
  private async deactivate(): Promise<void> {
    try {
      await this.persist(true);
    } finally {
      if (!this.armedState) {
        this.cache.clear();
        this.asked.clear();
        this.maintainAsked.clear();
        this.clearRing();
        this.packetCache.clear();
        this.recordPartCache.clear();
        this.loadAttempts.clear();
        this.inFlightRefreshes.clear();
        this.refreshRetryAt.clear();
        this.syncHold = null;
        for (const name of [...this.alerting])
          this.setAlert(name, false, 'opponent HUD switched off');
      }
    }
  }

  /**
   * Catch the stored profiles of every player in the PLO4/PLO5 cash hands from `fromMs` (to `toMs`, or now) up with
   * those hands: pass 1 names the players, their profiles are loaded (bounded batches), pass 2 applies each hand once
   * (a hand already in a profile is refused by its id or as older than its watermark). Never throws.
   */
  private async catchUpInto(
    fromMs: number,
    toMs: number | null
  ): Promise<{ applied: number; loaded: number; complete: boolean }> {
    const out = { applied: 0, loaded: 0, complete: false };
    if (!this.deps.handsPage) return { ...out, complete: true };
    let walked = true;
    const st = this.catchupStats;
    const sleep = (ms: number): Promise<void> =>
      this.deps.sleep
        ? this.deps.sleep(ms)
        : new Promise((r) => {
            const t = setTimeout(r, ms);
            (t as { unref?: () => void }).unref?.();
          });
    let pause = HUD_CATCHUP_PAUSE_MS;
    // seated players first: a seat / hand warm load in flight goes ahead of the next catch-up read (bounded wait)
    const yieldToSeats = async (): Promise<void> => {
      const until = this.deps.now() + HUD_CATCHUP_SEAT_WAIT_MS;
      let waited = false;
      while (this.seatLoads > 0 && this.armedState && this.deps.now() < until) {
        waited = true;
        await sleep(50);
      }
      if (waited) st.yieldedToSeats += 1;
    };
    const walk = async (visit: (rec: HudHandRecord) => void): Promise<void> => {
      let afterAt = new Date(fromMs).toISOString();
      let afterId = '00000000-0000-0000-0000-000000000000';
      const untilIso = toMs === null ? undefined : new Date(toMs).toISOString();
      for (let page = 0; page < 2000; page++) {
        if (!this.armedState) return;
        if (page > 0) {
          await sleep(pause);
          st.pausedMs += pause;
        }
        await yieldToSeats();
        const t0 = this.deps.now();
        // the same bounded adaptive retry as catchUp / reconcileDay (at most 4 retries of a page, each on half the
        // rows): one statement timeout no longer ends the switch-on / gap catch-up. A retry is never started once
        // the option is off, and a slow or retried page still doubles the pause below (its time includes the waits).
        const { rows, usedLimit } = await this.fetchHandsPageWithRetry(
          afterAt,
          afterId,
          HUD_CATCHUP_PAGE_ROWS,
          untilIso,
          () => this.armedState,
          () => {
            st.retries += 1;
          }
        );
        const took = this.deps.now() - t0;
        st.pages += 1;
        st.dbMs += took;
        if (took > HUD_CATCHUP_SLOW_MS) {
          pause = Math.min(HUD_CATCHUP_MAX_PAUSE_MS, pause * 2);
          st.backoffs += 1;
          noteFire('opponent_hud_catchup_backoff');
        } else pause = Math.max(HUD_CATCHUP_PAUSE_MS, Math.floor(pause / 2));
        st.maxPauseMs = Math.max(st.maxPauseMs, pause);
        if (!rows.length) return;
        st.rows += rows.length;
        let n = 0;
        for (const r of rows) {
          const rec = this.recordOfRow(r);
          if (typeof rec !== 'string') visit(rec);
          if (++n % HUD_CATCHUP_APPLY_SLICE === 0) await sleep(0);
        }
        afterAt = rows[rows.length - 1].created_at;
        afterId = rows[rows.length - 1].id;
        if (rows.length < usedLimit) return;
      }
      walked = false; // the page bound ran out before the last hand
    };
    try {
      const players = new Map<HudFamily, Set<string>>(
        HUD_STORE_FAMILIES.map((f) => [f, new Set<string>()])
      );
      await walk((rec) => {
        for (const seat of rec.seats) players.get(rec.family)!.add(seat.userId);
      });
      for (const [family, users] of players) {
        const cold = [...users].filter((u) => this.cache.get(key(family, u))?.state !== 'ready');
        for (let i = 0; i < cold.length; i += 50) {
          if (!this.armedState) return out;
          if (i > 0) {
            await sleep(pause);
            st.pausedMs += pause;
          }
          await yieldToSeats();
          await runInBackgroundDbLane('opponent_hud_store', () =>
            this.load(cold.slice(i, i + 50), family, fromMs, true)
          );
          out.loaded += Math.min(50, cold.length - i);
        }
      }
      // a player whose load failed has none of these hands: the catch-up is incomplete (re-run, never skipped)
      let allLoaded = true;
      for (const [family, users] of players)
        for (const u of users)
          if (this.cache.get(key(family, u))?.state !== 'ready') allLoaded = false;
      await walk((rec) => {
        if (!this.armedState) return;
        const deltas = extractHandDeltas(rec);
        for (const d of deltas) {
          const e = this.cache.get(key(rec.family, d.user));
          if (e?.state === 'ready' && applyHudHand(e.profile, rec, deltas) === null) {
            markChanged(e, rec.at);
            out.applied += 1;
          }
        }
      });
      out.complete = walked && allLoaded && this.armedState;
    } catch {
      noteFire('opponent_hud_catchup_failed');
    }
    return out;
  }
  /** seat / hand warm loads in flight (the catch-up yields to them) */
  private seatLoads = 0;
  /** the switch-on catch-up's rate-limit counters (pages, rows, database ms, pauses, backoffs, yields to seats,
   *  page reads repeated after a transient error) */
  readonly catchupStats = {
    pages: 0,
    rows: 0,
    dbMs: 0,
    pausedMs: 0,
    maxPauseMs: 0,
    backoffs: 0,
    yieldedToSeats: 0,
    /** page reads repeated after a transient database error (statement timeout, 502/503/504, ...) */
    retries: 0,
  };
  /** Armed FOR HORSE DECISIONS (the Horse reason): what every decision consumer asks. */
  armed(): boolean {
    return this.horseArmedState;
  }
  /** Loading, updating and saving profiles (either reason). */
  maintaining(): boolean {
    return this.armedState;
  }

  /** Warm the named players' profiles for a family (event-driven, fire and forget, never throws). */
  warm(userIds: readonly string[], family: HudFamily, event: HudEvent): void {
    try {
      if (!this.armedState) return;
      if (!HUD_STORE_FAMILIES.includes(family) || !this.keeps(family)) return;
      if (this.deps.now() < this.disabledUntil) return;
      const playerHudRead = event === HUD_PLAYER_HUD_EVENT;
      if (playerHudRead) {
        // while the Horse reason is armed the seat and hand events already warm every seat: a HUD request then
        // changes nothing in this store, so it cannot move when a Horse's opponent becomes ready
        if (this.horseArmedState) return;
        noteFire('opponent_hud_player_hud_read');
      } else if (this.horseArmedState)
        noteFire(`opponent_hud_event_${EVENTS.includes(event) ? event : 'hand'}`);
      // the Horse reason is off: the same warm is HUD-only maintenance, counted under its own name (never Horse-graded)
      else noteFire(`opponent_hud_maintain_event_${EVENTS.includes(event) ? event : 'hand'}`);
      const now = this.deps.now();
      const refreshThresholdMs =
        event === 'sit' || event === 'move' || event === 'lightning'
          ? HUD_SEAT_ARRIVAL_REFRESH_MS
          : HUD_REFRESH_MS;
      const want: string[] = [];
      const stale: string[] = [];
      for (const u of new Set(userIds)) {
        if (typeof u !== 'string' || !UUIDISH.test(u)) continue;
        const k = key(family, u);
        const e = this.cache.get(k);
        if (e?.state === 'ready') {
          this.touch(k, e);
          // the bound on a cross-process stale read: a clean profile is re-read once it is refreshThresholdMs old
          // (HUD_SEAT_ARRIVAL_REFRESH_MS on 'sit'/'move'/'lightning', HUD_REFRESH_MS otherwise; a changed one is
          // checked against the stored row by its next save); it stays ready meanwhile
          if (
            !e.dirty &&
            now - e.readAt > refreshThresholdMs &&
            !this.inFlightRefreshes.has(k) &&
            now >= (this.refreshRetryAt.get(k) ?? 0)
          )
            stale.push(u);
          continue;
        }
        if (!playerHudRead) {
          if (this.horseArmedState) {
            if (!this.asked.has(k)) this.asked.set(k, { at: now, event });
          } else if (!this.maintainAsked.has(k)) this.maintainAsked.set(k, now);
        }
        if (e?.state === 'loading' && now - e.requestedAt < HUD_DB_TIMEOUT_MS * 2) continue;
        if (e?.state === 'failed' && now < e.retryAt) continue;
        want.push(u);
      }
      for (let i = 0; i < want.length; i += 50) {
        this.seatLoads += 1;
        void this.load(want.slice(i, i + 50), family).finally(() => {
          this.seatLoads -= 1;
        });
      }
      for (let i = 0; i < stale.length; i += HUD_REFRESH_BATCH)
        void this.reloadMerge(family, stale.slice(i, i + HUD_REFRESH_BATCH)).catch(() => undefined);
    } catch {
      noteFire('opponent_hud_warm_error');
    }
  }

  /**
   * Bounded boot/seat prewarm (2026-12-29): kicks off `warm()` for active seated players and awaits their in-flight
   * loads up to `timeoutMs` so the first decision after an engine restart does not race cold, while never blocking
   * the event loop beyond the bounded cap. Never throws.
   */
  async warmAndAwait(
    family: HudFamily,
    userIds: readonly string[],
    timeoutMs = 150,
    event: HudEvent = 'boot'
  ): Promise<{ ready: number; pending: number; timedOut: boolean }> {
    try {
      if (!this.armedState || !HUD_STORE_FAMILIES.includes(family) || !this.keeps(family))
        return { ready: 0, pending: 0, timedOut: false };
      if (this.deps.now() < this.disabledUntil) return { ready: 0, pending: 0, timedOut: false };
      const validIds = [...new Set(userIds)].filter(
        (u) => typeof u === 'string' && UUIDISH.test(u)
      );
      if (validIds.length === 0) return { ready: 0, pending: 0, timedOut: false };
      this.warm(validIds, family, event);
      const pendingPromises = new Set<Promise<void>>();
      for (const u of validIds) {
        if (this.ready(u, family)) continue;
        const p = this.inFlightLoads.get(key(family, u));
        if (p && !this.backgroundLoadPromises.has(p)) pendingPromises.add(p);
      }
      let timedOut = false;
      if (pendingPromises.size > 0) {
        const capMs = Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 150);
        let timer: ReturnType<typeof setTimeout> | null = null;
        const settled = Promise.allSettled([...pendingPromises]).then(() => false);
        const expired = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), capMs);
          (timer as { unref?: () => void }).unref?.();
        });
        try {
          timedOut = await Promise.race([settled, expired]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      let ready = 0;
      for (const u of validIds) if (this.ready(u, family)) ready += 1;
      return { ready, pending: validIds.length - ready, timedOut };
    } catch {
      return { ready: 0, pending: 0, timedOut: false };
    }
  }

  /**
   * Bounded pre-deal / seat prewarm across all families required for `variant` (2026-12-29): kicks off
   * seat/cross-game `warm()` and awaits all pending in-flight loads across the required families up to `timeoutMs`.
   * Fast-paths immediately with zero timer allocation when every required profile is already `'ready'` or the store
   * is unarmed. Never throws.
   */
  async warmSeatsAndAwait(
    userIds: readonly string[],
    variant: unknown,
    tournament: boolean,
    timeoutMs = 150,
    event: HudEvent = 'hand'
  ): Promise<{ ready: number; pending: number; timedOut: boolean }> {
    try {
      const family = storeFamilyOf(variant);
      void tournament;
      if (!this.armedState || !family) return { ready: 0, pending: 0, timedOut: false };
      if (this.deps.now() < this.disabledUntil) return { ready: 0, pending: 0, timedOut: false };
      const validIds = [...new Set(userIds)].filter(
        (u) => typeof u === 'string' && UUIDISH.test(u)
      );
      if (validIds.length === 0) return { ready: 0, pending: 0, timedOut: false };
      const requiredFamilies: HudFamily[] = [];
      if (!isHudFamily(family)) {
        if (this.keeps(family)) requiredFamilies.push(family);
        if (this.sixCardRecordOn()) {
          for (const f of HUD_FAMILIES) if (!requiredFamilies.includes(f)) requiredFamilies.push(f);
        }
      } else {
        requiredFamilies.push(family);
        if (
          this.recordOn() ||
          (tournament && (family === 'plo4' || family === 'plo5') && this.omahaTournamentRecordOn())
        ) {
          for (const other of HUD_FAMILIES) if (other !== family) requiredFamilies.push(other);
        }
      }
      if (requiredFamilies.length === 0) return { ready: 0, pending: 0, timedOut: false };
      for (const fam of requiredFamilies) this.warm(validIds, fam, event);
      const pendingPromises = new Set<Promise<void>>();
      for (const fam of requiredFamilies) {
        for (const u of validIds) {
          if (this.ready(u, fam)) continue;
          const p = this.inFlightLoads.get(key(fam, u));
          if (p && !this.backgroundLoadPromises.has(p)) pendingPromises.add(p);
        }
      }
      let timedOut = false;
      if (pendingPromises.size > 0) {
        const capMs = Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 150);
        let timer: ReturnType<typeof setTimeout> | null = null;
        const settled = Promise.allSettled([...pendingPromises]).then(() => false);
        const expired = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), capMs);
          (timer as { unref?: () => void }).unref?.();
        });
        try {
          timedOut = await Promise.race([settled, expired]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      let ready = 0;
      for (const u of validIds) {
        if (requiredFamilies.every((fam) => this.ready(u, fam))) ready += 1;
      }
      return { ready, pending: validIds.length - ready, timedOut };
    } catch {
      return { ready: 0, pending: 0, timedOut: false };
    }
  }

  /** Seat loads holding a slot, and the ones waiting for one, oldest first (HUD_SEAT_LOADS_IN_FLIGHT). */
  private seatSlotsHeld = 0;
  private readonly seatSlotWaiters: (() => void)[] = [];
  /** The slot was counted for this waiter by releaseSeatSlot, so a new load can never take it in between. */
  private waitForSeatSlot(): Promise<void> | null {
    if (this.seatSlotsHeld < HUD_SEAT_LOADS_IN_FLIGHT) {
      this.seatSlotsHeld += 1;
      return null;
    }
    noteFire('opponent_hud_load_waited_seen');
    return new Promise((resolve) => this.seatSlotWaiters.push(resolve));
  }
  private releaseSeatSlot(): void {
    const next = this.seatSlotWaiters.shift();
    if (next) next();
    else this.seatSlotsHeld -= 1;
  }

  private readonly inFlightLoads = new Map<string, Promise<void>>();
  private readonly backgroundLoadPromises = new WeakSet<Promise<void>>();

  private touch(k: string, e: Entry): void {
    this.cache.delete(k);
    this.cache.set(k, e);
  }

  /** `coveredFrom`: the caller is a hand_history catch-up from that time, which will apply these players' hands */
  private async load(
    users: string[],
    family: HudFamily,
    coveredFrom?: number,
    backgroundOnly = false
  ): Promise<void> {
    const uniqueUsers = [...new Set(users)];
    const joined = new Set<Promise<void>>();
    const mine: string[] = [];
    const nowAtStart = this.deps.now();
    for (const u of uniqueUsers) {
      const k = key(family, u);
      const existing = this.inFlightLoads.get(k);
      const cur = this.cache.get(k);
      if (
        existing &&
        cur?.state === 'loading' &&
        nowAtStart - cur.requestedAt < HUD_DB_TIMEOUT_MS * 2
      ) {
        joined.add(existing);
      } else {
        mine.push(u);
      }
    }
    if (!mine.length) {
      if (joined.size > 0) await Promise.allSettled([...joined]);
      return;
    }
    const keys = mine.map((u) => key(family, u));
    let finish!: () => void;
    const tracked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    if (backgroundOnly || coveredFrom !== undefined) {
      this.backgroundLoadPromises.add(tracked);
    }
    for (const k of keys) this.inFlightLoads.set(k, tracked);
    // A READ IS TIMED FROM WHEN IT IS SENT: a seat load past the bound waits here with no clock running. While it
    // waits its players read as "loading, not yet sent", so another event for them joins it however long it waits.
    // Retries and catch-ups run in the background lane and take no seat slot.
    const seatLoad = !backgroundOnly && coveredFrom === undefined;
    const slot = seatLoad ? this.waitForSeatSlot() : null;
    if (slot) {
      for (const u of mine)
        this.cache.set(key(family, u), {
          state: 'loading',
          requestedAt: Number.POSITIVE_INFINITY,
        });
      await slot;
    }
    let slotHeld = seatLoad;
    const freeSlot = (): void => {
      if (!slotHeld) return;
      slotHeld = false;
      this.releaseSeatSlot();
    };
    if (slot && !this.armedState) {
      // switched off while it waited: nothing is sent and nothing stays marked as loading
      for (const k of keys) {
        if (this.cache.get(k)?.state === 'loading') this.cache.delete(k);
        if (this.inFlightLoads.get(k) === tracked) this.inFlightLoads.delete(k);
      }
      freeSlot();
      finish();
      return;
    }
    const startedAt = this.deps.now();
    for (const u of mine)
      if (this.cache.get(key(family, u))?.state !== 'ready')
        this.cache.set(key(family, u), { state: 'loading', requestedAt: startedAt });
    const ac = new AbortController();
    const t = setTimeout(() => {
      ac.abort();
      // a read that ignores its abort must not keep the slot from the next table
      freeSlot();
    }, HUD_DB_TIMEOUT_MS);
    (t as { unref?: () => void }).unref?.();
    try {
      const rows = await this.deps.read(mine, family, ac.signal);
      const byUser = new Map<string, { profile: OpponentHudProfile; rev: number }>();
      for (const r of Array.isArray(rows) ? rows : []) {
        if (r && r.family === family && validHudProfile(r.profile) && r.profile.user === r.user_id)
          byUser.set(r.user_id, { profile: r.profile, rev: storedRev(r) });
      }
      const now = this.deps.now();
      let gapFrom: number | null = null;
      for (const u of mine) {
        // another load of the same player finished first and hands may already be counted into it: it stays
        if (this.cache.get(key(family, u))?.state === 'ready') continue;
        // a player without a stored row (new, or not yet backfilled) starts empty: the population prior
        const got = byUser.get(u);
        const profile = got?.profile ?? emptyHudProfile(u, family);
        let ringFrom: number | null = null;
        for (const h of this.ringForPlayer(family, u))
          if (applyHudHand(profile, h) === null)
            ringFrom = ringFrom === null ? h.at : Math.min(ringFrom, h.at);
        // asked for before the oldest hand the ring still holds: the hands he played meanwhile are read back from
        // hand_history (each still once)
        const askedAt =
          this.asked.get(key(family, u))?.at ?? this.maintainAsked.get(key(family, u));
        if (askedAt !== undefined && askedAt <= this.ringDroppedAt)
          gapFrom = Math.min(gapFrom ?? askedAt, askedAt);
        const e = this.setReady(family, u, profile, now, got?.rev ?? 0);
        // a hand of the ring that the stored row did not hold is unsaved: it is written by the next persistence
        if (ringFrom !== null) markChanged(e, ringFrom);
      }
      noteFire('opponent_hud_load_ok');
      if (gapFrom !== null && !(coveredFrom !== undefined && coveredFrom <= gapFrom))
        this.loadGapCatchUp(gapFrom);
    } catch (error) {
      const now = this.deps.now();
      if (error instanceof Error && error.message === HUD_SCHEMA_MISSING) {
        this.disabledUntil = now + 10 * 60_000;
        noteFire('opponent_hud_schema_missing');
        this.window.schemaMissing += 1;
      }
      const schemaMissing = now < this.disabledUntil;
      const retry = new Map<number, string[]>();
      for (const u of mine) {
        const k = key(family, u);
        // Never overwrite a newer in-flight load or an already-ready profile with a superseded failed attempt.
        if (this.inFlightLoads.get(k) !== tracked || this.cache.get(k)?.state === 'ready') continue;
        const attempt = this.loadAttempts.get(k) ?? 0;
        this.loadAttempts.set(k, attempt + 1);
        const delay =
          !schemaMissing && attempt < HUD_RETRY_SCHEDULE_MS.length
            ? HUD_RETRY_SCHEDULE_MS[attempt]
            : HUD_RETRY_MS;
        this.cache.set(k, { state: 'failed', retryAt: now + delay });
        if (delay !== HUD_RETRY_MS) retry.set(delay, [...(retry.get(delay) ?? []), u]);
      }
      while (this.loadAttempts.size > HUD_CACHE_MAX)
        this.loadAttempts.delete(this.loadAttempts.keys().next().value!);
      for (const [delay, list] of retry) this.later(delay, () => this.retryFailed(family, list));
      noteFire(ac.signal.aborted ? 'opponent_hud_load_timeout' : 'opponent_hud_load_failed');
      this.window.loadFailed += 1;
    } finally {
      clearTimeout(t);
      freeSlot();
      for (const k of keys) if (this.inFlightLoads.get(k) === tracked) this.inFlightLoads.delete(k);
      finish();
    }
    if (joined.size > 0) await Promise.allSettled([...joined]);
  }

  /** One catch-up at a time from the earliest gap asked for; a gap noted while one runs starts the next. Never throws. */
  private later(ms: number, fn: () => void): void {
    const run = () => {
      try {
        fn();
      } catch {
        noteFire('opponent_hud_retry_error');
      }
    };
    if (this.deps.schedule) this.deps.schedule(ms, run);
    else (setTimeout(run, ms) as { unref?: () => void }).unref?.();
  }
  /** the retry schedule's timer: reload the players still failed whose retry time has come (never throws) */
  private retryFailed(family: HudFamily, users: readonly string[]): void {
    if (!this.armedState || this.deps.now() < this.disabledUntil) return;
    const now = this.deps.now();
    const due = users.filter((u) => {
      const e = this.cache.get(key(family, u));
      return e?.state === 'failed' && now >= e.retryAt;
    });
    if (!due.length) return;
    noteFire('opponent_hud_load_retry');
    for (let i = 0; i < due.length; i += 50) {
      this.seatLoads += 1;
      void runInBackgroundDbLane('opponent_hud_store', () =>
        this.load(due.slice(i, i + 50), family, undefined, true)
      ).finally(() => {
        this.seatLoads -= 1;
      });
    }
  }

  private loadGapCatchUp(fromMs: number): void {
    this.gapFrom = Math.min(this.gapFrom ?? fromMs, fromMs);
    if (this.gapCatchUp || !this.armedState) return;
    const from = this.gapFrom - HUD_LATE_WINDOW_SLACK_MS;
    this.gapFrom = null;
    noteFire('opponent_hud_gap_catchup');
    this.gapCatchUps += 1;
    this.gapCatchUp = this.catchUpInto(from, null)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.gapCatchUp = null;
        if (this.gapFrom !== null) this.loadGapCatchUp(this.gapFrom);
      });
  }

  private setReady(
    family: HudFamily,
    u: string,
    profile: OpponentHudProfile,
    now: number,
    rev = 0
  ): ReadyEntry {
    const k = key(family, u);
    const prev = this.cache.get(k);
    this.cache.delete(k);
    const entry: ReadyEntry = {
      state: 'ready',
      profile,
      dirty: prev?.state === 'ready' ? prev.dirty : false,
      since: now,
      rev,
      seq: prev?.state === 'ready' ? prev.seq + 1 : 0,
      dirtyFrom: prev?.state === 'ready' ? prev.dirtyFrom : null,
      dirtyDeals: prev?.state === 'ready' && prev.dirty ? prev.dirtyDeals : 0,
      lastCheckpointAt: prev?.state === 'ready' ? prev.lastCheckpointAt : 0,
      readAt: now,
    };
    this.cache.set(k, entry);
    this.loadAttempts.delete(k);
    const asked = this.asked.get(k);
    if (asked) {
      const ms = Math.max(0, now - asked.at);
      noteFire(`opponent_hud_ready_ms_${bucket(ms)}`);
      noteFire(`opponent_hud_ready_${asked.event}_ms_${bucket(ms)}`);
      // the boot load is measured per family as well, so a family added to the boot shows up as its own line
      if (asked.event === 'boot')
        noteFire(`opponent_hud_ready_boot_${family}_ms_${bucket(ms)}_seen`);
      this.readyLatencies.push(ms);
      if (this.readyLatencies.length > 5000) this.readyLatencies.splice(0, 1000);
      this.asked.delete(k);
    }
    const maintainAt = this.maintainAsked.get(k);
    if (maintainAt !== undefined) {
      noteFire(`opponent_hud_maintain_ready_ms_${bucket(Math.max(0, now - maintainAt))}`);
      this.maintainAsked.delete(k);
    }
    this.evict(family);
    return entry;
  }

  /**
   * Per-family cache eviction (AUDIT-24H P1-2): each family enforces its own HUD_CACHE_MAX
   * ceiling so high-volume NLH traffic can never evict prewarmed PLO4 or PLO5 profiles.
   */
  private evict(targetFamily?: HudFamily): void {
    const families: readonly HudFamily[] = targetFamily ? [targetFamily] : HUD_STORE_FAMILIES;
    for (const fam of families) {
      const prefix = `${fam}|`;
      let count = 0;
      for (const k of this.cache.keys()) if (k.startsWith(prefix)) count += 1;
      if (count <= HUD_CACHE_MAX) continue;
      for (const [k, e] of this.cache) {
        if (count <= HUD_CACHE_MAX) break;
        if (!k.startsWith(prefix)) continue;
        if (e.state === 'ready' && e.dirty) continue; // persisted first, evicted on a later pass
        this.cache.delete(k);
        count -= 1;
        noteFire('opponent_hud_cache_evicted');
      }
    }
  }

  /** Is this player's profile warm (test and metric use). */
  ready(userId: string, family: HudFamily): boolean {
    return this.cache.get(key(family, userId))?.state === 'ready';
  }
  profile(userId: string, family: HudFamily): OpponentHudProfile | null {
    const e = this.cache.get(key(family, userId));
    return e?.state === 'ready' ? e.profile : null;
  }
  /** THE SMARTER HUD (2026-12-03, handlers/playerHud.ts): the family's population priors, read only (the family
   *  prior of every statistic, no stake band). Empty until the armed store has read them. */
  familyPriors(family: HudFamily): HudPriors {
    return priorsForStake(this.priors[family], null);
  }
  /** The priors a packet carries: the same for every decision of the family's stake band until the population row is
   *  read again (setPriors replaces it), so they are built once for it and kept immutable. */
  private readonly packetPriorCache = new WeakMap<HudPopulation, Map<string, HudPriors>>();
  private packetPriors(family: HudFamily, bb: number | null | undefined): HudPriors {
    const pop = this.priors[family];
    let bands = this.packetPriorCache.get(pop);
    if (!bands) this.packetPriorCache.set(pop, (bands = new Map()));
    const band = hudStakeBand(bb) ?? 'family';
    let priors = bands.get(band);
    if (!priors) {
      const packet = buildHudPacket(family, [], priorsForStake(pop, bb), 0, 'preflop');
      bands.set(band, (priors = keepImmutable(packet.pri)));
    }
    return priors;
  }
  /** The population of a family: a stored '*' row (current shape or a flat priors map). Malformed: unchanged. */
  setPriors(family: HudFamily, priors: unknown): void {
    const pop = parseHudPopulation(priors);
    if (pop) this.priors[family] = pop;
  }

  /**
   * The snapshot field for one decision: `{ opponentHud }` with every live opponent's warm profile, or `{}` when the
   * option is not armed or the game is not PLO4/PLO5 cash (then the snapshot and its key are exactly as before).
   * Counts, per opponent, whether his profile was ready and whether he has waited past the 15-second deadline.
   */
  /**
   * THE ONE OPPONENT RECORD's decision field: every opponent's read for THIS decision's context, built on the main
   * thread from what is warm (never a database call; decide() never waits). An opponent whose rows are not yet loaded
   * is listed as cold (counted: opponent_record_cold) and warmed; a player seated at least one deal is never cold
   * (loads at sit, registration, Lightning entry and boot).
   */
  recordPacketFor(input: {
    family: HudFamily;
    mode: RecordMode;
    size: ReturnType<typeof recordSizeOf>;
    speed: RecordSpeed;
    heroId: string;
    opponentIds: readonly string[];
    constants?: RecordReadConstants;
  }): { opponentRecord?: OpponentRecordPacket } {
    try {
      if (!this.recordOnFor(input.family, input.mode)) return {};
      const constants = input.constants ?? OPPONENT_RECORD_CONSTANTS;
      // SIX-CARD OMAHA (2026-12-27): a family the store keeps without a HUD packet is read from the record only
      // once people's rates were fitted for it; without them every statistic would start from 50%, so nothing is
      // attached (as before the family had a read).
      const families = this.recordFamiliesFor(input.family);
      if (!isHudFamily(input.family) && !recordConstantsCover(constants, input.family)) return {};
      const ctx = { family: input.family, mode: input.mode, size: input.size, speed: input.speed };
      const opponents: Record<string, OpponentRecordRead | null> = {};
      const bet: Record<string, RecordBetRows | null> = {};
      const sty: Record<string, RecordStyleRead> = {};
      const wag: NonNullable<OpponentRecordPacket['wag']> = {};
      const pf: NonNullable<OpponentRecordPacket['pf']> = {};
      const coldByFamily = new Map<HudFamily, string[]>();
      for (const u of [...new Set(input.opponentIds)].filter((x) => x !== input.heroId).sort()) {
        const from: RecordPacketPart['from'][number][] = [];
        let ready = false;
        for (const fam of families) {
          const e = this.cache.get(key(fam, u));
          if (e?.state !== 'ready') {
            from.push(null);
            let unready = coldByFamily.get(fam);
            if (!unready) {
              unready = [];
              coldByFamily.set(fam, unready);
            }
            unready.push(u);
            continue;
          }
          ready = true;
          from.push({ e, seq: e.seq, profile: e.profile });
        }
        if (!ready) {
          opponents[u] = null;
          noteFire('opponent_record_cold');
          continue;
        }
        const part = this.recordPartOf(u, families, from, ctx, constants);
        opponents[u] = part.read;
        bet[u] = part.bet;
        sty[u] = part.sty;
        wag[u] = part.wag;
        pf[u] = part.pf;
      }
      for (const [fam, users] of coldByFamily) if (users.length) this.warm(users, fam, 'decision');
      const popVersion = constants.popVersions?.[input.family];
      return {
        opponentRecord: {
          v: 1,
          ctx,
          constants: popVersion ? `${constants.version}+${popVersion}` : constants.version,
          opponents,
          bet,
          sty,
          wag,
          pf,
        },
      };
    } catch {
      noteFire('opponent_record_packet_error');
      return {};
    }
  }
  /**
   * ONE PLAYER'S PART OF THE PACKET, BUILT ONCE PER HAND HE PLAYS (2026-12-31). It is the same for every opponent who
   * decides against him in this context until one of his rows changes (a changed row has another `seq` or another
   * profile), and it was rebuilt, measured, keyed and copied for each of them. The parts are kept immutable
   * (lib/keptImmutable.ts), so every later decision reuses them whole.
   *
   * ONLY WHAT IS IN PLAY IS KEPT (2026-12-31, the same evening). A part is large, and its remembered text as large
   * again. The first version also kept up to 4,000 superseded reads and packet entries; with 1,100 players that was
   * 700 MB the engine could never free, and each full collection stopped every table for over a second.
   */
  private readonly recordPartCache = new RecentlyUsed<RecordPacketPart>();
  private recordPartOf(
    u: string,
    families: readonly HudFamily[],
    from: RecordPacketPart['from'],
    ctx: OpponentRecordPacket['ctx'],
    constants: RecordReadConstants
  ): RecordPacketPart {
    const partKey = `${u}|${ctx.family}|${ctx.mode}|${ctx.size}|${ctx.speed}`;
    const now = this.deps.now();
    const held = this.recordPartCache.get(partKey, now);
    if (
      held &&
      held.constants === constants &&
      held.from.length === from.length &&
      held.from.every((h, i) => {
        const f = from[i];
        return h === null || f === null
          ? h === f
          : h.e === f!.e && h.seq === f!.seq && h.profile === f!.profile;
      })
    )
      return held;
    const rows: Partial<Record<HudFamily, OpponentHudProfile['orec']>> = {};
    // AGGREAD v2: his wager cells in every loaded game (the same cached profile, nothing else read)
    const wag: RecordPacketPart['wag'] = {};
    families.forEach((fam, i) => {
      const profile = from[i]?.profile;
      if (!profile) return;
      rows[fam] = profile.orec;
      wag[fam] = wagerCellsOfProfile(profile);
    });
    const part: RecordPacketPart = {
      constants,
      from,
      read: keepImmutable(opponentRecordRead(rows, ctx, constants)),
      // his own rows are referenced by the bet read: copied, so freezing the packet never freezes the live profile
      bet: keepImmutable(detachPlain(recordBetRowsForRead(rows[ctx.family], ctx.family))),
      sty: keepImmutable(recordStyleForRead(rows, ctx, constants)),
      wag: keepImmutable(wag),
      // his preflop entry counts in this game (opens, limps, all-ins by size, answers): counts, read by a consumer
      pf: keepImmutable(detachPlain(recordPfForRead(rows[ctx.family], ctx))),
    };
    this.recordPartCache.set(partKey, part, now);
    return part;
  }
  /**
   * The families whose rows a decision of `family` reads the player from. A decision family (plo4, plo5, nlh) reads
   * the three decision families, exactly as before six-card Omaha had a read: its packet is byte-identical. A
   * six-card Omaha decision reads his six-card record and, as his other games, the three decision families.
   */
  private recordFamiliesFor(family: HudFamily): readonly HudFamily[] {
    return isHudFamily(family) ? HUD_FAMILIES : HUD_STORE_FAMILIES.filter((f) => this.keeps(f));
  }

  /**
   * RECORD ONLY (determ21, 2026-12-17): when this engine process last read or wrote each opponent's stored profile
   * (the entry's readAt, epoch ms; the in-process profile is updated by every hand in between). It is given BESIDE
   * the packet and never inside it: the packet is a decision input and part of the decision key, so a wall-clock
   * field in it would make the key and the packet depend on when the cache was filled
   * (OpponentHudBootFamilies.test.ts: the packets are identical for every arrival order). No decision reads this.
   */
  profileReadInstants(
    family: string | null | undefined,
    opponentIds: readonly string[]
  ): Record<string, number> {
    const readInstants: Record<string, number> = {};
    if (!isHudFamily(family)) return readInstants;
    for (const u of opponentIds) {
      const e = this.cache.get(key(family, u));
      if (e?.state === 'ready' && Number.isSafeInteger(e.readAt)) readInstants[u] = e.readAt;
    }
    return readInstants;
  }

  packetFor(input: {
    family: string | null | undefined;
    cash: boolean;
    heroId: string;
    opponentIds: readonly string[];
    street: HudStreet;
    atMs: number;
    /** the hand's big blind: the stake band of the population prior */
    bigBlind?: number | null;
  }): { opponentHud?: OpponentHudPacket } {
    try {
      if (!this.horseArmedState) return {};
      const family = isHudFamily(input.family) ? input.family : null;
      if (!family) return {};
      const ids = [...new Set(input.opponentIds)].filter((u) => u !== input.heroId).sort();
      const profiles: OpponentHudProfile[] = [];
      const now = this.deps.now();
      const missing: string[] = [];
      for (const u of ids) {
        const p = this.profile(u, family);
        if (p) {
          profiles.push(p);
          noteFire('opponent_hud_packet_opponent_ready');
        } else {
          missing.push(u);
          const asked = this.asked.get(key(family, u));
          noteFire(
            asked && now - asked.at > HUD_READY_DEADLINE_MS
              ? 'opponent_hud_packet_opponent_late'
              : 'opponent_hud_packet_opponent_missing'
          );
          if (asked && now - asked.at > HUD_READY_DEADLINE_MS) this.window.late += 1;
        }
      }
      if (missing.length) this.warm(missing, family, 'decision');
      noteFire('opponent_hud_packet_attached');
      const packet = buildHudPacket(
        family,
        profiles,
        {},
        input.atMs,
        input.street,
        (p, minute, street) => {
          const k = `${p.family}|${p.user}|${street}`;
          const held = this.packetCache.get(k, now);
          if (held && held.hands === p.hands && held.wm === p.wm && held.minute === minute)
            return held.entry;
          // every value in it is built for the packet: nothing of the live profile is frozen
          const entry = keepImmutable(buildHudPacketOpponent(p, minute, street));
          this.packetCache.set(k, { hands: p.hands, wm: p.wm, minute, entry }, now);
          return entry;
        }
      );
      // a tournament big blind is chips, not a stake: the family prior
      packet.pri = this.packetPriors(family, input.cash ? input.bigBlind : null);
      return { opponentHud: packet };
    } catch {
      noteFire('opponent_hud_packet_error');
      return {};
    }
  }

  /**
   * Apply an accepted hand (the hand_history row as written) to every warm profile of a player dealt in, and keep it
   * in the ring for profiles still loading. Never throws. Returns how many profiles it updated.
   */
  onAcceptedHand(row: unknown): number {
    if (!this.armedState) return 0;
    try {
      const rec = this.recordOfRow(row);
      if (typeof rec === 'string') return 0;
      // frozen before the ring keeps it or a second consumer can take it (deepFreezeParsed)
      deepFreezeParsed(rec);
      const cutoff = rec.at - HUD_RING_MS;
      this.pushRing(rec, cutoff);
      const deltas = deepFreezeParsed(extractHandDeltas(rec));
      // a store-only family (plo6) is never handed to a second consumer: the player HUD counts a six-card hand from
      // its own format-only record (PlayerHudGames.ts), exactly as before the store kept the family
      this.lastParsed = isHudFamily(rec.family) ? { id: rec.id, rec, deltas } : null;
      let updated = 0;
      let checkpointCandidates: string[] | null = null;
      for (const d of deltas) {
        const e = this.cache.get(key(rec.family, d.user));
        if (e?.state !== 'ready') continue;
        const why = applyHudHand(e.profile, rec, deltas);
        if (why === null) {
          markChanged(e, rec.at);
          updated += 1;
          if (e.dirtyDeals >= HUD_DIRTY_HANDS_CHECKPOINT) {
            if (!checkpointCandidates) checkpointCandidates = [];
            checkpointCandidates.push(d.user);
          }
          // was this hand filed into the record's sections? (OpponentRecordSectionsNotKept reads the window)
          const filed = e.profile.orec !== undefined ? 1 : 0;
          this.sectionsWindow.applied += 1;
          this.sectionsWindow.filed += filed;
          this.sectionsTotals.applied += 1;
          this.sectionsTotals.filed += filed;
          this.appliedByFamily.set(rec.family, (this.appliedByFamily.get(rec.family) ?? 0) + 1);
        } else if (why === 'stale') noteFire('opponent_hud_apply_stale');
      }
      noteFire('opponent_hud_hand_applied');
      // everyone dealt in is warmed for his next hand (a new player is loaded now, not at his first decision)
      this.warm(
        rec.seats.map((s) => s.userId),
        rec.family,
        'hand'
      );
      if (checkpointCandidates) {
        this.maybeCheckpointDirtyUsers(checkpointCandidates, rec.family);
      }
      return updated;
    } catch {
      noteFire('opponent_hud_apply_error');
      return 0;
    }
  }

  /**
   * The public record and the per-player deltas of the hand onAcceptedHand parsed last (review M8): the player HUD's
   * recorder runs straight after it on the same accepted hand and takes them by hand id instead of parsing the hand
   * a second time. One slot, taken once; a different id answers null and the caller parses for itself. Both are
   * deep-frozen (deepFreezeParsed): the ring replays the same record into later loads, so the taker may read them and
   * never write to them.
   */
  private lastParsed: {
    id: string;
    rec: HudHandRecord;
    deltas: ReturnType<typeof extractHandDeltas>;
  } | null = null;
  takeParsedHand(
    handId: string
  ): { rec: HudHandRecord; deltas: ReturnType<typeof extractHandDeltas> } | null {
    const p = this.lastParsed;
    this.lastParsed = null;
    return p && p.id === handId ? { rec: p.rec, deltas: p.deltas } : null;
  }

  /** single-flight promises of profiles being re-read from the stored row (concurrent callers coalesce) */
  private readonly inFlightRefreshes = new Map<string, Promise<void>>();
  /** per-key cooldown after a failed reloadMerge so warm() does not retry-storm on every dealt hand */
  private readonly refreshRetryAt = new Map<string, number>();

  /**
   * Re-read and merge the named profiles from storage with single-flight coalescing, bounded deterministic retry,
   * and stale-while-revalidate preservation. Never throws.
   */
  refresh(family: HudFamily, userIds: readonly string[]): Promise<void> {
    if (!this.armedState || !HUD_STORE_FAMILIES.includes(family) || !this.keeps(family))
      return Promise.resolve();
    const validIds = [...new Set(userIds)].filter((u) => typeof u === 'string' && UUIDISH.test(u));
    if (!validIds.length) return Promise.resolve();
    return this.reloadMerge(family, validIds);
  }

  /**
   * MERGE ONTO THE STORED ROW (more than one engine process; the backfill under a live engine). Re-read the named
   * warm profiles; where the stored row is not the revision this process built on, the stored profile replaces the
   * one in memory and every hand this process holds that the stored row does not (the ring; older unsaved hands are
   * read back from hand_history) is applied to it, each once: the stored profile's own hand id lists refuse a hand
   * it already counts.
   *
   * Resilience guarantees (W4A, 2026-12-30):
   *  1. Single-flight deduplication: concurrent callers asking for an already-refreshing key coalesce onto its
   *     in-flight promise instead of stampeding PostgREST or returning before settlement.
   *  2. Bounded deterministic retry: 1 fast retry with deterministic jitter on transient DB pooler/5xx/timeout errors.
   *  3. Stale-while-revalidate fallback: when every requested key already holds a valid cached 'ready' profile and a
   *     background refresh hits a transient failure after retry, the last-known-good cached profiles remain served and
   *     a soft counter (opponent_hud_refresh_stale_served_seen) is emitted; hard opponent_hud_refresh_failed fires only
   *     when no usable cached profile exists or the error is non-transient.
   * Never throws.
   */
  private async reloadMerge(family: HudFamily, users: readonly string[]): Promise<void> {
    const uniqueUsers = [...new Set(users)];
    const joined = new Set<Promise<void>>();
    const mine: string[] = [];
    for (const u of uniqueUsers) {
      const k = key(family, u);
      const existing = this.inFlightRefreshes.get(k);
      if (existing) {
        joined.add(existing);
        noteFire('opponent_hud_refresh_coalesced_seen');
      } else {
        mine.push(u);
      }
    }
    if (!mine.length) {
      if (joined.size > 0) await Promise.allSettled([...joined]);
      return;
    }
    const sleep = (ms: number): Promise<void> =>
      this.deps.sleep ? this.deps.sleep(ms) : Promise.resolve();
    let runPromise!: Promise<void>;
    runPromise = (async () => {
      let lastAborted = false;
      try {
        let rows: HudStoredRow[] = [];
        for (let attempt = 0; attempt <= HUD_REFRESH_MAX_RETRIES; attempt++) {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), HUD_REFRESH_TIMEOUT_MS);
          (t as { unref?: () => void }).unref?.();
          try {
            const res = await runInBackgroundDbLane('opponent_hud_store', () =>
              this.deps.read(mine, family, ac.signal)
            );
            rows = Array.isArray(res) ? res : [];
            lastAborted = false;
            break;
          } catch (err) {
            lastAborted = ac.signal.aborted;
            const transient = isTransientHudRefreshError(err, lastAborted);
            if (transient && attempt < HUD_REFRESH_MAX_RETRIES && this.armedState) {
              noteFire('opponent_hud_refresh_retry_seen');
              await sleep(hudRefreshRetryDelayMs(attempt + 1, mine.length));
              continue;
            }
            throw err;
          } finally {
            clearTimeout(t);
          }
        }
        const byUser = new Map<string, { profile: OpponentHudProfile; rev: number }>();
        for (const r of rows) {
          if (
            r &&
            r.family === family &&
            validHudProfile(r.profile) &&
            r.profile.user === r.user_id
          )
            byUser.set(r.user_id, { profile: r.profile, rev: storedRev(r) });
        }
        const now = this.deps.now();
        let gapFrom: number | null = null;
        let replaced = 0;
        for (const u of mine) {
          const k = key(family, u);
          this.refreshRetryAt.delete(k);
          const e = this.cache.get(k);
          if (e?.state !== 'ready') continue;
          const got = byUser.get(u);
          e.readAt = now;
          if (!got) {
            // no stored row (removed by a rollback, or never written): this profile is the record; the next save
            // inserts it
            e.rev = 0;
            continue;
          }
          if (got.rev === e.rev) continue; // nobody else wrote it
          let ringFrom: number | null = null;
          let ringCount = 0;
          for (const h of this.ringForPlayer(family, u))
            if (applyHudHand(got.profile, h) === null) {
              ringFrom = ringFrom === null ? h.at : Math.min(ringFrom, h.at);
              ringCount += 1;
            }
          if (e.dirtyFrom !== null && e.dirtyFrom <= this.ringDroppedAt)
            gapFrom = gapFrom === null ? e.dirtyFrom : Math.min(gapFrom, e.dirtyFrom);
          e.profile = got.profile;
          e.rev = got.rev;
          e.seq += 1;
          e.dirty = ringFrom !== null;
          e.dirtyFrom = ringFrom;
          e.dirtyDeals = ringCount;
          replaced += 1;
        }
        if (replaced) {
          this.packetCache.clear();
          noteFire('opponent_hud_merged');
        }
        if (gapFrom !== null) this.loadGapCatchUp(gapFrom);
      } catch (err) {
        const now = this.deps.now();
        if (err instanceof Error && err.message === HUD_SCHEMA_MISSING) {
          this.disabledUntil = now + 10 * 60_000;
          noteFire('opponent_hud_schema_missing');
          this.window.schemaMissing += 1;
        }
        const retryAt = now + HUD_REFRESH_RETRY_MS;
        for (const u of mine) this.refreshRetryAt.set(key(family, u), retryAt);
        while (this.refreshRetryAt.size > HUD_CACHE_MAX)
          this.refreshRetryAt.delete(this.refreshRetryAt.keys().next().value!);
        const transient = isTransientHudRefreshError(err, lastAborted);
        const allCachedReady = mine.every((u) => this.cache.get(key(family, u))?.state === 'ready');
        if (transient && allCachedReady) {
          noteFire('opponent_hud_refresh_stale_served_seen');
          this.deps.warn?.(
            `[OpponentHudStore] reloadMerge transient failure; serving cached profiles (family=${family}, count=${mine.length}): ${boundedErrorLine(err)}`
          );
        } else {
          noteFire('opponent_hud_refresh_failed');
          this.deps.warn?.(
            `[OpponentHudStore] reloadMerge failed (family=${family}, count=${mine.length}): ${boundedErrorLine(err)}`
          );
        }
      } finally {
        for (const u of mine) {
          const k = key(family, u);
          if (this.inFlightRefreshes.get(k) === runPromise) this.inFlightRefreshes.delete(k);
        }
      }
    })();
    for (const u of mine) this.inFlightRefreshes.set(key(family, u), runPromise);
    if (joined.size > 0) await Promise.allSettled([runPromise, ...joined]);
    else await runPromise;
  }

  /**
   * Persist every changed profile. Each row names the revision of the stored row it was built on
   * (opponent_hud_profiles.rev); the database writes it only when the stored row is still that revision, in one
   * statement under the row's lock, so two engine processes (a cutover overlap, a standby, the backfill) can never
   * write over each other's hands. A refused row is merged onto the stored row (reloadMerge) and saved again inside
   * this persistence. A hand that arrives while a save is in flight keeps its profile unsaved. The sync point moves
   * only when every changed profile is saved.
   */
  private activePersist: {
    kind: 'full' | 'targeted';
    force: boolean;
    promise: Promise<void>;
  } | null = null;
  private queuedPersist: {
    full: boolean;
    force: boolean;
    keys: Set<string>;
    promise: Promise<void>;
    resolve: () => void;
    microtaskScheduled: boolean;
  } | null = null;

  private ensureQueuedPersist(): NonNullable<OpponentHudStore['queuedPersist']> {
    if (!this.queuedPersist) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      this.queuedPersist = {
        full: false,
        force: false,
        keys: new Set(),
        promise,
        resolve,
        microtaskScheduled: false,
      };
    }
    return this.queuedPersist;
  }

  private drainQueuedPersist(): void {
    if (this.activePersist || !this.queuedPersist) return;
    const next = this.queuedPersist;
    this.queuedPersist = null;
    const nextKind: 'full' | 'targeted' = next.full ? 'full' : 'targeted';
    const nextKeys = next.full ? undefined : next.keys;
    void this.launchPersistPass(nextKind, next.force, nextKeys, next.resolve);
  }

  private launchPersistPass(
    kind: 'full' | 'targeted',
    force: boolean,
    onlyKeys: ReadonlySet<string> | undefined,
    onDone?: () => void
  ): Promise<void> {
    const run = this.persistOnce(force, onlyKeys)
      .catch(() => undefined)
      .finally(() => {
        if (this.activePersist?.promise === run) {
          this.activePersist = null;
          this.persistRun = null;
        }
        onDone?.();
        this.drainQueuedPersist();
      });
    this.activePersist = { kind, force, promise: run };
    this.persistRun = run;
    return run;
  }

  /** Save every changed profile (one run at a time: a call while an equivalent full save runs joins it). */
  persist(force = false): Promise<void> {
    if (!this.activePersist && !this.queuedPersist) {
      return this.launchPersistPass('full', force, undefined);
    }
    if (this.activePersist?.kind === 'full' && (!force || this.activePersist.force)) {
      return this.activePersist.promise;
    }
    const q = this.ensureQueuedPersist();
    q.full = true;
    if (force) q.force = true;
    if (!this.activePersist) {
      this.drainQueuedPersist();
    }
    return q.promise;
  }

  /**
   * Opportunistic non-blocking background persist checkpoint: when a dirty profile accumulates
   * at least HUD_DIRTY_HANDS_CHECKPOINT (25) unsaved deals and HUD_DIRTY_MIN_INTERVAL_MS (2 min)
   * since its last DB read/persist (and last checkpoint attempt), persists that player's dirty
   * rows in the background DB lane without blocking settlement or rewriting #sync.
   */
  private maybeCheckpointDirtyUsers(userIds: readonly string[], family: HudFamily): void {
    try {
      if (!this.armedState) return;
      const now = this.deps.now();
      if (now < this.disabledUntil) return;
      const due: string[] = [];
      for (const u of new Set(userIds)) {
        const e = this.cache.get(key(family, u));
        if (!e || e.state !== 'ready' || !e.dirty) continue;
        if (e.dirtyDeals < HUD_DIRTY_HANDS_CHECKPOINT) continue;
        if (now - e.readAt < HUD_DIRTY_MIN_INTERVAL_MS) continue;
        if (now - e.lastCheckpointAt < HUD_DIRTY_MIN_INTERVAL_MS) continue;
        e.lastCheckpointAt = now;
        due.push(u);
      }
      if (due.length === 0) return;
      noteFire('opponent_hud_dirty_checkpoint_seen');
      void runInBackgroundDbLane('opponent_hud_store', () =>
        this.persistPlayers(due, family)
      ).catch(() => undefined);
    } catch {
      /* never into hand settlement */
    }
  }

  /**
   * Persist any dirty in-memory profiles of `userIds` immediately (table departure, tournament bust, Lightning pool
   * exit) without waiting for the 30-minute timer (`HUD_PERSIST_MS`). Coalesces same-tick departures into one batch
   * and serializes safely with `persist()` so `persisting`, `rev`, `seq`, and `#sync` never race. Complete no-op when
   * unarmed or when none of the named players' cached profiles is dirty; never throws.
   */
  persistPlayers(userIds: readonly string[], family?: HudFamily): Promise<void> {
    try {
      if (!this.armedState) return Promise.resolve();
      if (this.deps.now() < this.disabledUntil) return Promise.resolve();
      if (!Array.isArray(userIds) || userIds.length === 0) return Promise.resolve();
      const families: HudFamily[] =
        family !== undefined
          ? [
              ...(HUD_STORE_FAMILIES.includes(family) && this.keeps(family) ? [family] : []),
              ...(this.recordOn() || this.sixCardRecordOn() || this.omahaTournamentRecordOn()
                ? HUD_FAMILIES.filter((f) => f !== family && this.keeps(f))
                : []),
            ]
          : HUD_STORE_FAMILIES.filter((f) => this.keeps(f));
      if (families.length === 0) return Promise.resolve();
      const dirtyKeys = new Set<string>();
      for (const u of userIds) {
        if (typeof u !== 'string' || !UUIDISH.test(u)) continue;
        for (const fam of families) {
          const k = key(fam, u);
          const e = this.cache.get(k);
          if (e?.state === 'ready' && e.dirty) dirtyKeys.add(k);
        }
      }
      if (dirtyKeys.size === 0) return Promise.resolve();
      const q = this.ensureQueuedPersist();
      for (const k of dirtyKeys) q.keys.add(k);
      if (!this.activePersist && !q.microtaskScheduled) {
        q.microtaskScheduled = true;
        this.persistRun ??= q.promise;
        void Promise.resolve()
          .then(() => this.drainQueuedPersist())
          .catch(() => undefined);
      }
      return q.promise;
    } catch {
      return Promise.resolve();
    }
  }
  /**
   * Bounded graceful-shutdown flush (2026-12-29): races `flushForExit()` against `timeoutMs` so dirty in-memory
   * profiles are persisted cleanly before SIGTERM exit without ever stalling shutdown past the deadline. Never throws.
   */
  async flushBeforeShutdown(timeoutMs = 2_000): Promise<{ flushed: boolean; timedOut: boolean }> {
    const capMs = Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 2_000);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const done = this.flushForExit().then(() => false);
      const expired = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          noteFire('opponent_hud_exit_save_deadline');
          resolve(true);
        }, capMs);
        (timer as { unref?: () => void }).unref?.();
      });
      const timedOut = await Promise.race([done, expired]);
      return { flushed: !timedOut, timedOut };
    } catch {
      return { flushed: false, timedOut: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * AUDIT-C item 3 (OPPONENT-HUD-FIX-1): the engine's graceful stop (index.ts performShutdown, after every dealer has
   * drained, so after the last hand this process settles) saves every changed profile: a save already running is
   * awaited first, then one more save covers the hands it did not carry. Bounded by the caller's deadline; never
   * throws. Off: nothing (no statement).
   */
  async flushForExit(): Promise<void> {
    this.stop();
    if (!this.armedState) return;
    try {
      if (this.activating) await this.activating;
      if (this.persistRun) await this.persistRun;
      await this.persist(true);
      noteFire('opponent_hud_exit_saved');
    } catch {
      noteFire('opponent_hud_exit_save_failed');
    }
  }
  private async persistOnce(force: boolean, onlyKeys?: ReadonlySet<string>): Promise<void> {
    if (!this.armedState && !force) return;
    if (this.persisting) return;
    this.persisting = true;
    try {
      const partial = onlyKeys !== undefined;
      const startedAt = this.deps.now();
      let unsaved = false;
      const sleep = (ms: number): Promise<void> =>
        this.deps.sleep
          ? this.deps.sleep(ms)
          : new Promise((r) => {
              const t = setTimeout(r, ms);
              (t as { unref?: () => void }).unref?.();
            });
      const upsertWithTimeout = async (rows: object[]): Promise<string[]> => {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS * 5);
        (t as { unref?: () => void }).unref?.();
        try {
          return await this.deps.upsert(rows, ac.signal);
        } finally {
          clearTimeout(t);
        }
      };
      type Item = { k: string; e: ReadyEntry };
      const write = async (items: Item[]): Promise<Item[]> => {
        const refusedItems: Item[] = [];
        for (let i = 0; i < items.length; ) {
          const batch: Item[] = [];
          for (let bytes = 0; i < items.length && batch.length < HUD_PERSIST_BATCH; i++) {
            bytes += hudProfileBytesBound(items[i].e.profile);
            if (batch.length && bytes > HUD_PERSIST_BATCH_BYTES) break;
            batch.push(items[i]);
          }
          let savedInBatch = 0;
          let leafFailures = 0;
          const writeBatch = async (chunk: Item[], allowRetry: boolean): Promise<void> => {
            // the row is copied now: what is sent is exactly the profile at this revision and this change count
            const sent = chunk.map(({ e }) => ({ seq: e.seq, rev: e.rev }));
            const body = chunk.map(({ e }) => ({
              user_id: e.profile.user,
              family: e.profile.family,
              version: e.profile.v,
              hands: e.profile.hands,
              wm_ms: Math.round(e.profile.wm),
              base_rev: e.rev,
              profile: structuredClone(e.profile),
            }));
            const maxAttempts = allowRetry ? 1 + HUD_PERSIST_RETRY_MS.length : 1;
            let lastErr: unknown;
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
              if (attempt > 0) await sleep(HUD_PERSIST_RETRY_MS[attempt - 1]);
              try {
                const refused = await upsertWithTimeout(body);
                const refusedSet = new Set(Array.isArray(refused) ? refused : []);
                const now = this.deps.now();
                chunk.forEach((item, j) => {
                  if (refusedSet.has(item.k)) {
                    refusedItems.push(item);
                    return;
                  }
                  // the entry may have been dropped (switch off, eviction) or merged meanwhile: only the one sent
                  if (this.cache.get(item.k) !== item.e || item.e.rev !== sent[j].rev) return;
                  item.e.rev = sent[j].rev + 1;
                  item.e.readAt = now;
                  if (item.e.seq === sent[j].seq) {
                    item.e.dirty = false;
                    item.e.dirtyFrom = null;
                    item.e.dirtyDeals = 0;
                  } else {
                    item.e.dirtyDeals = Math.max(1, item.e.seq - sent[j].seq);
                  }
                });
                savedInBatch += chunk.length - refusedSet.size;
                noteFire('opponent_hud_persist_ok');
                return;
              } catch (err) {
                lastErr = err;
              }
            }
            if (chunk.length > 1) {
              // If the database appears completely unavailable (no rows saved and 3 isolated leaves already failed),
              // avoid amplifying calls across the rest of this batch.
              if (leafFailures >= 3 && savedInBatch === 0) {
                unsaved = true;
                return;
              }
              const mid = Math.floor(chunk.length / 2);
              await writeBatch(chunk.slice(0, mid), false);
              await writeBatch(chunk.slice(mid), false);
              return;
            }
            // not known to be written: the profile stays unsaved; if the row was written after all, the next save
            // is refused by its revision and merged (the stored row then already holds these hands)
            leafFailures += 1;
            noteFire('opponent_hud_persist_failed');
            this.window.persistFailed += 1;
            this.deps.warn?.(
              `[OpponentHudStore] persist failed (user=${chunk[0].e.profile.user}, family=${chunk[0].e.profile.family}): ${boundedErrorLine(lastErr)}`
            );
            unsaved = true;
          };
          await writeBatch(batch, true);
        }
        return refusedItems;
      };
      const collect = (keys?: Iterable<string>): Item[] => {
        const out: Item[] = [];
        const visit = (k: string, e: Entry | undefined) => {
          if (e?.state !== 'ready' || !e.dirty) return;
          if (this.inFlightRefreshes.has(k)) unsaved = true;
          else out.push({ k, e });
        };
        if (keys) for (const k of keys) visit(k, this.cache.get(k));
        else for (const [k, e] of this.cache) visit(k, e);
        return out;
      };
      const dirty = collect(onlyKeys);
      if (partial && dirty.length === 0) return;
      let refused = await write(dirty);
      for (let round = 0; refused.length && round < HUD_PERSIST_MERGE_ROUNDS; round++) {
        noteFire('opponent_hud_persist_refused');
        const byFamily = new Map<HudFamily, string[]>();
        for (const { e } of refused) {
          const list = byFamily.get(e.profile.family) ?? [];
          list.push(e.profile.user);
          byFamily.set(e.profile.family, list);
        }
        for (const [family, users] of byFamily)
          for (let i = 0; i < users.length; i += HUD_REFRESH_BATCH)
            await this.reloadMerge(family, users.slice(i, i + HUD_REFRESH_BATCH));
        // a merged profile with nothing of its own left is already whole in the stored row
        refused = await write(collect(refused.map((x) => x.k)));
      }
      if (refused.length) {
        unsaved = true;
        noteFire('opponent_hud_persist_unmerged');
      }
      if (!partial) {
        // hands older than the ring are still being read back for a merged profile
        if (this.gapCatchUp !== null || this.gapFrom !== null) unsaved = true;
        // the sync point: every hand accepted before this persistence began is in a saved profile or in the ring
        if (this.syncHold !== null) noteFire('opponent_hud_sync_held_persist');
        if (dirty.length && !unsaved && this.syncHold === null) {
          const syncRow = [
            {
              user_id: HUD_SYNC_ROW,
              family: 'plo5',
              version: 1,
              hands: 0,
              wm_ms: startedAt,
              profile: {},
            },
          ];
          let lastErr: unknown;
          let syncOk = false;
          for (let attempt = 0; attempt < 1 + HUD_PERSIST_RETRY_MS.length; attempt++) {
            if (attempt > 0) await sleep(HUD_PERSIST_RETRY_MS[attempt - 1]);
            try {
              await upsertWithTimeout(syncRow);
              syncOk = true;
              break;
            } catch (err) {
              lastErr = err;
            }
          }
          if (!syncOk) {
            noteFire('opponent_hud_persist_failed');
            this.window.persistFailed += 1;
            this.deps.warn?.(
              `[OpponentHudStore] persist #sync failed: ${boundedErrorLine(lastErr)}`
            );
          }
        }
      }
      this.evict();
    } finally {
      this.persisting = false;
    }
  }

  /** Engine boot: warm every profile updated in the last HUD_BOOT_WINDOW_MS, both families, in pages. */
  async prewarm(): Promise<number> {
    if (!this.armedState) return 0;
    const n = await this.prewarmProfiles(this.deps.now());
    // catch up the hands accepted since the last persistence (a restart loses no hand: applyHudHand counts each once)
    await this.catchUp(new Date(this.deps.now() - HUD_BOOT_CATCHUP_MS).toISOString());
    return n;
  }
  /** The 'boot' trigger (activation at engine boot or cutover): every stored profile of a boot family updated in the
   *  last HUD_BOOT_WINDOW_MS is made ready; each one's readiness from `startedAt` is counted as
   *  opponent_hud_ready_boot_* and, per family, opponent_hud_ready_boot_<family>_ms_*_seen (the per-boot counters
   *  end in _seen: a bucket or a family that is quiet on a day is normal, BrainTelemetry noteFire rule 2).
   *
   *  EVERY FAMILY LOADS ON ITS OWN CHAIN (2026-12-08, docs/horse-root-causes.d/hud-boot-families-load-independently.md):
   *  the families are read at the same time, each one page at a time (HUD_BOOT_PAGE_ROWS rows, HUD_BOOT_MAX_PAGES
   *  pages), so a family added to the boot can never stand between another family and its tables: a slow, failed or
   *  hung read of one family delays that family only. The seats of a table never wait for any of this: they are
   *  loaded by their own seat and hand events (warm), ahead of and independent of the boot pages. */
  private async prewarmProfiles(startedAt: number): Promise<number> {
    if (!this.armedState) return 0;
    const since = new Date(this.deps.now() - HUD_BOOT_WINDOW_MS).toISOString();
    const families = this.bootFamilies();
    const boot: HudBootStats = { startedAt, firstReadyMs: null, families: {} };
    const loaded = await Promise.all(
      families.map((family) => this.prewarmFamily(family, since, startedAt, boot))
    );
    this.lastBoot = boot;
    noteFire(this.horseArmedState ? 'opponent_hud_event_boot' : 'opponent_hud_maintain_event_boot');
    return loaded.reduce((a, b) => a + b, 0);
  }
  /** The families the boot loads: PLO4/PLO5 always, NLH while the one record, an NLH consumer or the shown-jam reader
   *  needs it, and PLO6 while a six-card record consumer is active and the database keeps the family. */
  bootFamilies(): readonly HudFamily[] {
    const out: HudFamily[] = [...HUD_LIVE_SNAPSHOT_FAMILIES];
    if (this.recordOn() || this.anyNlhConsumer() || this.shownJamConsumer()) out.push('nlh');
    if (this.sixCardRecordOn() && this.keeps('plo6')) out.push('plo6');
    return out;
  }
  /** the last boot load, per family: profiles loaded, pages read, milliseconds to its first and last ready profile */
  lastBoot: HudBootStats | null = null;
  /** One family's boot pages, in user order, one request in flight at a time. Never throws. */
  private async prewarmFamily(
    family: HudFamily,
    since: string,
    startedAt: number,
    boot: HudBootStats
  ): Promise<number> {
    const stats: HudBootFamilyStats = {
      loaded: 0,
      pages: 0,
      firstReadyMs: null,
      doneMs: null,
      failed: false,
    };
    boot.families[family] = stats;
    let after: string | null = null;
    for (let page = 0; page < HUD_BOOT_MAX_PAGES; page++) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS * 5);
      (t as { unref?: () => void }).unref?.();
      try {
        const rows = await this.deps.recent(family, since, after, HUD_BOOT_PAGE_ROWS, ac.signal);
        if (!Array.isArray(rows) || !rows.length) break;
        stats.pages += 1;
        const now = this.deps.now();
        const before: string | null = after;
        for (const r of rows) {
          after = r.user_id;
          if (r.user_id === '*') {
            if (r.profile && typeof r.profile === 'object') this.setPriors(family, r.profile);
            continue;
          }
          if (r.family !== family || !validHudProfile(r.profile) || r.profile.user !== r.user_id)
            continue;
          if (this.cache.get(key(family, r.user_id))?.state === 'ready') continue;
          const k = key(family, r.user_id);
          if (this.horseArmedState) {
            if (!this.asked.has(k)) this.asked.set(k, { at: startedAt, event: 'boot' });
          } else if (!this.maintainAsked.has(k)) this.maintainAsked.set(k, startedAt);
          this.setReady(family, r.user_id, r.profile, now, storedRev(r));
          stats.loaded += 1;
          noteFire(`opponent_hud_boot_loaded_${family}_seen`);
          if (stats.firstReadyMs === null) {
            stats.firstReadyMs = Math.max(0, now - startedAt);
            noteFire(
              `opponent_hud_boot_first_ready_${family}_ms_${bucket(stats.firstReadyMs)}_seen`
            );
            if (boot.firstReadyMs === null) {
              boot.firstReadyMs = stats.firstReadyMs;
              noteFire(`opponent_hud_boot_first_ready_ms_${bucket(boot.firstReadyMs)}_seen`);
            }
          }
        }
        if (rows.length < HUD_BOOT_PAGE_ROWS) break;
        // a page that did not move the cursor would be read again for ever: stop (bounded, counted)
        if (after === before) {
          noteFire('opponent_hud_prewarm_cursor_stalled_seen');
          break;
        }
      } catch {
        stats.failed = true;
        noteFire('opponent_hud_prewarm_failed');
        noteFire(`opponent_hud_prewarm_failed_${family}_seen`);
        break;
      } finally {
        clearTimeout(t);
      }
    }
    stats.doneMs = Math.max(0, this.deps.now() - startedAt);
    noteFire(`opponent_hud_boot_done_${family}_ms_${bucket(stats.doneMs)}_seen`);
    return stats.loaded;
  }

  /**
   * Bounded transient-retry + adaptive page-halving wrapper for handsPage reads
   * (AUDIT-24H P1-2: protects catchUp, the nightly reconcileDay and the switch-on / gap catch-up catchUpInto from
   * PostgREST 8s timeouts). `keepGoing` false stops before the next attempt (the option was switched off): the
   * error it throws is not transient, so nothing is retried and the caller's own failure path runs.
   */
  private async fetchHandsPageWithRetry(
    afterAt: string,
    afterId: string,
    baseLimit: number,
    untilIso?: string,
    keepGoing?: () => boolean,
    onRetried?: () => void
  ): Promise<{ rows: { id: string; created_at: string }[]; usedLimit: number }> {
    let pageLimit = Math.min(HUD_BACKFILL_PAGE_LIMIT, Math.max(1, baseLimit));
    const sleep = (ms: number): Promise<void> =>
      this.deps.sleep
        ? this.deps.sleep(ms)
        : new Promise((r) => {
            const t = setTimeout(r, ms);
            (t as { unref?: () => void }).unref?.();
          });
    const rows = await withTransientBackfillRetry(
      async () => {
        if (keepGoing && !keepGoing()) throw new Error(HUD_SWITCHED_OFF);
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS * 10);
        (t as { unref?: () => void }).unref?.();
        try {
          // the page with the store-only families' hands only while this process keeps one of them
          const page =
            this.storeOnlyKept.size > 0 && this.deps.storeHandsPage
              ? this.deps.storeHandsPage
              : this.deps.handsPage!;
          const out = await page(afterAt, afterId, pageLimit, ac.signal, untilIso);
          return Array.isArray(out) ? out : [];
        } finally {
          clearTimeout(t);
        }
      },
      {
        maxRetries: 4,
        retryBaseMs: 250,
        sleep,
        onRetry: () => {
          noteFire('opponent_hud_hands_page_retry');
          onRetried?.();
          pageLimit = Math.max(
            Math.min(HUD_BACKFILL_MIN_PAGE_LIMIT, baseLimit),
            Math.floor(pageLimit / 2)
          );
        },
      }
    );
    return { rows, usedLimit: pageLimit };
  }

  /** Apply every retained hand since `sinceIso` to the warm profiles (bounded adaptive pages; never throws). */
  async catchUp(sinceIso: string): Promise<number> {
    if (!this.deps.handsPage) return 0;
    let afterAt = sinceIso;
    let afterId = '00000000-0000-0000-0000-000000000000';
    let applied = 0;
    for (let page = 0; page < HUD_CATCHUP_MAX_PAGES; page++) {
      try {
        const { rows, usedLimit } = await this.fetchHandsPageWithRetry(
          afterAt,
          afterId,
          HUD_CATCHUP_PAGE_ROWS
        );
        if (!rows.length) break;
        for (const r of rows) {
          const rec = this.recordOfRow(r);
          if (typeof rec === 'string') continue;
          // kept for the profiles loaded later (a player not prewarmed is caught up when he is warmed)
          this.pushRing(rec);
          const deltas = extractHandDeltas(rec);
          for (const d of deltas) {
            const e = this.cache.get(key(rec.family, d.user));
            if (e?.state === 'ready' && applyHudHand(e.profile, rec, deltas) === null) {
              markChanged(e, rec.at);
              applied += 1;
            }
          }
        }
        afterAt = rows[rows.length - 1].created_at;
        afterId = rows[rows.length - 1].id;
        if (rows.length < usedLimit) break;
      } catch {
        noteFire('opponent_hud_catchup_failed');
        break;
      }
    }
    return applied;
  }

  /** Population priors of both families (the '*' rows); returns the newest sync point (the backfill's last hand, or
   *  the last complete persistence), or null when none is stored. */
  async loadPriors(): Promise<number | null> {
    let sync: number | null = null;
    this.priorsReadFailed = false;
    await this.refreshStoreFamilies();
    for (const family of HUD_STORE_FAMILIES) {
      if (!this.keeps(family)) continue;
      // a store-only family (plo6) has its own population row and NO part in the sync point or in whether the
      // activation may run: the three decision families are caught up from the same point as before it existed
      const decisionFamily = isHudFamily(family);
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS);
      (t as { unref?: () => void }).unref?.();
      try {
        const rows = await this.deps.read(['*', HUD_SYNC_ROW], family, ac.signal);
        for (const x of rows)
          if (
            decisionFamily &&
            (x.user_id === '*' || x.user_id === HUD_SYNC_ROW) &&
            Number(x.wm_ms) > (sync ?? -1)
          )
            sync = Number(x.wm_ms);
        const r = rows.find((x) => x.user_id === '*');
        if (r && r.profile && typeof r.profile === 'object') this.setPriors(family, r.profile);
      } catch {
        noteFire('opponent_hud_priors_failed');
        if (decisionFamily) this.priorsReadFailed = true;
      } finally {
        clearTimeout(t);
      }
    }
    return sync;
  }

  /** Timers only: every one of them does nothing while the option is off (the switch arms the store). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(
      bindToProcessRoot(() => {
        void runInBackgroundDbLane('opponent_hud_store', () => this.persist());
      }),
      HUD_PERSIST_MS
    );
    (this.timer as { unref?: () => void }).unref?.();
    this.alertTimer = setInterval(
      bindToProcessRoot(() => {
        this.tickAlerts();
        void runInBackgroundDbLane('opponent_hud_store', () => this.maybeReconcile());
        void runInBackgroundDbLane('opponent_hud_store', () => this.readBackStoredRecords());
      }),
      HUD_ALERT_WINDOW_MS
    );
    (this.alertTimer as { unref?: () => void }).unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.alertTimer) clearInterval(this.alertTimer);
    this.timer = null;
    this.alertTimer = null;
  }

  /** An earlier process raised it and stopped before its condition cleared: this one must still resolve it. */
  private leftOpen(name: HudAlertName): boolean {
    try {
      return this.deps.alertIsOpen?.(name) === true;
    } catch {
      return false;
    }
  }

  private setAlert(name: HudAlertName, firing: boolean, summary: string): void {
    if (firing === this.alerting.has(name) && (firing || !this.leftOpen(name))) return;
    if (firing) this.alerting.add(name);
    else this.alerting.delete(name);
    noteFire(firing ? 'opponent_hud_alert_raised' : 'opponent_hud_alert_resolved');
    try {
      this.deps.alert?.(name, firing, summary);
    } catch {
      /* an alarm never breaks the thing it watches */
    }
  }

  /** Close the alert window: raise each condition seen in it, resolve each that stayed clean (never throws). */
  tickAlerts(): void {
    if (!this.armedState) return;
    // a store-only family the database had not accepted yet (its migration installs after this process booted) is
    // asked for again, at most once every HUD_STORE_FAMILIES_RETRY_MS
    if (
      this.deps.storeFamilies &&
      this.storeOnlyKept.size < HUD_STORE_ONLY_FAMILIES.length &&
      this.deps.now() - this.storeFamiliesAskedAt >= HUD_STORE_FAMILIES_RETRY_MS
    )
      void runInBackgroundDbLane('opponent_hud_store', () => this.refreshStoreFamilies());
    if (this.activationPending && !this.activating) void this.activate();
    else if (this.syncHold === 'capped' && !this.activating) void this.releaseHoldIfBackfilled();
    try {
      const w = this.window;
      this.window = { loadFailed: 0, late: 0, persistFailed: 0, schemaMissing: 0 };
      this.setAlert(
        'OpponentHudLoadFailing',
        w.loadFailed >= HUD_ALERT_LOAD_FAILURES || w.schemaMissing > 0,
        `opponent profiles failed to load ${w.loadFailed} times in 5 minutes` +
          (w.schemaMissing ? ' (the opponent_hud_profiles migration is not installed)' : '')
      );
      this.setAlert(
        'OpponentHudProfileLate',
        w.late > 0,
        `${w.late} decisions faced an opponent whose profile was not ready 15 seconds after he joined`
      );
      this.setAlert(
        'OpponentHudPersistFailing',
        w.persistFailed > 0,
        `opponent profiles could not be saved ${w.persistFailed} times in 5 minutes`
      );
      // THE RECORD IS KEPT: hands were applied to warm profiles and not one left a profile with its sections
      const sw = this.sectionsWindow;
      this.sectionsWindow = { applied: 0, filed: 0 };
      this.setAlert(
        'OpponentRecordSectionsNotKept',
        sw.applied >= RECORD_SECTIONS_ALERT_MIN_HANDS && sw.filed === 0,
        `${sw.applied} player-hands were applied to the shared record in 5 minutes and none was filed by situation`
      );
      // THE RECORD IS DELIVERED: a game and format whose packet a consumer makes due on every decision got none
      const mw = this.memoryWindow;
      this.memoryWindow = new Map();
      const starved: string[] = [];
      for (const [k, c] of [...mw].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        if (c.recordDue >= MEMORY_DELIVERY_ALERT_MIN_DECISIONS && c.record === 0)
          starved.push(`${k} record 0 of ${c.recordDue}`);
        if (c.hudDue >= MEMORY_DELIVERY_ALERT_MIN_DECISIONS && c.hud === 0)
          starved.push(`${k} HUD 0 of ${c.hudDue}`);
      }
      this.setAlert(
        'OpponentRecordNotDelivered',
        starved.length > 0,
        `decisions with a reader switched on were handed no opponent record in 5 minutes: ${starved.join('; ')}`
      );
    } catch {
      noteFire('opponent_hud_alert_error');
    }
  }

  /** While the sync point is held for an uncounted gap: two small reads; once the backfill has written a sync point
   *  newer than the held floor, the activation runs again from it (and releases the hold when it completes). */
  private async releaseHoldIfBackfilled(): Promise<void> {
    try {
      const sync = await this.loadPriors();
      if (!this.priorsReadFailed && sync !== null && sync > this.syncHeldFloor && this.armedState)
        await this.activate();
    } catch {
      noteFire('opponent_hud_sync_hold_check_failed');
    }
  }

  /**
   * True while a catch-up that will still count hands hand_history already holds has not finished: the switch-on /
   * boot catch-up is running, or it failed or finished incomplete and is re-run on the next alert tick, or a load-gap
   * catch-up is reading. A verification run now compares profiles that have not yet absorbed those hands and reports
   * them as drift (2026-11-24, alert 448614: 620,057 hands "not counted" that the catch-up counted 8 minutes later),
   * so the nightly verification waits for it. A 'capped' hold whose catch-up has completed is NOT in progress: its
   * uncounted gap is real (OpponentHudSyncHeld is raised for it) and a verification of a day inside it is real drift.
   */
  private catchUpInProgress(): boolean {
    return (
      this.activating !== null ||
      this.activationPending ||
      this.syncHold === 'activating' ||
      this.syncHold === 'catchup' ||
      this.gapCatchUp !== null
    );
  }

  private readonly readBacks = new Map<HudFamily, RecordReadBack>();
  private readBackNextAt = Number.NEGATIVE_INFINITY;
  private readBackFailures = 0;
  private readingBack = false;
  /** Operator / law snapshot: the last read-back of each game. */
  recordReadBacks(): Record<string, RecordReadBack> {
    return Object.fromEntries([...this.readBacks].map(([f, b]) => [f, { ...b }]));
  }
  /**
   * THE DAILY READ-BACK (2026-12-28). On Dec 27 2026 the by-situation part was empty in all 3,957 stored rows, for
   * three weeks, and nothing had ever read a stored row back: the nightly verification compares lifetime totals, which
   * were right. Once a Chicago day, for every game the store keeps, a few rows this running store has saved are read
   * from the DATABASE (never from memory) and must hold hands filed by situation. A row is saved only after a hand was
   * applied to it, so every one of them should: OpponentRecordStoredEmpty is raised when fewer than half do, when a
   * game whose hands are being applied has no saved row at all, or when the read itself keeps failing. A game with too
   * few saved rows is not judged and is asked again an hour later: never reported as kept. Bounded (RECORD_READBACK_ROWS
   * a game), writes nothing, never throws.
   */
  async readBackStoredRecords(): Promise<void> {
    const now = this.deps.now();
    if (!this.armedState || this.runningSince === null || this.readingBack) return;
    if (now - this.runningSince < RECORD_READBACK_WARMUP_MS || now < this.readBackNextAt) return;
    const day = hudDayOf(now);
    const judged = (f: HudFamily): boolean => {
      const b = this.readBacks.get(f);
      return b?.day === day && b.verdict !== 'too_few_rows';
    };
    const due = HUD_STORE_FAMILIES.filter((f) => this.keeps(f) && !judged(f));
    if (!due.length) return;
    this.readingBack = true;
    this.readBackNextAt = now + RECORD_READBACK_RETRY_MS;
    // rows saved since this store started running, and at most a day old: an older row may predate the record
    const since = new Date(Math.max(this.runningSince, now - 24 * 3600_000)).toISOString();
    let failed = 0;
    try {
      for (const family of due) {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), HUD_DB_TIMEOUT_MS * 5);
        (t as { unref?: () => void }).unref?.();
        try {
          // the population row ('*') and the sync point ('#sync') sort before every player
          const got = await this.deps.recent(
            family,
            since,
            null,
            RECORD_READBACK_ROWS + 2,
            ac.signal
          );
          const rows = got.filter((x) => x.family === family && UUIDISH.test(x.user_id));
          const filed = rows.filter((x) => storedRecordHandsFiled(x.profile) > 0).length;
          const applied = this.appliedByFamily.get(family) ?? 0;
          const empty =
            rows.length >= RECORD_READBACK_MIN_ROWS
              ? filed * 2 < rows.length
              : rows.length === 0 && applied >= RECORD_SECTIONS_ALERT_MIN_HANDS;
          const verdict = empty
            ? 'empty'
            : rows.length >= RECORD_READBACK_MIN_ROWS
              ? 'kept'
              : 'too_few_rows';
          // too few rows today says nothing about a game found empty before: that finding stands until it is judged
          if (verdict !== 'too_few_rows' || this.readBacks.get(family)?.verdict !== 'empty')
            this.readBacks.set(family, { day, rows: rows.length, filed, verdict });
          noteFire(`opponent_hud_record_read_back_${verdict}`);
        } catch {
          failed += 1;
          noteFire('opponent_hud_record_read_back_failed');
        } finally {
          clearTimeout(t);
        }
      }
      this.readBackFailures = failed ? this.readBackFailures + 1 : 0;
      const unread = this.readBackFailures >= RECORD_READBACK_MAX_FAILURES;
      const bad = [...this.readBacks].filter(([, b]) => b.verdict === 'empty');
      // a failed read alone neither raises nor resolves before the limit: the finding that stands is kept
      if (failed && !unread && !bad.length) return;
      this.setAlert(
        'OpponentRecordStoredEmpty',
        bad.length > 0 || unread,
        [
          ...bad.map(
            ([f, b]) => `${f}: ${b.filed} of ${b.rows} stored rows hold hands by situation`
          ),
          ...(unread
            ? [`stored rows could not be read back ${this.readBackFailures} times in a row`]
            : []),
        ].join('; ') || 'stored rows hold their hands by situation in every game judged'
      );
    } finally {
      this.readingBack = false;
    }
  }

  /** Once a day, from HUD_RECONCILE_HOUR:HUD_RECONCILE_MINUTE Chicago, reconcile the previous Chicago day. A day that
   *  falls due while a catch-up is in progress is not consumed: the next alert tick after the catch-up verifies it. */
  async maybeReconcile(): Promise<void> {
    if (!this.armedState) return;
    const now = this.deps.now();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(new Date(now));
    const hour = Number(parts.find((x) => x.type === 'hour')?.value);
    const minute = Number(parts.find((x) => x.type === 'minute')?.value);
    if (hour * 60 + minute < HUD_RECONCILE_HOUR * 60 + HUD_RECONCILE_MINUTE) return;
    const yesterday = hudDayOf(now - 24 * 3600_000);
    if (this.reconciledDay === yesterday || this.reconciling) return;
    if (this.catchUpInProgress()) {
      noteFire('opponent_hud_reconcile_deferred');
      return;
    }
    this.reconciledDay = yesterday;
    const r = await this.reconcileDay(yesterday);
    // a catch-up began during the verification: not verified, so the day stays due
    if (r.deferred && this.reconciledDay === yesterday) this.reconciledDay = null;
  }

  /**
   * NIGHTLY VERIFICATION (rebuild and compare; it never writes a count). For every player dealt into a PLO4/PLO5 cash
   * hand on that Chicago day, the day is rebuilt from the raw hand_history rows (which hands he was dealt, and the
   * sum of what each adds to a profile, hudHandDigest) and compared with what his profile recorded when it counted
   * them (its day list and day sum): a hand hand_history holds that the profile did not count (missed), a hand the
   * profile counted that hand_history does not hold (extra), or the same hands with a different sum (miscounted)
   * raises OpponentHudDrift, resolved by the next clean night. NOTHING IS REPAIRED HERE (owner's standard: no job
   * stands in place of a fix): the counter is exactly-once at its root (applyHudHand, loadGapCatchUp); a difference is
   * a defect to be found, and the profiles are rebuilt by the operator backfill once it is. Hands with no person are
   * purged after 7 days, so the day is verified while all of its hands still exist. A profile whose day lists started
   * after that day began is skipped (it cannot prove what it counted). Never throws.
   */
  async reconcileDay(day: string): Promise<{
    compared: number;
    drifted: number;
    missed: number;
    extra: number;
    miscounted: number;
    /** present only when the verification could not complete: the counts are then "not verified", never "clean" */
    failed?: HudReconcileFailureStage;
    /** present only when a catch-up was in progress (before the start or before the compare): nothing was compared,
     *  the alert is left as it was, and the day is "not verified" (the scheduler verifies it after the catch-up) */
    deferred?: 'catchup_in_progress';
  }> {
    const out: {
      compared: number;
      drifted: number;
      missed: number;
      extra: number;
      miscounted: number;
      failed?: HudReconcileFailureStage;
      deferred?: 'catchup_in_progress';
    } = { compared: 0, drifted: 0, missed: 0, extra: 0, miscounted: 0 };
    if (!this.deps.handsPage || this.reconciling) return out;
    if (this.catchUpInProgress()) {
      noteFire('opponent_hud_reconcile_deferred');
      return { ...out, deferred: 'catchup_in_progress' };
    }
    this.reconciling = true;
    let stage: HudReconcileFailureStage = 'hands_page';
    try {
      // the day's UTC bounds (a Chicago day starts at 05:00Z or 06:00Z)
      const guess = Date.parse(`${day}T12:00:00Z`);
      let start = guess - 24 * 3600_000;
      while (hudDayOf(start) !== day) start += 15 * 60_000;
      while (hudDayOf(start - 60_000) === day) start -= 60_000;
      let end = start + 22 * 3600_000;
      while (hudDayOf(end) === day) end += 60_000;
      // the rebuild: per player, the hands he was dealt and the sum of their digests, from the raw rows
      const expected = new Map<string, { ids: Set<string>; sum: number }>();
      let afterAt = new Date(start - 1).toISOString();
      let afterId = '00000000-0000-0000-0000-000000000000';
      let complete = false;
      for (let page = 0; page < HUD_RECONCILE_MAX_PAGES && !complete; page++) {
        const { rows, usedLimit } = await this.fetchHandsPageWithRetry(
          afterAt,
          afterId,
          HUD_RECONCILE_PAGE_ROWS,
          new Date(end - 1).toISOString()
        );
        if (!rows.length) {
          complete = true;
          break;
        }
        for (const r of rows) {
          const rec = this.recordOfRow(r);
          if (typeof rec === 'string' || hudDayOf(rec.at) !== day) continue;
          const deltas = extractHandDeltas(rec);
          for (const d of deltas) {
            const k = key(rec.family, d.user);
            let e = expected.get(k);
            if (!e) expected.set(k, (e = { ids: new Set(), sum: 0 }));
            const prefix = hudIdPrefix(rec.id);
            if (e.ids.has(prefix)) continue;
            e.ids.add(prefix);
            e.sum = (e.sum + (hudHandDigest(d.user, rec, deltas) ?? 0)) >>> 0;
          }
        }
        afterAt = rows[rows.length - 1].created_at;
        afterId = rows[rows.length - 1].id;
        if (rows.length < usedLimit) complete = true;
        await new Promise<void>((r) => setImmediate(r));
      }
      if (!complete) {
        stage = 'page_limit';
        throw new Error('verification page limit');
      }
      stage = 'compare';
      // a catch-up that began while the day was read (a re-run activation, a load gap) makes the comparison unfair
      if (this.catchUpInProgress()) {
        noteFire('opponent_hud_reconcile_deferred');
        return { ...out, deferred: 'catchup_in_progress' };
      }
      // every player of the day warm (bounded loads), then compare
      for (const family of HUD_STORE_FAMILIES) {
        // only players not already warm: a warm profile holds hands not yet saved and is never replaced
        const users = [...expected.keys()]
          .filter((k) => k.startsWith(`${family}|`) && this.cache.get(k)?.state !== 'ready')
          .map((k) => k.slice(family.length + 1));
        for (let i = 0; i < users.length; i += 50) await this.load(users.slice(i, i + 50), family);
      }
      if (this.catchUpInProgress()) {
        noteFire('opponent_hud_reconcile_deferred');
        return { ...out, deferred: 'catchup_in_progress' };
      }
      for (const [k, want] of expected) {
        const e = this.cache.get(k);
        if (e?.state !== 'ready') continue;
        const p = e.profile;
        if (p.daysSince === undefined || p.daysSince >= start) continue;
        out.compared += 1;
        const have = new Set(p.days?.[day] ?? []);
        let missed = 0;
        let extra = 0;
        for (const x of want.ids) if (!have.has(x)) missed += 1;
        for (const x of have) if (!want.ids.has(x)) extra += 1;
        const sumKnown = p.dsumSince !== undefined && p.dsumSince < start;
        const miscounted =
          missed === 0 && extra === 0 && sumKnown && (p.dsum?.[day] ?? 0) !== want.sum ? 1 : 0;
        out.missed += missed;
        out.extra += extra;
        out.miscounted += miscounted;
        if (missed || extra || miscounted) out.drifted += 1;
      }
      this.lastReconcile = { day, ...out };
      this.lastReconcileFailure = null;
      noteFire(out.drifted ? 'opponent_hud_reconcile_drift' : 'opponent_hud_reconcile_clean');
      this.setAlert(
        'OpponentHudDrift',
        out.drifted > 0,
        `verification of ${day} against hand_history: ${out.drifted} of ${out.compared} opponent profiles differ ` +
          `(${out.missed} hands not counted, ${out.extra} counted but not in hand_history, ${out.miscounted} profiles ` +
          `with a different day sum); nothing was rewritten: find the cause, then rebuild with scripts/opponent-hud-build.ts`
      );
    } catch (err) {
      // NOT a clean night: the caller gets `failed`, the operator report gets the stage and one bounded line of the
      // error, and the counts found so far are dropped so a partial comparison is never read as a result. Nothing is
      // retried here and nothing is thrown (the engine process is never at risk from a verification).
      const reason = (err instanceof Error ? err.message : String(err ?? ''))
        .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
      out.compared = out.drifted = out.missed = out.extra = out.miscounted = 0;
      out.failed = stage;
      this.reconcileFailures += 1;
      this.lastReconcileFailure = {
        day,
        stage,
        reason: reason || 'no message',
        at: this.deps.now(),
      };
      noteFire('opponent_hud_reconcile_failed');
      noteFire(`opponent_hud_reconcile_failed_${stage}`);
      this.setAlert(
        'OpponentHudDrift',
        true,
        `verification of ${day} could not complete (${stage}: ${reason || 'no message'}); ` +
          `no profile was compared, so the day is NOT verified`
      );
    } finally {
      this.reconciling = false;
    }
    return out;
  }

  private ringLength(): number {
    return this.ring.length - this.ringHead;
  }

  private clearRing(): void {
    this.ring = [];
    this.ringHead = 0;
    this.ringByPlayer.clear();
  }

  private ringForPlayer(family: HudFamily, userId: string): readonly HudHandRecord[] {
    return this.ringByPlayer.get(key(family, userId)) ?? [];
  }

  private pushRing(rec: HudHandRecord, cutoff?: number): void {
    this.ring.push(rec);
    const seen = new Set<string>();
    for (const s of rec.seats) {
      if (seen.has(s.userId)) continue;
      seen.add(s.userId);
      const pk = key(rec.family, s.userId);
      const bucket = this.ringByPlayer.get(pk);
      if (bucket) bucket.push(rec);
      else this.ringByPlayer.set(pk, [rec]);
    }
    while (
      this.ringHead < this.ring.length &&
      (this.ring.length - this.ringHead > HUD_RING_MAX ||
        (cutoff !== undefined && this.ring[this.ringHead].at < cutoff))
    ) {
      const dropped = this.ring[this.ringHead++];
      if (cutoff !== undefined && dropped.at > this.ringDroppedAt) {
        this.ringDroppedAt = dropped.at;
      }
      const droppedSeen = new Set<string>();
      for (const s of dropped.seats) {
        if (droppedSeen.has(s.userId)) continue;
        droppedSeen.add(s.userId);
        const pk = key(dropped.family, s.userId);
        const bucket = this.ringByPlayer.get(pk);
        if (!bucket) continue;
        if (bucket[0] === dropped) {
          bucket.shift();
        } else {
          const idx = bucket.indexOf(dropped);
          if (idx >= 0) bucket.splice(idx, 1);
        }
        if (bucket.length === 0) this.ringByPlayer.delete(pk);
      }
    }
    if (this.ringHead >= 1024 && this.ringHead * 2 >= this.ring.length) {
      this.ring = this.ring.slice(this.ringHead);
      this.ringHead = 0;
    }
  }

  /** Operator / metrics snapshot. */
  stats(): {
    ready: number;
    loading: number;
    failed: number;
    dirty: number;
    ring: number;
    /** warm profiles that hold at least one by-situation section (0 of 3,957 stored on 2026-12-27) */
    withSections: number;
  } {
    let ready = 0,
      loading = 0,
      failed = 0,
      dirty = 0,
      withSections = 0;
    for (const e of this.cache.values()) {
      if (e.state === 'ready') {
        ready += 1;
        if (e.dirty) dirty += 1;
        if (e.profile.orec && Object.keys(e.profile.orec.ctx).length > 0) withSections += 1;
      } else if (e.state === 'loading') loading += 1;
      else failed += 1;
    }
    return { ready, loading, failed, dirty, ring: this.ringLength(), withSections };
  }
}

export { OPPONENT_HUD_OPTION };

let shared: OpponentHudStore | null = null;

/** What /health publishes of the shared opponent record (`opponentRecord`). */
export interface OpponentRecordHealth {
  running: boolean;
  /** since this process started: player-hands applied to warm profiles, and how many were filed by situation */
  sections: { applied: number; filed: number };
  /** since this process started, by `<game>.<cash|tournament>`: decisions asked, and handed each packet */
  delivered: Record<string, MemoryDeliveryCount>;
  /** the last daily read-back of stored rows, by game; a game not judged yet is absent */
  readBack: Record<string, RecordReadBack>;
}
/**
 * The record's live counts for the public health payload (2026-12-28), so that what was handed to deciding Horses and
 * whether stored rows hold hands by situation can be read without a database read. Games, formats and counts only: no
 * player, seat, hand or card. Counters already in memory; null when this process has no store. Never throws.
 */
export function opponentRecordHealthSnapshot(): OpponentRecordHealth | null {
  try {
    if (!shared) return null;
    return {
      running: shared.armed(),
      sections: shared.sectionCounts(),
      delivered: shared.deliveryCounts(),
      readBack: shared.recordReadBacks(),
    };
  } catch {
    return null;
  }
}
let lastSwitchStates: Record<string, unknown> | null = null;
let lastOmahaOptOn = false;
let lastTrialOption: string | null = null;
type HudAlertSink = (name: HudAlertName, firing: boolean, summary: string) => void;
let alertSink: HudAlertSink | null = null;
let alertOpenReader: ((name: HudAlertName) => boolean) | null = null;
/** index.ts wires the Production Alerts route (engine_alerts, page false) here, in the main process. */
export function setOpponentHudAlertSink(
  sink: HudAlertSink | null,
  isOpen: ((name: HudAlertName) => boolean) | null = null
): void {
  alertSink = sink;
  alertOpenReader = isOpen;
}
/** the family a DECISION reads this game under (plo4, plo5, nlh), or null: every decision-facing field goes by it */
const familyOf = (variant: unknown): HudReadFamily | null => familyForVariant(variant);
/** the family the STORE keeps this game under (the above and plo6), or null: warming, applying and the record-only
 *  count of what the platform held go by it; nothing that reaches a decision does */
const storeFamilyOf = (variant: unknown): HudFamily | null => storeFamilyForVariant(variant);

/**
 * Seat events (a roster adopted at a table: sit-down, must-move arrival, table move; a Lightning hand formed; a hand
 * started): warm every seated player's profile for every Horse at the table. PLO4/PLO5 cash only; never throws; a
 * no-op before the store is started (tests, scripts) or for any other game.
 */
/**
 * THE ONE OPPONENT RECORD's CONSUMERS (2026-12-27, shared memory swarm, worker shm-store). While one of these options
 * has a switch row that is not off (on, shadow, on_shadow) or is the active split trial AND the store is armed, every
 * PLO4/PLO5/NLH decision carries {opponentRecord} (opponentRecordSnapshotField) and a seat warms every family of the
 * player. With none active nothing is attached (the snapshot is byte-identical). A reader of the shared record is
 * added HERE by name; it reads through engine/opponentRecord/OpponentRecordDecision.ts, never a store of its own.
 */
/** Do the fitted constants hold people's rates for this family (its 'any' cell of the first statistic)? */
export function recordConstantsCover(c: RecordReadConstants, family: HudFamily): boolean {
  const any = c.pop.vpip?.[family]?.['any'];
  return typeof any === 'number' && any > 0 && any < 1;
}
export const OPPONENT_RECORD_CONSUMERS: readonly string[] = [
  OPPONENT_RECORD_OPTION,
  'opponentWagerFrequencyPricesTheCall',
  'opponentSampleGatesStartFromHisSharedRecord',
  'opponentPreflopReadsStartFromHisSharedRecord',
  'opponentRecordSoftTendencyPriorShiftsRareSpots',
];
/**
 * OMAHA TOURNAMENT consumers of the one opponent record (2026-12-31, W9E): while `omahaOpponentLifetimeHud` or any
 * `OPPONENT_RECORD_CONSUMERS` option is active, PLO4 and PLO5 tournament snapshots carry `{ opponentRecord }` from
 * Hand #1 across table moves, bustouts (`dealtCount` changes), and tournament breaks while keeping PLO4/PLO5 cash
 * `{ opponentRecord }` gated strictly on `OPPONENT_RECORD_CONSUMERS`.
 */
export const OPPONENT_RECORD_OMAHA_TOURNAMENT_CONSUMERS: readonly string[] = [
  ...OPPONENT_RECORD_CONSUMERS,
  OPPONENT_HUD_OPTION,
];
/**
 * WHO IS HANDED THE PLATFORM'S RECORD OF A PLAYER, FOR EVERY GAME AND FORMAT (2026-12-28, shared memory swarm).
 * Root cause (docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md): the lifetime
 * record reached a deciding Horse in PLO4/PLO5 cash and a few Hold'em cash streets only, and no file said which games
 * and formats were left out, so "the shared memory" was called fixed while Omaha tournaments, six-card Omaha and
 * Hold'em tournaments were handed nothing. This table is that file. One row per game variant and format the Horse
 * memory knows (HorseOpponentMemory MEMORY_VARIANTS x cash / tournament), for each of the two packets:
 *   record  the one opponent record (opponentRecordSnapshotField): his rate per statistic with its strength, his
 *           preflop entry counts (opens, limps, raises and all-ins by size, answers to a raise and to an all-in)
 *   hud     the lifetime HUD packet (opponentHudSnapshotField): the by-size postflop counters
 * Each is either `consumers` (the options whose presence attaches it; an EMPTY list must say who is `awaiting`) or
 * `none` with the reason nothing is handed. theRecordReachesEveryGameAndFormat.law.test.ts proves every row against
 * the real snapshot functions: a row with consumers is handed the packet when one is on and nothing when none is; a
 * `none` row is handed nothing on any arming; and a variant with no row fails. Delivery decides nothing: a reader is
 * its own option with its own test.
 */
export type MemoryDeliveryCell =
  | { readonly consumers: readonly string[]; readonly awaiting?: string }
  | { readonly none: string };
export interface MemoryDeliveryRow {
  readonly record: MemoryDeliveryCell;
  readonly hud: MemoryDeliveryCell;
}
const NOT_KEPT =
  "the lifetime store keeps no profile for this game (HUD_STORE_FAMILIES); it is outside the owner order of 2026-12-27 (Hold'em and Omaha PLO4, PLO5, PLO6)";
const SHORT_DECK =
  'owner order of 2026-12-27: no Short Deck work at all; the store keeps no profile';
const SIX_CARD_HUD =
  'the HUD packet has no six-card population priors; the law theLifetimeStoreKeepsSixCardOmaha (item 4) pins that the HUD packet answers nothing for PLO6';
const NLH_CASH_HUD: readonly string[] = [
  ...new Set([
    ...HUD_NLH_PREFLOP_CONSUMERS,
    ...HUD_NLH_FLOP_CONSUMERS,
    ...HUD_NLH_TURN_CONSUMERS,
    ...HUD_NLH_RIVER_CONSUMERS,
  ]),
];
const none = (why: string): MemoryDeliveryRow => ({ record: { none: why }, hud: { none: why } });
export const OPPONENT_MEMORY_DELIVERY: Readonly<Record<string, MemoryDeliveryRow>> = {
  'nlh.cash': {
    record: { consumers: OPPONENT_RECORD_CONSUMERS },
    hud: { consumers: NLH_CASH_HUD },
  },
  'nlh.tournament': {
    record: { consumers: OPPONENT_RECORD_CONSUMERS },
    hud: { consumers: HUD_NLH_TOURNAMENT_CONSUMERS },
  },
  'plo4.cash': {
    record: { consumers: OPPONENT_RECORD_CONSUMERS },
    hud: { consumers: HUD_OMAHA_CONSUMERS },
  },
  'plo4.tournament': {
    record: { consumers: OPPONENT_RECORD_OMAHA_TOURNAMENT_CONSUMERS },
    hud: { consumers: HUD_OMAHA_TOURNAMENT_CONSUMERS },
  },
  'plo5.cash': {
    record: { consumers: OPPONENT_RECORD_CONSUMERS },
    hud: { consumers: HUD_OMAHA_CONSUMERS },
  },
  'plo5.tournament': {
    record: { consumers: OPPONENT_RECORD_OMAHA_TOURNAMENT_CONSUMERS },
    hud: { consumers: HUD_OMAHA_TOURNAMENT_CONSUMERS },
  },
  'plo6.cash': {
    record: { consumers: OPPONENT_RECORD_SIX_CARD_CONSUMERS },
    hud: { none: SIX_CARD_HUD },
  },
  'plo6.tournament': {
    record: { consumers: OPPONENT_RECORD_SIX_CARD_CONSUMERS },
    hud: { none: SIX_CARD_HUD },
  },
  'plo8.cash': none(NOT_KEPT),
  'plo8.tournament': none(NOT_KEPT),
  'flh.cash': none(NOT_KEPT),
  'flh.tournament': none(NOT_KEPT),
  'flo8.cash': none(NOT_KEPT),
  'flo8.tournament': none(NOT_KEPT),
  'short_deck.cash': none(SHORT_DECK),
  'short_deck.tournament': none(SHORT_DECK),
  'pineapple.cash': none(NOT_KEPT),
  'pineapple.tournament': none(NOT_KEPT),
};
export function warmOpponentHudSeats(
  userIds: readonly string[],
  variant: unknown,
  tournament: boolean,
  event: HudEvent
): void {
  try {
    const family = storeFamilyOf(variant);
    // tournaments are counted and warmed like cash (lead ruling 2026-11-21 18:38Z); `tournament` is kept for callers
    void tournament;
    if (!shared || !family) return;
    shared.warm(userIds, family, event);
    // a store-only family (plo6): its record packet reads his other games too (2026-12-27), so a seat at its table
    // warms the three decision families while a record consumer is on; a decision family never warms it back
    if (!isHudFamily(family)) {
      if (shared.sixCardRecordOn()) shared.warmDecisionFamilies(userIds, event);
      return;
    }
    // THE ONE OPPONENT RECORD: the player's rows of every family, so his first hand of a new game reads his others
    const omahaTourneyRecord =
      tournament && (family === 'plo4' || family === 'plo5') && shared.omahaTournamentRecordOn();
    if (omahaTourneyRecord || shared.recordOn())
      for (const other of HUD_FAMILIES) if (other !== family) shared.warm(userIds, other, event);
  } catch {
    /* never into a seat path */
  }
}

/**
 * Non-blocking departure / bust / pool-exit flush: persists any dirty in-memory profiles of `userIds` immediately
 * without waiting for the 30-minute periodic timer (`HUD_PERSIST_MS`), so a player who leaves a cash table, busts a
 * tournament / Heads-Up Sit & Go, moves tables, or exits a Lightning pool has his latest hands durable in
 * `opponent_hud_profiles` right away. Complete no-op when the store is unarmed / off or none of the player's cached
 * profiles is dirty; never throws and never blocks a caller.
 */
export function flushOpponentHudPlayers(userIds: readonly string[], variant?: unknown): void {
  try {
    if (!shared || !shared.maintaining()) return;
    if (!Array.isArray(userIds) || userIds.length === 0) return;
    if (variant !== undefined && storeFamilyOf(variant) === null) return;
    void runInBackgroundDbLane('opponent_hud_store', () => shared!.persistPlayers(userIds)).catch(
      () => undefined
    );
  } catch {
    /* never into a seat / room teardown path */
  }
}

/**
 * THE ONE OPPONENT RECORD's early load: a player who enters a Lightning pool (his room is authorized) has his rows of
 * every family loaded then, before his first Lightning hand is formed, so no decision against him is cold. Only while
 * opponentRecordIsOnePerPlayer is not off; never throws; never awaited by a caller.
 */
export function warmOpponentRecordPlayers(userIds: readonly string[], event: HudEvent): void {
  try {
    if (!shared || !shared.recordOn()) return;
    for (const fam of HUD_FAMILIES) shared.warm(userIds, fam, event);
  } catch {
    /* never into an entry path */
  }
}

/**
 * THE JAMMER'S SHOWN RE-JAM RECORD's snapshot field (holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams):
 * `{ shownJams: { [the all-in opponent]: 18 counts } }` for a No Limit Hold'em TOURNAMENT preflop decision in which
 * exactly one opponent is left in the hand and he is all in, while the option is not off and his warm lifetime
 * profile holds a record; `{}` otherwise (the snapshot is then byte-identical). Derived counts only: no card, no
 * identity flag. Main thread, no database call, never throws.
 */
export function shownJamsSnapshotField(
  gs: {
    gameVariant?: unknown;
    gameMode?: unknown;
    tournament?: unknown;
    stage?: unknown;
    players?: readonly {
      user_id?: string;
      is_folded?: boolean;
      is_sitting_out?: boolean;
      is_all_in?: boolean;
    }[];
  },
  heroId: string
): { shownJams?: ShownJamsField } {
  try {
    if (!shared || !shared.shownJamConsumer()) return {};
    if (familyOf(gs.gameVariant) !== 'nlh') return {};
    if (gs.gameMode !== 'tournament' && !gs.tournament) return {};
    if (String(gs.stage ?? 'preflop') !== 'preflop') return {};
    const others = (gs.players ?? []).filter(
      (p) =>
        p &&
        p.user_id !== heroId &&
        p.is_folded !== true &&
        !(p.is_sitting_out === true && p.is_all_in !== true)
    );
    if (others.length !== 1) return {};
    const jammer = others[0]!;
    if (jammer.is_all_in !== true || typeof jammer.user_id !== 'string') return {};
    const record = shared.profile(jammer.user_id, 'nlh')?.sj;
    if (!validShownJams(record)) return {};
    noteFire('opponent_hud_shown_jams_attached');
    return { shownJams: { [jammer.user_id]: [...record] } };
  } catch {
    return {};
  }
}

/**
 * THE ONE OPPONENT RECORD's snapshot field: `{ opponentRecord }` for every PLO4/PLO5/NLH decision, cash and
 * tournament, table and Lightning, while opponentRecordIsOnePerPlayer is not off; `{}` otherwise (the snapshot is then
 * byte-identical). Main thread, no database call, never throws.
 */
export function opponentRecordSnapshotField(
  gs: {
    gameVariant?: unknown;
    gameMode?: unknown;
    tournament?: unknown;
    players?: readonly { user_id?: string; seat?: number; is_folded?: boolean }[];
    dealtSeatIds?: readonly number[] | null;
    publicMemoryDomain?: unknown;
  },
  heroId: string
): { opponentRecord?: OpponentRecordPacket } {
  try {
    if (!shared) return {};
    // a decision family, or (2026-12-27) a family the store keeps without a HUD packet: six-card Omaha
    const kept = storeFamilyOf(gs.gameVariant);
    const family: HudFamily | null =
      familyOf(gs.gameVariant) ?? (kept && shared.keeps(kept) ? kept : null);
    if (!family) return {};
    const mode: MemoryDeliveryMode =
      gs.gameMode === 'tournament' || !!gs.tournament ? 'tournament' : 'cash';
    // counted once per decision (this field is built for every decision, after the HUD field)
    const recordDue = shared.recordOnFor(family, mode);
    shared.noteDecisionDelivery(family, mode, 'asked', {
      record: recordDue,
      hud: shared.hudDueOnEveryDecision(family, mode),
    });
    if (!recordDue) return {};
    const d = gs.publicMemoryDomain as { speed?: unknown } | null | undefined;
    const speed: RecordSpeed = d && d.speed === 'lightning' ? 'lightning' : 'table';
    const players = gs.players ?? [];
    const dealt = Array.isArray(gs.dealtSeatIds) ? gs.dealtSeatIds.length : players.length;
    const field = shared.recordPacketFor({
      family,
      mode,
      size: recordSizeOf(dealt),
      speed,
      heroId,
      opponentIds: players
        .filter((p) => p && typeof p.user_id === 'string')
        .map((p) => p.user_id as string),
    });
    if (field.opponentRecord) shared.noteDecisionDelivery(family, mode, 'record');
    return field;
  } catch {
    return {};
  }
}

/**
 * RECORD ONLY (harden23, 2026-12-18): for a decision whose snapshot carries an opponent HUD packet, when this engine
 * process last read or wrote each live opponent's stored profile (OpponentHudStore.profileReadInstants), as
 * [seat, epoch ms] pairs in seat order. Keyed by SEAT, never by a person's id: the Horse decision record holds no
 * person id (HorseDecisionRecord.ts). The caller keeps the result BESIDE the snapshot, in the engine process, and
 * hands it to the decision's record after the action was accepted. It is never put in the snapshot, the worker
 * request or the decision key, and nothing reads it to decide
 * (theHudProfileReadInstantIsInTheDecisionRecord.law.test.ts). Undefined when no packet was attached, when no
 * instant is known, or on any failure. Never throws.
 */
export function opponentHudReadInstantsBySeat(
  gs: {
    gameVariant?: unknown;
    players?: readonly { user_id?: string; seat?: unknown; is_folded?: boolean }[];
  },
  heroId: string,
  packetAttached: boolean
): Array<[number, number]> | undefined {
  try {
    if (!packetAttached || !shared) return undefined;
    const family = familyOf(gs.gameVariant);
    if (!family) return undefined;
    const live = (gs.players ?? []).filter(
      (p) =>
        p &&
        p.is_folded !== true &&
        typeof p.user_id === 'string' &&
        p.user_id !== heroId &&
        typeof p.seat === 'number' &&
        Number.isInteger(p.seat)
    );
    const instants = shared.profileReadInstants(
      family,
      live.map((p) => p.user_id as string)
    );
    const out: Array<[number, number]> = [];
    for (const p of live) {
      const at = instants[p.user_id as string];
      if (Number.isSafeInteger(at)) out.push([p.seat as number, at]);
    }
    out.sort((a, b) => a[0] - b[0]);
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * RECORD ONLY (2026-12-22, adapt25): WHAT THE PLATFORM HELD on each live opponent when a decision was asked, as
 * [seat, lifetime hands] pairs, or [seat, lifetime hands, of them filed by situation], in seat order: the hands of that player's lifetime public profile in this game family,
 * for every opponent whose profile is warm in this engine process. Unlike the read instants above it does not need a
 * packet: it is the measure of what a decision COULD have read (HorseDecisionRecord `kh`, beside `or`, what the deciding
 * Horse's own memory held). A plain map peek: it loads nothing, warms nothing, moves no cache order and counts no
 * fire. Keyed by seat, never by a person's id; the same call for a person and a Horse. The caller keeps the result
 * beside the snapshot and hands it to the decision's record after the action was accepted; it is never put in the
 * snapshot, the worker request or the decision key, and nothing reads it to decide
 * (aDecisionRecordSaysWhatThePlatformHeld.law.test.ts). Undefined when the store is absent, the game has no lifetime
 * family, no live opponent has a warm profile, or on any failure. Never throws.
 */
export function opponentKnowledgeHeldBySeat(
  gs: {
    gameVariant?: unknown;
    players?: readonly { user_id?: string; seat?: unknown; is_folded?: boolean }[];
  },
  heroId: string
): Array<[number, number] | [number, number, number]> | undefined {
  try {
    if (!shared) return undefined;
    const family = storeFamilyOf(gs.gameVariant);
    if (!family) return undefined;
    const out: Array<[number, number] | [number, number, number]> = [];
    for (const p of gs.players ?? []) {
      if (
        !p ||
        p.is_folded === true ||
        typeof p.user_id !== 'string' ||
        p.user_id === heroId ||
        typeof p.seat !== 'number' ||
        !Number.isInteger(p.seat)
      )
        continue;
      const profile = shared.profile(p.user_id, family);
      const hands = profile?.hands;
      if (typeof hands !== 'number' || !Number.isFinite(hands) || hands < 0) continue;
      // with the record's sections kept, also how many of those hands are filed by situation (`kf`); none filed is the
      // plain pair, as before the record was kept
      const filed = profile?.orec ? recordSectionsHandsFiled(profile.orec) : 0;
      out.push(filed > 0 ? [p.seat, hands, filed] : [p.seat, hands]);
    }
    out.sort((a, b) => a[0] - b[0]);
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** The decision snapshot field (ServerTableEngineTurns, LightningHorse): `{ opponentHud }` while armed for an active
 *  Omaha consumer on PLO4/PLO5 cash, an active NLH cash consumer (heads-up flop/turn/river or preflop + multiway
 *  flop/turn/river when an NLH preflop/adaptation consumer is active), or an active NLH tournament consumer on
 *  preflop/flop/turn/river; `{}` otherwise (then the snapshot is byte-identical). Never throws. */
export function opponentHudSnapshotField(
  gs: {
    gameVariant?: unknown;
    gameMode?: unknown;
    tournament?: unknown;
    stage?: unknown;
    players?: readonly {
      user_id?: string;
      is_folded?: boolean;
      is_sitting_out?: boolean;
      is_all_in?: boolean;
    }[];
    bigBlind?: unknown;
  },
  heroId: string,
  atMs: number
): { opponentHud?: OpponentHudPacket } {
  try {
    if (!shared || !shared.armed()) return {};
    // AUDIT-24H P1-2 + N-C1/X-C4: attach live IPC packets ONLY when an explicit consumer for that
    // game family/mode/street is active (zero IPC bloat when default-OFF options are off).
    const family = familyOf(gs.gameVariant);
    const cash = gs.gameMode !== 'tournament' && !gs.tournament;
    if (!family) return {};
    const stage = String(gs.stage ?? 'preflop');
    if (!cash) {
      // Hold'em tournaments by their consumers; Omaha tournaments (2026-12-28) by theirs: the same packet
      if (family === 'nlh' ? !shared.nlhTournamentConsumer() : !shared.omahaTournamentConsumer())
        return {};
      if (stage !== 'preflop' && stage !== 'flop' && stage !== 'turn' && stage !== 'river')
        return {};
      const live = (gs.players ?? []).filter(
        (p) => p && p.is_folded !== true && !(p.is_sitting_out === true && p.is_all_in !== true)
      );
      if (live.length < 2) return {};
    } else if (HUD_LIVE_SNAPSHOT_FAMILIES.includes(family)) {
      if (!shared.omahaConsumer()) return {};
    } else {
      // NLH cash: preflop + multiway flop/turn/river when an NLH preflop/adaptation consumer is active;
      // otherwise heads-up river/turn/flop only when the respective consumer is active.
      if (family !== 'nlh') return {};
      const preflopConsumer = shared.nlhPreflopConsumer();
      const consumed =
        (preflopConsumer &&
          (stage === 'preflop' || stage === 'flop' || stage === 'turn' || stage === 'river')) ||
        (stage === 'river' && shared.nlhRiverConsumer()) ||
        (stage === 'turn' && shared.nlhTurnConsumer()) ||
        (stage === 'flop' && shared.nlhFlopConsumer());
      if (!consumed) return {};
      // live players in the hand (a seat sitting out that is not all in holds no cards)
      const live = (gs.players ?? []).filter(
        (p) => p && p.is_folded !== true && !(p.is_sitting_out === true && p.is_all_in !== true)
      );
      if (preflopConsumer ? live.length < 2 : live.length !== 2) return {};
    }
    const street: HudStreet =
      stage === 'flop' || stage === 'turn' || stage === 'river' ? stage : 'preflop';
    const field = shared.packetFor({
      family,
      cash,
      heroId,
      opponentIds: (gs.players ?? [])
        .filter((p) => p && p.is_folded !== true && typeof p.user_id === 'string')
        .map((p) => p.user_id as string),
      street,
      atMs,
      bigBlind: typeof gs.bigBlind === 'number' ? gs.bigBlind : null,
    });
    if (field.opponentHud) shared.noteDecisionDelivery(family, cash ? 'cash' : 'tournament', 'hud');
    return field;
  } catch {
    return {};
  }
}

function isHudConsumerActive(
  states: Record<string, unknown> | null,
  names: readonly string[],
  trialOpt: string | null
): boolean {
  return names.some((name) => {
    if (trialOpt === name) return true;
    const state = states?.[name];
    return state === 'on' || state === 'shadow' || state === 'on_shadow';
  });
}

function applyHudConsumerFlags(
  store: OpponentHudStore,
  states: Record<string, unknown> | null,
  omahaOptOn: boolean,
  trialOpt: string | null
): void {
  const omahaOn = omahaOptOn || isHudConsumerActive(states, HUD_OMAHA_CONSUMERS, trialOpt);
  const nlhRiverOn = isHudConsumerActive(states, HUD_NLH_RIVER_CONSUMERS, trialOpt);
  const nlhTurnOn = isHudConsumerActive(states, HUD_NLH_TURN_CONSUMERS, trialOpt);
  const nlhFlopOn = isHudConsumerActive(states, HUD_NLH_FLOP_CONSUMERS, trialOpt);
  const nlhPreflopOn = isHudConsumerActive(states, HUD_NLH_PREFLOP_CONSUMERS, trialOpt);
  const nlhTourneyOn =
    omahaOptOn || isHudConsumerActive(states, HUD_NLH_TOURNAMENT_CONSUMERS, trialOpt);
  const omahaTourneyOn =
    omahaOptOn || isHudConsumerActive(states, HUD_OMAHA_TOURNAMENT_CONSUMERS, trialOpt);
  const omahaTourneyRecordOn =
    omahaOptOn || isHudConsumerActive(states, OPPONENT_RECORD_OMAHA_TOURNAMENT_CONSUMERS, trialOpt);
  const sixCardRecordOn = isHudConsumerActive(states, OPPONENT_RECORD_SIX_CARD_CONSUMERS, trialOpt);
  const shownJamOn = isHudConsumerActive(states, HUD_SHOWN_JAM_CONSUMERS, trialOpt);
  const recordOn = isHudConsumerActive(states, OPPONENT_RECORD_CONSUMERS, trialOpt);
  // Set every consumer flag and record reason BEFORE setArmed so activation prewarmProfiles immediately sees
  // recordOn() || anyNlhConsumer().
  store.setOmahaConsumer(omahaOn);
  store.setNlhRiverConsumer(nlhRiverOn);
  store.setNlhTurnConsumer(nlhTurnOn);
  store.setNlhFlopConsumer(nlhFlopOn);
  store.setNlhPreflopConsumer(nlhPreflopOn);
  store.setNlhTournamentConsumer(nlhTourneyOn);
  store.setOmahaTournamentConsumer(omahaTourneyOn);
  store.setOmahaTournamentRecordConsumer(omahaTourneyRecordOn);
  store.setShownJamConsumer(shownJamOn);
  store.setRecordReason(recordOn);
  store.setSixCardRecordConsumer(sixCardRecordOn);
  // the shown re-jam reader and shared-record consumers keep the profiles and readiness clock armed too
  store.setArmed(
    omahaOn ||
      nlhRiverOn ||
      nlhTurnOn ||
      nlhFlopOn ||
      nlhPreflopOn ||
      nlhTourneyOn ||
      omahaTourneyOn ||
      omahaTourneyRecordOn ||
      shownJamOn ||
      recordOn ||
      sixCardRecordOn
  );
}

/** Arm or disarm from the switch reading the workers get (lane.ts) and optional active split-trial option: armed
 *  whenever ANY Omaha OR NLH HUD consumer is on / shadow / on_shadow (or active in a split trial). */
export function armOpponentHudFromSwitch(
  message: { status?: unknown; config?: unknown },
  activeTrialOption?: string | null
): void {
  try {
    if (activeTrialOption !== undefined) {
      lastTrialOption =
        typeof activeTrialOption === 'string' && activeTrialOption ? activeTrialOption : null;
    }
    if (!shared) return;
    // an unreadable reading keeps the last state (the workers hold their last good read too, 2026-12-13; flapping
    // the store would drop and re-load every profile)
    if (message.status !== 'ok') return;
    const parsed = parseOptionSwitchConfig(message.config);
    lastSwitchStates = parsed.ok ? (parsed.states as Record<string, unknown>) : null;
    lastOmahaOptOn =
      parsed.ok && optionSwitchDecisionOpts(parsed.states).omahaOpponentLifetimeHud === true;
    applyHudConsumerFlags(shared, lastSwitchStates, lastOmahaOptOn, lastTrialOption);
  } catch {
    shared?.setOmahaConsumer(false);
    shared?.setNlhRiverConsumer(false);
    shared?.setNlhTurnConsumer(false);
    shared?.setNlhFlopConsumer(false);
    shared?.setNlhPreflopConsumer(false);
    shared?.setNlhTournamentConsumer(false);
    shared?.setOmahaTournamentConsumer(false);
    shared?.setOmahaTournamentRecordConsumer(false);
    shared?.setShownJamConsumer(false);
    shared?.setRecordReason(false);
    shared?.setSixCardRecordConsumer(false);
    shared?.setArmed(false);
  }
}

/** Update the active split-trial option so NLH/Omaha trials arm the HUD store even when their switch row is off. */
export function armOpponentHudFromTrial(activeTrialOption: string | null): void {
  try {
    lastTrialOption =
      typeof activeTrialOption === 'string' && activeTrialOption ? activeTrialOption : null;
    if (!shared) return;
    applyHudConsumerFlags(shared, lastSwitchStates, lastOmahaOptOn, lastTrialOption);
  } catch {
    /* never into a trial delivery path */
  }
}

/**
 * THE SMARTER HUD's arming reason (services/playerHud/PlayerHudFormatStore.ts follows the HUD rollout setting with it). On:
 * the process's store exists, its timers run and the profiles are maintained whatever the Horse option reads; no
 * decision consumer is turned on. Off: the reason is withdrawn (the Horse option alone decides again). Never throws.
 */
export function armOpponentHudForPlayerHud(on: boolean): void {
  try {
    if (on) {
      const store = opponentHudStore();
      store.start();
      store.setPlayerHudReason(true);
    } else shared?.setPlayerHudReason(false);
  } catch {
    /* the engine runs without the HUD */
  }
}

/** The record the lifetime store parsed for this accepted hand, once (see OpponentHudStore.takeParsedHand). */
export function takeOpponentHudParsedHand(
  handId: string
): { rec: HudHandRecord; deltas: ReturnType<typeof extractHandDeltas> } | null {
  try {
    return shared?.takeParsedHand(handId) ?? null;
  } catch {
    return null;
  }
}

/**
 * The player HUD's save failures reach Production Alerts by the SAME sink the conditions of tickAlerts use
 * (index.ts: engine_alerts, component opponent-hud, page false). The name carries the OpponentHud prefix, which the
 * alert classes already file under `stats`. Never throws.
 */
export function playerHudSaveAlert(firing: boolean, summary: string): void {
  try {
    alertSink?.('OpponentHudPlayerHudSaveFailing', firing, summary);
  } catch {
    /* an alarm never breaks the thing it watches */
  }
}

/** The accepted hand (handHistory.ts, after the authoritative commit): applied to every warm profile of a player
 *  dealt in, once. Never throws; a no-op before the store is started. */
export function opponentHudOnAcceptedHand(row: unknown): void {
  try {
    shared?.onAcceptedHand(row);
  } catch {
    /* never into settlement */
  }
}

/**
 * Bounded boot/seat prewarm helper for active seated players (2026-12-29). Accepts any game variant or family string;
 * when the one opponent record (`recordOn()`) or six-card shared record (`sixCardRecordOn()`) is active, warms and
 * awaits sibling decision families (`HUD_FAMILIES`) concurrently under the same `timeoutMs` cap so a cross-game
 * rematch or new table never deals Hand #1 cold on the player's other games. Never throws; a no-op when the store is
 * not started, not armed, or the variant is out of scope.
 */
export async function warmOpponentHudAndAwait(
  variant: HudFamily | string,
  userIds: readonly string[],
  timeoutMs = 150,
  event: HudEvent = 'boot'
): Promise<{ ready: number; pending: number; timedOut: boolean }> {
  try {
    const family = storeFamilyOf(variant);
    if (!shared || !family) return { ready: 0, pending: 0, timedOut: false };
    const extraFamilies: HudFamily[] = !isHudFamily(family)
      ? shared.sixCardRecordOn()
        ? [...HUD_FAMILIES]
        : []
      : shared.recordOn()
        ? HUD_FAMILIES.filter((other) => other !== family)
        : [];
    if (extraFamilies.length === 0) {
      return await shared.warmAndAwait(family, userIds, timeoutMs, event);
    }
    const store = shared;
    const [primary, ...siblings] = await Promise.all([
      store.warmAndAwait(family, userIds, timeoutMs, event),
      ...extraFamilies.map((other) => store.warmAndAwait(other, userIds, timeoutMs, event)),
    ]);
    return {
      ready: primary.ready,
      pending: primary.pending,
      timedOut: primary.timedOut || siblings.some((r) => r.timedOut),
    };
  } catch {
    return { ready: 0, pending: 0, timedOut: false };
  }
}

/**
 * Bounded pre-deal / seat prewarm across every family required for `variant` (2026-12-29). Fast-paths immediately
 * without a timer when warm or unarmed; awaits pending loads up to `timeoutMs` before Hand #1 deals. Never throws.
 */
export async function warmOpponentHudSeatsAndAwait(
  userIds: readonly string[],
  variant: unknown,
  tournament: boolean,
  timeoutMs = 150,
  event: HudEvent = 'hand'
): Promise<{ ready: number; pending: number; timedOut: boolean }> {
  try {
    if (!shared) return { ready: 0, pending: 0, timedOut: false };
    return await shared.warmSeatsAndAwait(userIds, variant, tournament, timeoutMs, event);
  } catch {
    return { ready: 0, pending: 0, timedOut: false };
  }
}

/**
 * The engine's graceful stop (index.ts performShutdown, after gameServer.stop() has drained every dealer): save every
 * changed profile before the process exits, so the hands this process settled after its successor's activation
 * catch-up are stored (AUDIT-C item 3). Bounded by `deadlineMs`; never throws; a no-op when the store never started
 * or the option is off.
 */
export async function persistOpponentHudBeforeExit(deadlineMs = 8_000): Promise<void> {
  try {
    const store = shared;
    if (!store) return;
    await store.flushBeforeShutdown(deadlineMs);
  } catch {
    /* never into the shutdown path */
  }
}

/** Production start (lane.ts, once): create the store and its timers; switching the option on loads the priors,
 *  prewarms (the 'boot' trigger) and catches up. */
export function startOpponentHudStore(): void {
  try {
    opponentHudStore().start();
  } catch {
    /* the engine runs without the HUD */
  }
}

/** The process's one store (lazy; the database deps come from the Supabase client). */
export function opponentHudStore(): OpponentHudStore {
  if (!shared) shared = new OpponentHudStore(supabaseHudDeps());
  return shared;
}
/** Test hook. */
export function setOpponentHudStoreForTest(store: OpponentHudStore | null): void {
  shared = store;
  lastSwitchStates = null;
  lastOmahaOptOn = false;
  lastTrialOption = null;
}

/** PostgREST (PGRST202) and Postgres (42883) both say "no such function" when the migration is not installed. */
const missing = (error: { code?: string; message?: string }): boolean =>
  error.code === 'PGRST202' ||
  error.code === '42883' ||
  /could not find the function|function .* does not exist/i.test(error.message ?? '');

/**
 * What a failed hands-page call says in its Error: the fixed prefix, the database's error code, the HTTP status and
 * one bounded line of the database's own message, so the transient check (`isTransientBackfillError`: statement
 * timeout, 502/503/504, ...) can recognise it and the adaptive retry runs. Never the details or hint (they can quote
 * a row) and never an address.
 */
/** One bounded, sanitized line of an unknown error for operator warnings (no URLs, no newlines, <=200 chars). */
function boundedErrorLine(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const clean = raw
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return clean || 'no message';
}

function hudDbFailure(
  prefix: string,
  error: { code?: unknown; message?: unknown },
  status?: unknown
): Error {
  const code =
    typeof error.code === 'string' && /^[A-Za-z0-9]{1,10}$/.test(error.code) ? error.code : '';
  const http = typeof status === 'number' && status >= 100 && status <= 599 ? status : 0;
  const tags = [code ? `code ${code}` : '', http ? `http ${http}` : ''].filter(Boolean).join(', ');
  const text = (typeof error.message === 'string' ? error.message : '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return new Error(`${prefix}${tags ? ` (${tags})` : ''}: ${text || 'no message'}`);
}

type HudDbClient = Awaited<typeof import('./supabase.js')>['supabase'];

/**
 * The hands page of the three decision families (plo4, plo5, nlh), exactly as the store has read it since 2026-12-07:
 * fn_opponent_hud_hands_page_v2, and fn_opponent_hud_hands_page when v2 is not installed (N-1 fallback).
 */
async function decisionFamiliesPage(
  c: HudDbClient,
  args: { p_after_at: string; p_after_id: string; p_until: string; p_limit: number },
  signal: AbortSignal
): Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
  status?: number;
}> {
  let { data, error, status } = await c
    .rpc('fn_opponent_hud_hands_page_v2', args)
    .abortSignal(signal);
  // N-1 fallback: if fn_opponent_hud_hands_page_v2 is not yet installed, fall back to fn_opponent_hud_hands_page.
  if (error && missing(error)) {
    ({ data, error, status } = await c.rpc('fn_opponent_hud_hands_page', args).abortSignal(signal));
  }
  return { data, error, status };
}

/** The production dependencies. `clientForTest` stands in for the database client in a test of these wrappers. */
export function supabaseHudDeps(clientForTest?: unknown): OpponentHudStoreDeps {
  // imported lazily so engine tests that never touch the store need no database client
  const client = async (): Promise<HudDbClient> =>
    clientForTest !== undefined
      ? (clientForTest as HudDbClient)
      : (await import('./supabase.js')).supabase;
  const inHudBackgroundLane = <T>(fn: () => Promise<T>): Promise<T> =>
    runInBackgroundDbLane(currentBackgroundDbLaneSource() ?? 'opponent_hud_store', fn);
  const inHudReadLane = <T>(fn: () => Promise<T>): Promise<T> => {
    const bgSource = currentBackgroundDbLaneSource();
    return bgSource !== null
      ? runInBackgroundDbLane(bgSource, fn)
      : runWithServiceDbSource('opponent_hud_read', fn);
  };
  return {
    read: bindToProcessRootPreservingBackgroundLane(async (userIds, family, signal) =>
      inHudReadLane(async () => {
        const { data, error, status } = await (await client())
          .rpc('fn_opponent_hud_profiles_read', { p_user_ids: userIds, p_family: family })
          .abortSignal(signal);
        if (error)
          throw missing(error)
            ? new Error(HUD_SCHEMA_MISSING)
            : hudDbFailure('opponent hud read failed', error, status);
        return (data ?? []) as HudStoredRow[];
      })
    ),
    recent: bindToProcessRootPreservingBackgroundLane(
      async (family, sinceIso, afterUser, limit, signal) =>
        inHudBackgroundLane(async () => {
          const { data, error } = await (
            await client()
          )
            .rpc('fn_opponent_hud_profiles_recent', {
              p_family: family,
              p_since: sinceIso,
              p_after_user: afterUser,
              p_limit: limit,
            })
            .abortSignal(signal);
          if (error) throw new Error('opponent hud recent failed');
          return (data ?? []) as HudStoredRow[];
        })
    ),
    handsPage: bindToProcessRootPreservingBackgroundLane(
      async (afterAt, afterId, limit, signal, untilIso) =>
        inHudBackgroundLane(async () => {
          const args = {
            p_after_at: afterAt,
            p_after_id: afterId,
            p_until: untilIso ?? new Date().toISOString(),
            p_limit: limit,
          };
          const { data, error, status } = await decisionFamiliesPage(await client(), args, signal);
          if (error) throw hudDbFailure('opponent hud hands page failed', error, status);
          return (data ?? []) as { id: string; created_at: string }[];
        })
    ),
    storeHandsPage: bindToProcessRootPreservingBackgroundLane(
      async (afterAt, afterId, limit, signal, untilIso) =>
        inHudBackgroundLane(async () => {
          const args = {
            p_after_at: afterAt,
            p_after_id: afterId,
            p_until: untilIso ?? new Date().toISOString(),
            p_limit: limit,
          };
          const c = await client();
          // v3 is v2 with the store-only families' hands in the page. Not installed (the store is only asked for
          // it after the database named a store-only family, so this is a rollback): the page it read before.
          const v3 = await c.rpc('fn_opponent_hud_hands_page_v3', args).abortSignal(signal);
          const { data, error, status } =
            v3.error && missing(v3.error)
              ? await decisionFamiliesPage(c, args, signal)
              : { data: v3.data as unknown, error: v3.error, status: v3.status };
          if (error) throw hudDbFailure('opponent hud hands page failed', error, status);
          return (data ?? []) as { id: string; created_at: string }[];
        })
    ),
    storeFamilies: bindToProcessRootPreservingBackgroundLane(async (signal) =>
      inHudBackgroundLane(async () => {
        const { data, error } = await (await client())
          .rpc('fn_opponent_hud_store_families')
          .abortSignal(signal);
        // not installed yet: the database accepts the three decision families only, which the store keeps anyway
        if (error && missing(error)) return [];
        if (error) throw new Error('opponent hud store families failed');
        return Array.isArray(data) ? data.filter((x): x is string => typeof x === 'string') : [];
      })
    ),
    alert(name, firing, summary) {
      // Production Alerts through the sink the main process injects (index.ts): this module, on the decision closure
      // through the engine wiring, never imports an alert module (HorseDecisionClosure.test.ts).
      alertSink?.(name, firing, summary);
    },
    alertIsOpen: (name) => alertOpenReader?.(name) === true,
    upsert: bindToProcessRootPreservingBackgroundLane(async (rows, signal) =>
      inHudBackgroundLane(async () => {
        const { data, error, status } = await (await client())
          .rpc('fn_opponent_hud_profiles_upsert', { p_rows: rows })
          .abortSignal(signal);
        if (error) throw hudDbFailure('opponent hud upsert failed', error, status);
        return (data ?? []) as string[];
      })
    ),
    now: () => Date.now(),
  };
}

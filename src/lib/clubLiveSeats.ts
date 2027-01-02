/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  WHO OF THIS CLUB IS AT A TABLE RIGHT NOW (2026-11-12)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-11-12, Player Management: Active Now puts "the players that are
 * on a table at the top, and just online watching under the live players",
 * the order should move as it happens, and the row should say which table.
 *
 * The roster RPC answers is_seated once, at read time. A seat is taken or
 * left with no roster row change, and table_seats is not published to
 * Realtime (14.5M writes; see GlobalWaitlistListener), so the live answer is
 * READ, the same way presence is: every open roster asks this once a minute
 * while the tab is visible, on the same PRESENCE_RECHECK_MS clock the
 * presence watcher uses, and never re-reads the roster for it. That keeps
 * Dan's 2026-10-25 ruling ("once every 180 seconds is fine, nothing sooner")
 * for the roster read itself: a seat answer is a presence answer, not a
 * roster refresh.
 *
 * What counts as "at a table" is exactly what ca_club_roster_rows counts: an
 * open seat (left_at null) on a waiting or running table, where either the
 * seat is stamped with this club or the table belongs to this club. Deleted
 * tables are skipped. The answer comes from `ca_club_live_seats`, the roster's
 * own door, and carries the player's public profile so the Live Now strip
 * can print every seated member of the club, including the ones beyond the
 * loaded roster page.
 *
 * ONE READ ACROSS TABS (2026-12-01). Every completed read is sent to this
 * account's other tabs (src/lib/tabShare.ts). A scheduled read (the first
 * watcher, the minute clock, the tab coming back) stands on another tab's
 * answer for the same account and club when that answer is younger than
 * PRESENCE_RECHECK_MS; an explicit recheckClubLiveSeats always asks the
 * server. A hidden tab takes what it hears but never reads.
 *
 * ONE ANSWER (2026-12-31). Seats, a cash seat's figures and where the club's
 * members are come from one request, `ca_club_roster_live`, instead of three.
 * Seats are published the moment they are parsed; a tournament's field
 * figures follow in a second publish, so a slow decorative read never hides a
 * seat or disables Watch. Until the database has that function (PGRST202: a
 * published client can meet a database one migration behind) the three older
 * doors are read exactly as before. While a seated card is on screen the
 * page may ask for a read every LIVE_FAST_REFRESH_MS; the minute clock is
 * unchanged for everything else.
 */
import { isSatelliteEvent } from '../../server/src/tournament/isSatelliteEvent';
import { deadlineSignal } from '../utils/runningDeadline';
import { getTournamentFormatKind } from '../utils/tournamentPresentation';
import { parseSatelliteAwardPlan } from '../components/tournament/details/useSatelliteAwardPlan';
import { tournamentPaidPlaces } from './tournamentPaidPlaces';
import { totalBuyIn } from '../utils/buyIn';
import { tournamentLevel } from '../components/lobby/tournamentFigures';
import { readTournamentHudSummary } from '../services/readTournamentHudSummary';
import { supabase } from './supabase';
import { PRESENCE_RECHECK_MS } from './profilePresence';
import { reportError } from '../utils/errorReporter';
import {
  type MemberLocation,
  type MemberLocations,
  parseMemberLocations,
  sameMemberLocations,
} from './memberLocation';
import {
  LIVE_SEATS_TAB_CHANNEL,
  openTabChannel,
  readingViewerId,
  sharedAnswerIsFresh,
  type TabChannel,
} from './tabShare';

type TournamentScene = 'mtt' | 'spin' | 'sng' | 'satellite';

export interface LiveSeat {
  scene?: TournamentScene;
  stack?: number;
  average?: number;
  left?: number;
  paid?: number;
  seatsAwarded?: number;
  /** Tournament seats: the whole buy-in, fee included; 0 is a Free Buy. */
  entry?: number;
  /** Tournament seats: the level being played, counted from 1. */
  level?: number;
  /** Cash seats: everything bought in this session (buy-in, add-ons, rebuys). */
  buyIn?: number;
  /** Cash seats: when the open session began (ms epoch). */
  seatedAt?: number;
  /** Cash seats: the table's big blind. */
  bigBlind?: number;
  /** Cash seats: the player is sitting out. */
  sittingOut?: boolean;
  /** Cash seats: hands dealt to the player in the open session. */
  handsPlayed?: number;
  user_id: string;
  table_id: string;
  tournament_id: string | null;
  name: string;
  stakes: string;
  is_tournament: boolean;
  alias: string;
  username: string;
  avatar_url: string | null;
}

/** One row of public.ca_club_live_seats. */
type LiveSeatRow = {
  user_id: string;
  table_id: string;
  tournament_id: string | null;
  name: string | null;
  stakes: string | null;
  is_tournament: boolean | null;
  alias: string | null;
  username: string | null;
  avatar_url: string | null;
  joined_at: string | null;
};

/** The one door, `ca_club_live_seats(p_club_id)`, shared with the roster. */
export const LIVE_SEATS_RPC = 'ca_club_live_seats';

/**
 * The cash figures of the same seats (Dan, 2026-12-31: a cash seat shows its
 * chips and what the player is in for, the way a tournament seat shows its
 * field). `ca_club_live_cash_seats` reads through `ca_club_live_seats`, so it
 * can only answer for a seat this viewer is already listed.
 */
export const LIVE_CASH_SEATS_RPC = 'ca_club_live_cash_seats';

/** The one answer: seats, cash figures and locations (2026-12-31). */
export const ROSTER_LIVE_RPC = 'ca_club_roster_live';

/** The older door for locations, read only while the one answer is missing. */
export const ONLINE_LOCATIONS_RPC = 'ca_club_online_locations';

/** How often a club is re-read while a seated card is on screen. */
export const LIVE_FAST_REFRESH_MS = 15_000;

/** After "function not found", the one answer is tried again this much later. */
const COMBINED_RETRY_MS = 5 * 60_000;
let combinedMissingUntil = 0;

export interface RosterLive {
  seats: LiveSeat[];
  locations: MemberLocations;
  /** False when the club's owner turned the location strip off. */
  showLocations: boolean;
}

function chipAmount(value: unknown): number | undefined {
  if (value === null || value === undefined || String(value).trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

type RpcAnswer = { data?: unknown; error?: { code?: string; message?: string } | null };

/**
 * One RPC with a four-second bound where the client offers one. A client (or
 * a test double) whose answer has no `.abortSignal` is awaited as it is.
 */
async function callRpc(name: string, clubId: string): Promise<RpcAnswer> {
  const request = supabase.rpc(name, { p_club_id: clubId }) as unknown;
  const withSignal = request as { abortSignal?: (signal: AbortSignal) => unknown } | null;
  const sent =
    withSignal && typeof withSignal.abortSignal === 'function'
      ? withSignal.abortSignal(deadlineSignal(4000))
      : request;
  const { data, error } = ((await sent) ?? {}) as RpcAnswer;
  return { data, error };
}

/** PostgREST: no function with that name and those arguments. */
export function functionNotFound(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return (
    error.code === 'PGRST202' || /could not find the function/i.test(String(error.message ?? ''))
  );
}

/** A cash seat's own figures, from a row that carries them. */
function applyCashFigures(seat: LiveSeat, row: Record<string, unknown>): void {
  seat.stack = chipAmount(row.stack);
  const buyIn = chipAmount(row.buy_in_total);
  if (buyIn !== undefined && buyIn > 0) seat.buyIn = buyIn;
  const seatedAt = typeof row.seated_at === 'string' ? Date.parse(row.seated_at) : Number.NaN;
  if (Number.isFinite(seatedAt)) seat.seatedAt = seatedAt;
  const bigBlind = chipAmount(row.big_blind);
  if (bigBlind !== undefined && bigBlind > 0) seat.bigBlind = bigBlind;
  if (typeof row.is_sitting_out === 'boolean') seat.sittingOut = row.is_sitting_out;
  const hands = chipAmount(row.hands_played);
  if (hands !== undefined) seat.handsPlayed = Math.floor(hands);
}

async function readCashStats(clubId: string, seats: LiveSeat[]): Promise<void> {
  const cash = seats.filter((seat) => !seat.tournament_id && !seat.is_tournament);
  if (!cash.length) return;
  const { data, error } = await callRpc(LIVE_CASH_SEATS_RPC, clubId);
  if (error) throw error;
  if (!Array.isArray(data)) return;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of data as Record<string, unknown>[])
    byKey.set(`${String(row.user_id)}:${String(row.table_id)}`, row);
  for (const seat of cash) {
    const row = byKey.get(`${seat.user_id}:${seat.table_id}`);
    if (row) applyCashFigures(seat, row);
  }
}

function toSeat(row: LiveSeatRow): LiveSeat | null {
  if (!row || typeof row !== 'object' || !row.user_id || !row.table_id) return null;
  return {
    user_id: row.user_id,
    table_id: row.table_id,
    tournament_id: row.tournament_id ?? null,
    name: row.name?.trim() || 'Live Table',
    stakes: row.stakes || '',
    is_tournament: row.is_tournament ?? !!row.tournament_id,
    alias: row.alias?.trim() || row.username?.trim() || '',
    username: row.username ?? '',
    avatar_url: row.avatar_url || null,
  };
}

/** Seat rows to seats, one per player and table; `cash` reads each row's own figures. */
function toSeats(rows: unknown, cash: boolean): LiveSeat[] {
  const seen = new Set<string>();
  const out: LiveSeat[] = [];
  for (const row of (Array.isArray(rows) ? rows : []) as LiveSeatRow[]) {
    const seat = toSeat(row);
    if (!seat) continue;
    const key = `${seat.user_id}:${seat.table_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (cash && !seat.tournament_id && !seat.is_tournament)
      applyCashFigures(seat, row as unknown as Record<string, unknown>);
    out.push(seat);
  }
  return out;
}

/**
 * The one answer, parsed. Null when it is not there to be read: the database
 * does not have the function yet, or what came back is not its shape.
 */
export function parseRosterLive(data: unknown): RosterLive | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.seats)) return null;
  const showLocations = d.show_locations !== false;
  return {
    seats: toSeats(d.seats, true),
    locations: showLocations ? parseMemberLocations(d.locations) : new Map(),
    showLocations,
  };
}

async function readCombined(clubId: string): Promise<RosterLive | null> {
  if (Date.now() < combinedMissingUntil) return null;
  const { data, error } = await callRpc(ROSTER_LIVE_RPC, clubId);
  if (error) {
    if (!functionNotFound(error)) throw new Error(error.message || 'Could not read live seats.');
    combinedMissingUntil = Date.now() + COMBINED_RETRY_MS;
    return null;
  }
  return parseRosterLive(data);
}

/** The three older doors, exactly as they were read before the one answer. */
async function readLegacy(clubId: string): Promise<RosterLive> {
  const { data, error } = (await supabase.rpc(LIVE_SEATS_RPC, { p_club_id: clubId })) as RpcAnswer;
  if (error) throw new Error(error.message || 'Could not read live seats.');
  const seats = toSeats(data, false);
  let locations: MemberLocations = new Map();
  // Locations count as shown only when their own read answered: a failed
  // lookup must not read as "nobody has reported a page".
  let located = false;
  const [cash, where] = await Promise.allSettled([
    readCashStats(clubId, seats),
    callRpc(ONLINE_LOCATIONS_RPC, clubId),
  ]);
  // A missed decorative lookup must never hide seats or disable Watch.
  if (cash.status === 'rejected') reportError(cash.reason, 'clubLiveSeats.cash');
  if (where.status === 'rejected') reportError(where.reason, 'clubLiveSeats.locations');
  else if (where.value.error) reportError(where.value.error, 'clubLiveSeats.locations');
  else {
    locations = parseMemberLocations(where.value.data);
    located = true;
  }
  return { seats, locations, showLocations: located };
}

// Query only the seated users for each event, never the whole field.
// The HUD aggregate includes players at the other tables in that tournament.
async function readEventStats(id: string, seats: LiveSeat[], signal: AbortSignal) {
  const field = readTournamentHudSummary(id, { topN: 0, signal, maxAgeMs: 2500 }).then(
    ({ data }) => {
      if (!data || data.active_count < 1) return;
      for (const seat of seats) {
        seat.left = data.active_count;
        seat.average = data.avg_stack;
      }
    }
  );
  const stacks = async () => {
    const byUser = new Map<string, number>();
    const users = [...new Set(seats.map((s) => s.user_id))];
    for (let start = 0; start < users.length; start += 100) {
      const { data, error } = await supabase
        .from('tournament_players_public')
        .select('user_id,chips')
        .eq('tournament_id', id)
        .in('status', ['registered', 'playing'])
        .in('user_id', users.slice(start, start + 100))
        .abortSignal(signal);
      if (error) throw error;
      for (const row of data ?? []) {
        if (row.chips == null || String(row.chips).trim() === '') continue;
        const chips = Number(row.chips);
        if (Number.isFinite(chips) && chips >= 0) byUser.set(row.user_id, chips);
      }
    }
    for (const seat of seats) seat.stack = byUser.get(seat.user_id);
  };
  // One frozen award plan per satellite, shared by every table. A projected
  // pool or a cash remainder never counts as a confirmed ticket.
  const awards = async () => {
    if (seats[0]?.scene !== 'satellite') return;
    const { data, error } = await supabase
      .rpc('fn_ca_satellite_award_plan', { p_tournament_id: id })
      .abortSignal(signal);
    if (error) throw error;
    const raw = Array.isArray(data) ? data[0] : data;
    if (raw?.seats == null || raw.provisional === true) return;
    const plan = parseSatelliteAwardPlan(raw);
    if (plan) for (const seat of seats) seat.seatsAwarded = plan.seats;
  };
  const results = await Promise.allSettled([field, stacks(), awards()]);
  for (const result of results)
    if (result.status === 'rejected') reportError(result.reason, 'clubLiveSeats.stats');
}

/** The public format and field figures of the tournaments in this answer. */
async function decorateTournaments(out: LiveSeat[], ids: string[]): Promise<void> {
  try {
    const formats = new Map<string, TournamentScene>();
    const paid = new Map<string, number>();
    const terms = new Map<string, Pick<LiveSeat, 'entry' | 'level'>>();
    for (let start = 0; start < ids.length; start += 100) {
      const { data: rows, error: formatError } = await supabase
        .from('tournaments')
        .select(
          'id,format_contract,variant,tournament_type,satellite_target_id,satellite_target,prize_pool_finalized,payout_structure,spin_multiplier,is_pko,is_mystery_bounty,buy_in_amount,buy_in_fee,guaranteed_prize,prize_pool,name,club_id,union_id,current_level'
        )
        .in('id', ids.slice(start, start + 100));
      if (formatError) throw formatError;
      for (const row of rows ?? []) {
        const kind = isSatelliteEvent(row) ? 'satellite' : getTournamentFormatKind(row);
        if (kind !== 'unknown') formats.set(row.id, kind);
        const places = tournamentPaidPlaces(row);
        if (places !== null) paid.set(row.id, places);
        terms.set(row.id, {
          ...(row.buy_in_amount == null
            ? {}
            : { entry: totalBuyIn(Number(row.buy_in_amount), row.buy_in_fee, row) }),
          ...(row.current_level == null ? {} : { level: tournamentLevel(row) }),
        });
      }
    }
    for (const seat of out) {
      const scene = seat.tournament_id && formats.get(seat.tournament_id);
      if (scene) seat.scene = scene;
      if (seat.tournament_id && paid.has(seat.tournament_id))
        seat.paid = paid.get(seat.tournament_id);
      if (seat.tournament_id) Object.assign(seat, terms.get(seat.tournament_id));
    }
  } catch (cause) {
    // A missed decorative lookup must never hide seats or disable Watch.
    reportError(cause, 'clubLiveSeats.formats');
  }
  const signal = deadlineSignal(4000);
  for (let i = 0; i < ids.length && !signal.aborted; i += 4) {
    await Promise.all(
      ids.slice(i, i + 4).map((id) =>
        readEventStats(
          id,
          out.filter((s) => s.tournament_id === id),
          signal
        )
      )
    );
  }
}

/**
 * Every open seat of this club's tables (newest seat first), a cash seat's
 * figures and where the club's members are, in one request. The seats come
 * through `ca_club_live_seats`, the roster's own authority (migration
 * 20261112231056): the same viewer rule as ca_club_members_page, and the same
 * rule that a reserved certification identity is never listed to a person, so
 * the strip can never show a seat the roster hides.
 *
 * `onSeats` is called with the answer as soon as it is parsed, before any
 * tournament figure is read, and only when there is a tournament to read.
 * `tournamentFigures: false` stops there: one request, no field figures.
 */
export async function readClubRosterLive(
  clubId: string,
  onSeats?: (live: RosterLive) => void,
  options: { tournamentFigures?: boolean } = {}
): Promise<RosterLive> {
  const live = (await readCombined(clubId)) ?? (await readLegacy(clubId));
  if (options.tournamentFigures === false) return live;
  // Only fetch public format facts for the tournaments in this authorized
  // seat answer. One batch covers all seated players and their other tabs.
  const ids = [
    ...new Set(live.seats.flatMap((seat) => (seat.tournament_id ? [seat.tournament_id] : []))),
  ];
  if (!ids.length) return live;
  onSeats?.(live);
  // The early answer is already with its listeners: decorate copies.
  const seats = live.seats.map((seat) => ({ ...seat }));
  await decorateTournaments(seats, ids);
  return { ...live, seats };
}

export async function readClubLiveSeats(clubId: string): Promise<LiveSeat[]> {
  return (await readClubRosterLive(clubId)).seats;
}

export type LiveSeatAnswer = ReadonlyMap<string, LiveSeat[]>;

/** What rides with the seats in the same answer. */
export interface LiveExtras {
  locations: MemberLocations;
  showLocations: boolean;
}
type Listener = (answer: LiveSeatAnswer, seats: readonly LiveSeat[], extras: LiveExtras) => void;

interface Published extends LiveExtras {
  answer: LiveSeatAnswer;
  seats: LiveSeat[];
}

interface ClubWatch {
  listeners: Set<Listener>;
  timer: ReturnType<typeof setInterval> | null;
  /** The quarter-minute clock, running only while a seated card is on screen. */
  fastTimer: ReturnType<typeof setInterval> | null;
  seq: number;
  last: Published | null;
  /** When the answer in `last` was read (the read's start, ms epoch). */
  lastReadAt: number;
  /** The signed-in viewer whose answer sits in `last`. */
  lastViewer: string | null;
}

const clubs = new Map<string, ClubWatch>();
let visibilityBound = false;

/*
 * One tab reads, every tab of the same account knows (2026-12-01, see
 * src/lib/tabShare.ts). Each read this tab completes is sent on a dedicated
 * channel; what other tabs read is kept here per (viewer, club), so another
 * account's broadcast never overwrites this viewer's fresh answer.
 */
interface HeardSeats {
  viewer: string;
  readAt: number;
  live: RosterLive;
}
/** v2 (2026-12-31) carries the locations read in the same answer. */
interface SeatsMessage {
  kind: 'club-live-seats';
  v: 2;
  viewer: string;
  clubId: string;
  readAt: number;
  seats: LiveSeat[];
  locations: [string, MemberLocation][];
  showLocations: boolean;
}
const heard = new Map<string, HeardSeats>();
let channel: TabChannel | null = null;

function heardKey(viewer: string, clubId: string): string {
  return `${viewer}\u0000${clubId}`;
}

function tabHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function byUser(seats: readonly LiveSeat[]): LiveSeatAnswer {
  const map = new Map<string, LiveSeat[]>();
  for (const seat of seats) {
    const list = map.get(seat.user_id);
    if (list) list.push(seat);
    else map.set(seat.user_id, [seat]);
  }
  return map;
}

function publish(watch: ClubWatch, live: RosterLive, readAt: number, viewer: string | null): void {
  // An unchanged location answer keeps its identity, so nothing re-renders for it.
  const locations =
    watch.last && sameMemberLocations(watch.last.locations, live.locations)
      ? watch.last.locations
      : live.locations;
  watch.last = {
    answer: byUser(live.seats),
    seats: live.seats,
    locations,
    showLocations: live.showLocations,
  };
  watch.lastReadAt = readAt;
  watch.lastViewer = viewer;
  for (const listener of watch.listeners) listener(watch.last.answer, watch.last.seats, watch.last);
}

const TOURNAMENT_FIGURES = [
  'scene',
  'stack',
  'average',
  'left',
  'paid',
  'seatsAwarded',
  'entry',
  'level',
] as const;

/**
 * Seats just parsed, shown before their tournament figures are read: each
 * tournament seat keeps the figures the last answer gave it, so a refresh
 * never blanks a field that is about to be read again.
 */
export function withKeptTournamentFigures(
  seats: readonly LiveSeat[],
  previous: readonly LiveSeat[] | undefined
): LiveSeat[] {
  if (!previous?.length) return seats.map((seat) => ({ ...seat }));
  const kept = new Map(previous.map((seat) => [`${seat.user_id}:${seat.table_id}`, seat]));
  return seats.map((seat) => {
    const before = seat.tournament_id ? kept.get(`${seat.user_id}:${seat.table_id}`) : undefined;
    if (!before || before.tournament_id !== seat.tournament_id) return { ...seat };
    const figures = Object.fromEntries(
      TOURNAMENT_FIGURES.flatMap((key) => (before[key] === undefined ? [] : [[key, before[key]]]))
    );
    return { ...figures, ...seat };
  });
}

const str = (v: unknown): v is string => typeof v === 'string';

/** A seat another tab sent, checked field by field; anything else is dropped. */
function heardSeat(v: unknown): LiveSeat | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  if (!str(s.user_id) || !s.user_id || !str(s.table_id) || !s.table_id) return null;
  if (!str(s.name) || !str(s.stakes) || !str(s.alias) || !str(s.username)) return null;
  if (typeof s.is_tournament !== 'boolean') return null;
  if (s.tournament_id !== null && !str(s.tournament_id)) return null;
  if (s.avatar_url !== null && !str(s.avatar_url)) return null;
  return {
    ...(s.scene === 'mtt' || s.scene === 'spin' || s.scene === 'sng' || s.scene === 'satellite'
      ? { scene: s.scene as TournamentScene }
      : {}),
    ...Object.fromEntries(
      [
        'stack',
        'average',
        'left',
        'paid',
        'seatsAwarded',
        'entry',
        'level',
        'buyIn',
        'seatedAt',
        'bigBlind',
        'handsPlayed',
      ].flatMap((key) => {
        const value = s[key];
        return typeof value === 'number' && Number.isFinite(value) && value >= 0
          ? [[key, value]]
          : [];
      })
    ),
    ...(typeof s.sittingOut === 'boolean' ? { sittingOut: s.sittingOut } : {}),
    user_id: s.user_id,
    table_id: s.table_id,
    tournament_id: s.tournament_id,
    name: s.name,
    stakes: s.stakes,
    is_tournament: s.is_tournament,
    alias: s.alias,
    username: s.username,
    avatar_url: s.avatar_url,
  };
}

const strOrNull = (v: unknown): v is string | null => v === null || str(v);

/** A location another tab sent, checked field by field. */
function heardLocation(v: unknown): [string, MemberLocation] | null {
  if (!Array.isArray(v) || v.length !== 2 || !str(v[0]) || !v[0]) return null;
  const l = v[1] as Record<string, unknown> | null;
  if (!l || typeof l !== 'object') return null;
  if (!str(l.label) || !str(l.area) || !str(l.page) || !l.area || !l.page) return null;
  if (!strOrNull(l.detail) || !strOrNull(l.tableId) || !strOrNull(l.tableName)) return null;
  if (typeof l.idleSeconds !== 'number' || !Number.isFinite(l.idleSeconds)) return null;
  if (typeof l.online !== 'boolean') return null;
  if (l.seenAt !== null && (typeof l.seenAt !== 'number' || !Number.isFinite(l.seenAt)))
    return null;
  return [
    v[0],
    {
      label: l.label,
      area: l.area,
      page: l.page,
      detail: l.detail,
      tableId: l.tableId,
      tableName: l.tableName,
      idleSeconds: Math.max(0, l.idleSeconds),
      online: l.online,
      seenAt: l.seenAt,
    },
  ];
}

function heardMessage(data: unknown): SeatsMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.kind !== 'club-live-seats' || m.v !== 2) return null;
  if (!str(m.viewer) || !m.viewer || !str(m.clubId) || !m.clubId) return null;
  if (typeof m.readAt !== 'number' || !Number.isFinite(m.readAt)) return null;
  if (!Array.isArray(m.seats) || !Array.isArray(m.locations)) return null;
  if (typeof m.showLocations !== 'boolean') return null;
  const seats: LiveSeat[] = [];
  for (const row of m.seats) {
    const seat = heardSeat(row);
    if (!seat) return null;
    seats.push(seat);
  }
  const locations: [string, MemberLocation][] = [];
  for (const row of m.locations) {
    const location = heardLocation(row);
    if (!location) return null;
    locations.push(location);
  }
  return {
    kind: 'club-live-seats',
    v: 2,
    viewer: m.viewer,
    clubId: m.clubId,
    readAt: m.readAt,
    seats,
    locations,
    showLocations: m.showLocations,
  };
}

/**
 * Another tab read a club. Keep it; if this tab watches that club for the
 * same account and holds an older answer, show it now. A hidden tab takes it
 * too, so it is current when it returns; it still never reads.
 */
function onHeard(data: unknown): void {
  const msg = heardMessage(data);
  if (!msg) return;
  for (const [key, entry] of heard) {
    if (!sharedAnswerIsFresh(entry.readAt, PRESENCE_RECHECK_MS)) heard.delete(key);
  }
  // Reject stale or future-skewed timestamps BEFORE storing into `heard`, so a
  // skewed clock can never poison the cache and block real answers.
  if (!sharedAnswerIsFresh(msg.readAt, PRESENCE_RECHECK_MS)) return;
  const key = heardKey(msg.viewer, msg.clubId);
  const prev = heard.get(key);
  if (prev && prev.readAt >= msg.readAt) return;
  const live: RosterLive = {
    seats: msg.seats,
    locations: new Map(msg.locations),
    showLocations: msg.showLocations,
  };
  heard.set(key, { viewer: msg.viewer, readAt: msg.readAt, live });
  const watch = clubs.get(msg.clubId);
  if (!watch || msg.readAt <= watch.lastReadAt) return;
  if (readingViewerId() !== msg.viewer) return;
  publish(watch, live, msg.readAt, msg.viewer);
}

/**
 * A due read may stand on another tab's fresh answer — or this tab's own
 * answer read less than `maxAgeMs` ago for the same signed-in account.
 */
function adoptHeard(clubId: string, watch: ClubWatch, maxAgeMs: number): boolean {
  const viewer = readingViewerId();
  if (viewer) {
    const h = heard.get(heardKey(viewer, clubId));
    if (h && sharedAnswerIsFresh(h.readAt, maxAgeMs)) {
      if (h.readAt > watch.lastReadAt) publish(watch, h.live, h.readAt, viewer);
      return true;
    }
  }
  if (
    watch.last &&
    watch.lastViewer === viewer &&
    sharedAnswerIsFresh(watch.lastReadAt, maxAgeMs)
  ) {
    return true;
  }
  return false;
}

/**
 * Read the club. A scheduled read (first watcher, the minute clock, the tab
 * coming back, the quarter-minute clock) passes the age under which another
 * tab's answer may replace it; an explicit recheck passes null and always
 * asks the server.
 */
async function ask(clubId: string, dueWithinMs: number | null): Promise<void> {
  const watch = clubs.get(clubId);
  if (!watch) return;
  if (dueWithinMs !== null && adoptHeard(clubId, watch, dueWithinMs)) return;
  const seq = ++watch.seq;
  const viewer = readingViewerId();
  const readAt = Date.now();
  const current = () =>
    clubs.get(clubId) === watch && watch.seq === seq && readAt >= watch.lastReadAt;
  let live: RosterLive | null = null;
  try {
    live = await readClubRosterLive(clubId, (early) => {
      // Seats first: the tournament figures follow in the second publish.
      if (!current()) return;
      const seats = withKeptTournamentFigures(early.seats, watch.last?.seats);
      publish(watch, { ...early, seats }, readAt, viewer);
    });
  } catch (e) {
    reportError(e, 'clubLiveSeats.ask');
  }
  // A later ask has answered, or nobody is watching any more: say nothing.
  if (clubs.get(clubId) !== watch || watch.seq !== seq || live === null) return;
  // Another tab's answer read after this ask began has already landed.
  if (readAt < watch.lastReadAt) return;
  publish(watch, live, readAt, viewer);
  if (viewer && channel && readingViewerId() === viewer) {
    const msg: SeatsMessage = {
      kind: 'club-live-seats',
      v: 2,
      viewer,
      clubId,
      readAt,
      seats: live.seats,
      locations: [...live.locations],
      showLocations: live.showLocations,
    };
    channel.post(msg);
  }
}

function recheckAll(): void {
  if (tabHidden()) return;
  for (const clubId of clubs.keys()) void ask(clubId, PRESENCE_RECHECK_MS);
}

function onVisibilityChange(): void {
  if (!tabHidden()) recheckAll();
}

/**
 * Watch who of this club is seated now. The listener is called with the seats
 * by player, the flat list and what rode with them (locations) whenever the
 * club is (re-)asked. Returns the unsubscribe. One read per club per minute,
 * however many watchers, and however many tabs of the same account watch it.
 */
export function watchClubLiveSeats(clubId: string, listener: Listener): () => void {
  let watch = clubs.get(clubId);
  const first = !watch;
  if (!watch) {
    watch = {
      listeners: new Set(),
      timer: null,
      fastTimer: null,
      seq: 0,
      last: null,
      lastReadAt: -Infinity,
      lastViewer: null,
    };
    clubs.set(clubId, watch);
    watch.timer = setInterval(() => {
      if (!tabHidden()) void ask(clubId, PRESENCE_RECHECK_MS);
    }, PRESENCE_RECHECK_MS);
  } else if (watch.last) {
    listener(watch.last.answer, watch.last.seats, watch.last);
  }
  watch.listeners.add(listener);
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }
  channel ??= openTabChannel(LIVE_SEATS_TAB_CHANNEL, onHeard);
  if (first && !tabHidden()) void ask(clubId, PRESENCE_RECHECK_MS);
  const owner = watch;
  return () => {
    if (!owner.listeners.delete(listener)) return;
    if (owner.listeners.size > 0) return;
    if (owner.timer !== null) clearInterval(owner.timer);
    if (owner.fastTimer !== null) clearInterval(owner.fastTimer);
    owner.fastTimer = null;
    if (clubs.get(clubId) === owner) clubs.delete(clubId);
    if (clubs.size === 0) {
      closeChannel();
      if (visibilityBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}

/**
 * Where this club's members are, from the same shared answer the seats come
 * in: no request of its own. The listener is called when the answer changes.
 */
export function watchClubMemberLocations(
  clubId: string,
  listener: (locations: MemberLocations, showLocations: boolean) => void
): () => void {
  let said: MemberLocations | null = null;
  let shown: boolean | null = null;
  return watchClubLiveSeats(clubId, (_answer, _seats, extras) => {
    if (said === extras.locations && shown === extras.showLocations) return;
    said = extras.locations;
    shown = extras.showLocations;
    listener(extras.locations, extras.showLocations);
  });
}

/**
 * The quarter-minute clock (2026-12-31): while `on`, a watched club is re-read
 * every LIVE_FAST_REFRESH_MS in a visible tab, one request a time, and another
 * tab's answer that young stands in for it. The page turns it on only while a
 * seated card is on screen. The minute clock is untouched.
 */
export function setClubLiveFastRefresh(clubId: string, on: boolean): void {
  const watch = clubs.get(clubId);
  if (!watch) return;
  if (!on) {
    if (watch.fastTimer !== null) clearInterval(watch.fastTimer);
    watch.fastTimer = null;
    return;
  }
  if (watch.fastTimer !== null) return;
  watch.fastTimer = setInterval(() => {
    if (!tabHidden()) void ask(clubId, LIVE_FAST_REFRESH_MS);
  }, LIVE_FAST_REFRESH_MS);
}

function closeChannel(): void {
  channel?.close();
  channel = null;
  heard.clear();
}

/** Ask again now (a roster read just happened; a seat signal arrived). */
export function recheckClubLiveSeats(clubId: string): void {
  if (clubs.has(clubId) && !tabHidden()) void ask(clubId, null);
}

/** Test seam: drop every watch. */
export function resetClubLiveSeatsForTests(): void {
  for (const watch of clubs.values()) {
    if (watch.timer !== null) clearInterval(watch.timer);
    if (watch.fastTimer !== null) clearInterval(watch.fastTimer);
  }
  clubs.clear();
  closeChannel();
  combinedMissingUntil = 0;
  if (visibilityBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  visibilityBound = false;
}

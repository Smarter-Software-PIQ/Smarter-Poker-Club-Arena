/**
 * WHERE AN ONLINE MEMBER IS (Dan, 2026-12-31)
 *
 * Player Management: "for the guys that are just online ... where they are
 * at, like what World Hub page are they on or what they are looking at".
 *
 * The signed-in account says which page it is showing, through
 * fn_report_presence_location(area, page). The area is one of a fixed list
 * and the page is a short plain label chosen here from the route, so nothing
 * a player typed and no address is ever sent, stored or shown. It rides the
 * presence heartbeat: said again when the page changes, and otherwise at
 * most once every LOCATION_RESEND_MS. A device with Messenger Active Status
 * off beats offline (src/lib/presenceHeartbeat.ts) and says nothing here.
 *
 * Who may read it is decided by the reader, ca_club_roster_live: the club's
 * owner of record the whole club, everyone else their own downline.
 *
 * SECOND VERSION (same day). The first let every visible window report, and a
 * World Hub page opened inside the "+" tab (HubFrame, a same-origin frame) was
 * said by BOTH the arena around it ("Poker Table") and the hub page inside
 * it, so the strip flipped between two pages. Now:
 *
 *  - only the window the person is looking at reports. Which one that is
 *    lives in localStorage under FOCUS_KEY, shared with the World Hub on the
 *    same origin and written exactly as the World Hub writes it
 *    (Smarter-Poker-World-Hub src/lib/presenceLocation.mjs);
 *  - the arena says nothing while a hub page fills the active tab: the page
 *    in the frame is a window of its own and says where it is;
 *  - a table is said with its id, as "Poker Table" when this account holds a
 *    seat there and "Watching A Table" when it does not. The table page says
 *    which (setPresenceScene); nothing is guessed from the address;
 *  - no input for IDLE_AFTER_MS is said as idle, and going idle or coming
 *    back is said promptly.
 */
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';
import { activeStatusEnabled } from './presenceHeartbeat';

export const PRESENCE_AREA = 'Club Arena';
export const LOCATION_RESEND_MS = 110_000;

/** No pointer, key, touch or scroll for this long reads as idle. */
export const IDLE_AFTER_MS = 180_000;

/**
 * Which window of this browser reports: `{ id: <random per-window id>, at:
 * <ms epoch> }`. The same key, value and rules as the World Hub.
 */
export const FOCUS_KEY = 'sp-presence-location-focus';
export const FOCUS_STALE_MS = 300_000;
/** A gesture refreshes this window's own claim when it is older than this. */
export const FOCUS_REFRESH_MS = 60_000;

/** This window's id in the focus record: one per document, for its whole life. */
export const PRESENCE_WINDOW_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export const SEATED_PAGE = 'Poker Table';
export const WATCHING_PAGE = 'Watching A Table';

/** First match wins; the club routes come before the general ones. */
const PAGES: readonly (readonly [RegExp, string])[] = [
  [/^\/(table|lightning)\//, 'Poker Table'],
  [/^\/play(\/|$)/, 'Poker Table'],
  [/^\/clubs\/[^/]+\/members/, 'Player Management'],
  [/^\/clubs\/[^/]+\/(cashier|financials|finance)/, 'Cashier'],
  [/^\/clubs\/[^/]+\/data/, 'Club Data'],
  [/^\/clubs\/[^/]+\/dashboard/, 'Club Dashboard'],
  [/^\/clubs\/[^/]+\/(operations|control|table-management|create-table)/, 'Club Operations'],
  [/^\/clubs\/[^/]+\/settings/, 'Club Settings'],
  [/^\/clubs\/[^/]+\/tournaments/, 'Tournament Lobby'],
  [/^\/clubs\/[^/]+\/(wheel|plinko|mines|crash|crossing|diamond-games)/, 'Diamond Games'],
  [/^\/clubs\/[^/]+\/earn-diamonds/, 'Earn Diamonds'],
  [/^\/clubs\/[^/]+\/(promotions|promo-vault|jackpot)/, 'Promotions'],
  [/^\/clubs\/[^/]+\/(messages|announcements)/, 'Messages'],
  [/^\/clubs\/[^/]+\/(reports|hand-review|disputes|anti-cheat)/, 'Reports'],
  [/^\/clubs\/[^/]+\/(agents|agent-dashboard|settlement)/, 'Agent Desk'],
  [/^\/clubs\/[^/]+\/rules/, 'Club Rules'],
  [/^\/clubs\/[^/]+(\/lobby)?\/?$/, 'Club Lobby'],
  [/^\/(tournament-lobby|tournaments|tournament-results|xmtt)(\/|$)/, 'Tournament Lobby'],
  [/^\/(stats|smarter-hud|analytics)(\/|$)/, 'Stats'],
  [/^\/(hand-history|hands|history|session-history|player-sessions|replay)(\/|$)/, 'Hand History'],
  [/^\/leaderboard(\/|$)/, 'Leaderboard'],
  [/^\/vip(\/|$)/, 'VIP'],
  [/^\/(rewards|bonuses|achievements|challenges|bankroll-challenge|rakeback)(\/|$)/, 'Rewards'],
  [/^\/promotions(\/|$)/, 'Promotions'],
  [/^\/(wallet|transactions|cashier)(\/|$)/, 'Wallet'],
  [/^\/marketplace(\/|$)/, 'Marketplace'],
  [/^\/(messages|notifications|notification-center)(\/|$)/, 'Messages'],
  [/^\/(friends|community|invite|search|players)(\/|$)/, 'Friends'],
  [/^\/profile(\/|$)/, 'Profile'],
  [/^\/settings(\/|$)/, 'Settings'],
  [/^\/(unions|union-dashboard|union-games)(\/|$)/, 'Union'],
  [/^\/(agent-dashboard|agent-management|agent-portal)(\/|$)/, 'Agent Desk'],
  [/^\/(help|legal)(\/|$)/, 'Help'],
];

/** The plain label of an arena route, e.g. "/clubs/x/cashier" is "Cashier". */
export function arenaPageLabel(pathname: string): string {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  for (const [pattern, label] of PAGES) if (pattern.test(path)) return label;
  return 'Lobby';
}

/** What the table pages know that the address does not. */
export type PresenceScene =
  | { kind: 'hub' }
  | { kind: 'table'; tableId: string | null; seated: boolean };

const scenes = new Map<string, PresenceScene>();
const sceneListeners = new Set<() => void>();

/**
 * The page that owns the active tab says what it is showing: a World Hub
 * frame, or a table and whether this account is seated at it. `null` when it
 * stops being the active tab or unmounts. `owner` is any stable key of the
 * caller; the newest scene said wins.
 */
export function setPresenceScene(owner: string, scene: PresenceScene | null): void {
  const before = scenes.get(owner);
  if (scene === null) {
    if (!scenes.delete(owner)) return;
  } else {
    if (
      before &&
      before.kind === scene.kind &&
      (scene.kind === 'hub' ||
        (before.kind === 'table' &&
          before.tableId === scene.tableId &&
          before.seated === scene.seated))
    )
      return;
    // Re-inserted last: the newest scene said is the one in front.
    scenes.delete(owner);
    scenes.set(owner, scene);
  }
  for (const listener of [...sceneListeners]) listener();
}

/** The scene in front, or null when no page has said one. */
export function currentPresenceScene(): PresenceScene | null {
  let last: PresenceScene | null = null;
  for (const scene of scenes.values()) last = scene;
  return last;
}

export function onPresenceSceneChange(listener: () => void): () => void {
  sceneListeners.add(listener);
  return () => sceneListeners.delete(listener);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ArenaLocation {
  page: string;
  tableId: string | null;
}

/**
 * What the arena says for a route and scene, or null when it must say
 * nothing: a hub page fills the active tab and reports itself.
 */
export function arenaLocation(pathname: string, scene: PresenceScene | null): ArenaLocation | null {
  const page = arenaPageLabel(pathname);
  if (page !== SEATED_PAGE) return { page, tableId: null };
  if (scene?.kind === 'hub') return null;
  if (scene?.kind === 'table') {
    return {
      page: scene.seated ? SEATED_PAGE : WATCHING_PAGE,
      tableId: scene.tableId && UUID.test(scene.tableId) ? scene.tableId.toLowerCase() : null,
    };
  }
  return { page, tableId: null };
}

/** True once there has been no input for IDLE_AFTER_MS. */
export function isIdle(lastInputAt: number, now: number, idleAfterMs = IDLE_AFTER_MS): boolean {
  return Number.isFinite(lastInputAt) && Number.isFinite(now) && now - lastInputAt >= idleAfterMs;
}

export interface FocusRecord {
  id: string;
  at: number;
}
type FocusStorage = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** The stored focus record, or null when there is none that can be read. */
export function readFocus(storage: FocusStorage): FocusRecord | null {
  try {
    const record = JSON.parse(storage?.getItem(FOCUS_KEY) || 'null') as FocusRecord | null;
    if (record && typeof record.id === 'string' && Number.isFinite(record.at))
      return { id: record.id, at: record.at };
  } catch {
    // Blocked or damaged storage reads as no record.
  }
  return null;
}

/** This window says it is the one being looked at. `at` 0 gives the claim up. */
export function writeFocus(storage: FocusStorage, windowId: string, at: number): boolean {
  try {
    if (!storage) return false;
    storage.setItem(FOCUS_KEY, JSON.stringify({ id: windowId, at }));
    return true;
  } catch {
    return false;
  }
}

/**
 * May this window report? Yes when the record is its own or older than
 * FOCUS_STALE_MS. No record at all (a first visit, storage blocked) is also
 * yes: one window must never be silenced by a browser that keeps nothing.
 */
export function windowMayReport(
  record: FocusRecord | null,
  windowId: string,
  now: number
): boolean {
  if (!record) return true;
  if (record.id === windowId) return true;
  return now - record.at > FOCUS_STALE_MS;
}

/**
 * Does a gesture in this window take or refresh the claim? A scroll never
 * does: a page can scroll by itself. Otherwise yes when the record is not
 * this window's, or is this window's and older than FOCUS_REFRESH_MS.
 */
export function gestureClaims(
  eventType: string,
  record: FocusRecord | null,
  windowId: string,
  now: number
): boolean {
  if (eventType === 'scroll') return false;
  if (!record || record.id !== windowId) return true;
  return now - record.at > FOCUS_REFRESH_MS;
}

interface Sent {
  userId: string;
  page: string;
  tableId: string | null;
  idle: boolean;
  at: number;
}
let lastSent: Sent | null = null;
/** The database answered "function not found" to the longer call this session. */
let shortFormOnly = false;

export interface ReportOptions {
  idle?: boolean;
  /** False when another window holds the claim; this one then says nothing. */
  mayReport?: boolean;
}

/**
 * Say where this account is, unless it said the same thing a moment ago.
 * Resolves true when a report was sent and landed. The table and idle
 * arguments are sent only when they say something, so the two-argument writer
 * production had first keeps working; if the database still answers "function
 * not found", the report is said once more with the area and page alone and
 * this session keeps to that short form.
 */
export async function reportPresenceLocation(
  userId: string,
  pathname: string,
  options: ReportOptions = {}
): Promise<boolean> {
  if (!userId || !activeStatusEnabled() || options.mayReport === false) return false;
  const place = arenaLocation(pathname, currentPresenceScene());
  if (!place) return false;
  const idle = options.idle === true;
  const now = Date.now();
  if (
    lastSent &&
    lastSent.userId === userId &&
    lastSent.page === place.page &&
    lastSent.tableId === place.tableId &&
    lastSent.idle === idle &&
    now - lastSent.at < LOCATION_RESEND_MS
  )
    return false;
  const previous = lastSent;
  lastSent = { userId, page: place.page, tableId: place.tableId, idle, at: now };
  try {
    const short = { p_area: PRESENCE_AREA, p_page: place.page };
    const args: Record<string, unknown> = { ...short };
    if (!shortFormOnly) {
      if (place.tableId) args.p_table_id = place.tableId;
      if (idle) args.p_idle = true;
    }
    let { error } = await supabase.rpc('fn_report_presence_location', args);
    if (error && Object.keys(args).length > 2 && error.code === 'PGRST202') {
      shortFormOnly = true;
      ({ error } = await supabase.rpc('fn_report_presence_location', short));
    }
    if (error) throw error;
    return true;
  } catch (cause) {
    // Decorative: a missed report only leaves the member reading "Online".
    lastSent = previous;
    reportError(cause, 'presenceLocation.report');
    return false;
  }
}

/** Test seam. */
export function resetPresenceLocationForTests(): void {
  lastSent = null;
  shortFormOnly = false;
  scenes.clear();
  sceneListeners.clear();
}

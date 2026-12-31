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
 * Who may read it is decided by the reader, ca_club_online_locations: the
 * club's owner of record the whole club, everyone else their own downline.
 */
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';
import { activeStatusEnabled } from './presenceHeartbeat';

export const PRESENCE_AREA = 'Club Arena';
export const LOCATION_RESEND_MS = 110_000;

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

let lastSent: { userId: string; page: string; at: number } | null = null;

/** Say where this account is, unless it said the same thing a moment ago. */
export async function reportPresenceLocation(userId: string, pathname: string): Promise<void> {
  if (!activeStatusEnabled()) return;
  const page = arenaPageLabel(pathname);
  const now = Date.now();
  if (
    lastSent &&
    lastSent.userId === userId &&
    lastSent.page === page &&
    now - lastSent.at < LOCATION_RESEND_MS
  )
    return;
  const previous = lastSent;
  lastSent = { userId, page, at: now };
  try {
    const { error } = await supabase.rpc('fn_report_presence_location', {
      p_area: PRESENCE_AREA,
      p_page: page,
    });
    if (error) throw error;
  } catch (cause) {
    // Decorative: a missed report only leaves the member reading "Online".
    lastSent = previous;
    reportError(cause, 'presenceLocation.report');
  }
}

/** Test seam. */
export function resetPresenceLocationForTests(): void {
  lastSent = null;
}

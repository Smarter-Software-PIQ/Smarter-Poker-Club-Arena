/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TABLE INVITE SERVICE - In-App Friend & Clubmate Table Invitations
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Loads who a player can bring to a game, sends the invites through the server
 * (public.fn_send_game_invites for a group, public.fn_send_game_invite for the
 * profile page's one friend), enforces self-invite / invalid-target /
 * duplicate-cooldown guards, and looks up the player's active seated table for
 * one-tap friend invites from ProfilePage.
 */

import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { resolveVipStatus, type VipColumns } from '../utils/vipStatus';
import type { VipTier } from '../components/avatars/PlayerAvatar';
import { normalizeInviteCode, normalizeInviteToken, normalizeUuid } from '../lib/inviteCode';
import { resolveClubUUIDStrict } from '../utils/clubIdResolver';

export type TableInviteKind = 'cash' | 'tournament' | 'lightning';
export type InvitableContactSource = 'upline' | 'downline' | 'friend' | 'clubmate';

export interface InvitableContact {
  userId: string;
  displayName: string;
  username: string;
  avatarUrl?: string;
  level?: number;
  vipTier?: VipTier;
  source: InvitableContactSource;
  /** Steps up or down the line: 1 is the direct agent or player. */
  depth?: number;
  /** Online when the list was read (fn_profile_presence, server side). */
  online?: boolean;
  /** When this viewer last invited them to any game, in epoch ms. */
  lastInvitedAtMs?: number;
  /** In this game already, or invited to it by this viewer: opened or not yet. */
  here?: 'playing' | 'seen' | 'sent';
}

/** The game an invite names, as the server reads it. */
export interface InviteGame {
  kind: TableInviteKind;
  tableId?: string | null;
  tournamentId?: string | null;
  clusterId?: string | null;
  /** A seat-hold token: the invite names that table, not the event. */
  inviteToken?: string | null;
}

export interface SendTableInviteParams {
  recipientUserId: string;
  senderUserId: string;
  /** The picker's own label. The notification's wording is built by the server. */
  senderName: string;
  kind: TableInviteKind;
  tableId?: string | null;
  tournamentId?: string | null;
  clusterId?: string | null;
  /** The picker's own label. The notification names the game from its row. */
  tableName: string;
  inviteCode?: string | null;
  inviteToken?: string | null;
}

export type SendTableInviteFailureReason =
  | 'self'
  | 'cooldown'
  | 'invalid_target'
  | 'not_allowed'
  | 'not_a_member'
  | 'already_playing'
  | 'rate_limited'
  | 'insert_failed';

export type SendTableInviteResult =
  | { ok: true; actionUrl: string; cooldownMs: number }
  | { ok: false; reason: SendTableInviteFailureReason; message: string; retryAfterMs?: number };

export interface ActiveTableInviteTarget {
  kind: TableInviteKind;
  tableId: string;
  tableName: string;
  clubId?: string | null;
  clusterId?: string | null;
  tournamentId?: string | null;
}

export const TABLE_INVITE_COOLDOWN_MS = 60_000;
const TERMINAL_TABLE_STATUSES = new Set(['closed', 'completed', 'cancelled', 'canceled']);

/** Per-(recipient, targetKey) cooldown expiry timestamps in epoch ms. */
const inviteCooldowns = new Map<string, number>();

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function ringTier(row: VipColumns | null | undefined): VipTier | undefined {
  const status = resolveVipStatus(row);
  if (status === 'lifetime') return 'diamond';
  if (status === 'vip') return 'gold';
  return undefined;
}

/**
 * Deterministic target key used for duplicate-invite cooldown enforcement.
 * Returns null when the params lack a valid destination ID for the kind.
 */
export function buildTableInviteTargetKey(
  params: Pick<SendTableInviteParams, 'kind' | 'tableId' | 'tournamentId' | 'clusterId'>
): string | null {
  const tableId = cleanText(params.tableId);
  const tournamentId = cleanText(params.tournamentId);
  const clusterId = cleanText(params.clusterId);

  if (params.kind === 'lightning') {
    if (clusterId) return `lightning:${clusterId}`;
    if (tableId) return `lightning:table:${tableId}`;
    return null;
  }

  if (params.kind === 'tournament') {
    if (tableId) return `tournament:table:${tableId}`;
    if (tournamentId) return `tournament:${tournamentId}`;
    return null;
  }

  if (tableId) return `cash:${tableId}`;
  return null;
}

function cooldownKeyOf(recipientUserId: string, targetKey: string): string {
  return `${recipientUserId}::${targetKey}`;
}

/** Remaining cooldown milliseconds for a recipient + target pair, or 0 if ready. */
export function getTableInviteCooldownRemainingMs(
  recipientUserId: string,
  targetKey: string | null,
  now = Date.now()
): number {
  const recipient = cleanText(recipientUserId);
  if (!recipient || !targetKey) return 0;
  const key = cooldownKeyOf(recipient, targetKey);
  const expiresAt = inviteCooldowns.get(key);
  if (!expiresAt) return 0;
  if (expiresAt <= now) {
    inviteCooldowns.delete(key);
    return 0;
  }
  return expiresAt - now;
}

/** Test & session helper to clear in-memory invite cooldowns. */
export function resetTableInviteCooldowns(): void {
  inviteCooldowns.clear();
}

function pruneExpiredCooldowns(now: number): void {
  if (inviteCooldowns.size <= 200) return;
  for (const [key, expiresAt] of inviteCooldowns) {
    if (expiresAt <= now) inviteCooldowns.delete(key);
  }
}

/** Upline first, then downline, friends and the rest of the club. */
const SOURCE_RANK: Record<InvitableContactSource, number> = {
  upline: 0,
  downline: 1,
  friend: 2,
  clubmate: 3,
};

export function compareInvitableSource(
  a: Pick<InvitableContact, 'source'>,
  b: Pick<InvitableContact, 'source'>
): number {
  return SOURCE_RANK[a.source] - SOURCE_RANK[b.source];
}

const SOURCES = new Set<string>(['upline', 'downline', 'friend', 'clubmate']);

function invitedGameArgs(game: InviteGame) {
  return {
    p_kind: game.kind,
    p_table_id: normalizeUuid(game.tableId),
    p_tournament_id: normalizeUuid(game.tournamentId),
    p_cluster_id: normalizeUuid(game.clusterId),
  };
}

/**
 * SHARE WITH PLAYER (Dan 2027-01-01): "IT SHOULD ALSO BE A 'SHARE WITH PLAYER'
 * WHERE YOU CAN SHARE WITH A UPLINE OR DOWNLINE."
 *
 * Who the viewer can bring to this game, in one server read
 * (public.fn_game_invite_contacts): the whole upline and downline in the club
 * the surface is inside, friends and clubmates the game is open to, who is
 * online, who was invited before and who is in the game already. It works for
 * cash, Lightning and every tournament. A failed read throws, so the popup says
 * it could not load instead of showing an empty list.
 */
export async function fetchInvitableContacts(
  game: InviteGame,
  clubId?: string | null,
  /** Looks through everybody by arena name, for a list that came back cut. */
  search?: string
): Promise<{ contacts: InvitableContact[]; more: boolean }> {
  // A lobby names its club by slug or number; the line is read by the club's id.
  const givenClubId = cleanText(clubId);
  const clubUuid = givenClubId
    ? (normalizeUuid(givenClubId) ?? normalizeUuid(await resolveClubUUIDStrict(givenClubId)))
    : null;
  const { data, error } = await supabase.rpc('fn_game_invite_contacts', {
    ...invitedGameArgs(game),
    p_club_id: clubUuid,
    p_held: Boolean(normalizeInviteToken(game.inviteToken)),
    p_search: cleanText(search) || null,
  });
  if (error) {
    reportError(error, 'TableInviteService.fetchInvitableContacts');
    throw error;
  }
  const answer = (data && typeof data === 'object' ? data : {}) as {
    ok?: boolean;
    reason?: string;
    contacts?: unknown;
    more?: unknown;
  };
  if (answer.ok !== true || !Array.isArray(answer.contacts)) {
    throw new GameInviteRefused(answer.reason);
  }
  const contacts = answer.contacts.flatMap((raw: unknown): InvitableContact[] => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const id = cleanText(row.id);
    if (!id) return [];
    const source = cleanText(row.source);
    const lastInvitedAtMs = Date.parse(cleanText(row.last_invited_at));
    const here = cleanText(row.here);
    return [
      {
        userId: id,
        displayName: playerDisplayName(row),
        username: cleanText(row.username),
        avatarUrl: cleanText(row.avatar_url) || undefined,
        level: typeof row.level === 'number' ? row.level : 1,
        vipTier: ringTier(row as VipColumns),
        source: (SOURCES.has(source) ? source : 'clubmate') as InvitableContactSource,
        depth: typeof row.depth === 'number' ? row.depth : undefined,
        online: row.online === true,
        lastInvitedAtMs: Number.isFinite(lastInvitedAtMs) ? lastInvitedAtMs : undefined,
        here: here === 'playing' || here === 'seen' || here === 'sent' ? here : undefined,
      },
    ];
  });
  return { contacts, more: answer.more === true };
}

/** The server answered, and the answer was no. */
export class GameInviteRefused extends Error {
  constructor(readonly reason: string | undefined) {
    super(`game invite refused: ${reason ?? 'unreadable'}`);
  }
}

export const GAME_NOT_OPEN_FOR_INVITES = 'This Game Is No Longer Open For Invites.';
const TOO_MANY_INVITES = 'Too Many Invites Sent. Try Again In A Few Minutes.';
const COULD_NOT_SEND = 'Could Not Send Invite Right Now. Please Try Again.';

/** Most players one tap may invite; the server refuses a larger group whole. */
export const MAX_INVITES_PER_TAP = 100;

export type GameInviteStatus =
  | 'sent'
  | 'already_sent'
  | 'already_playing'
  | 'not_a_member'
  | 'not_allowed'
  | 'self'
  | 'rate_limited'
  | 'recipient_busy'
  | 'not_delivered';

export type GameInvitesResult =
  | {
      ok: true;
      sent: number;
      /** Of those sent: neither online nor on a device with alerts on. */
      seenLater: number;
      statuses: Map<string, GameInviteStatus>;
    }
  | { ok: false; message: string };

/**
 * One tap, one game, up to a hundred players. The server answers for each one
 * (public.fn_send_game_invites), so nothing is ever reported as sent that was
 * not delivered to that player's inbox.
 */
export async function sendGameInvites(
  game: InviteGame & { inviteCode?: string | null },
  recipientIds: readonly string[]
): Promise<GameInvitesResult> {
  const ids = [...new Set(recipientIds.map(cleanText).filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: 'Choose At Least One Player.' };
  const { data, error } = await supabase.rpc('fn_send_game_invites', {
    p_recipient_ids: ids.slice(0, MAX_INVITES_PER_TAP),
    ...invitedGameArgs(game),
    p_invite_code: normalizeInviteCode(game.inviteCode),
    p_invite_token: normalizeInviteToken(game.inviteToken),
  });
  if (error) {
    reportError(error, 'TableInviteService.sendGameInvites');
    return { ok: false, message: COULD_NOT_SEND };
  }
  const answer = (data && typeof data === 'object' ? data : {}) as {
    ok?: boolean;
    reason?: string;
    sent?: number;
    seen_later?: number;
    results?: { user_id?: string; status?: GameInviteStatus }[];
  };
  if (answer.ok !== true || !Array.isArray(answer.results)) {
    if (answer.reason === 'not_found' || answer.reason === 'invalid_target') {
      return { ok: false, message: GAME_NOT_OPEN_FOR_INVITES };
    }
    reportError(
      new Error(`fn_send_game_invites answered ${String(answer.reason ?? 'unreadable')}`),
      'TableInviteService.sendGameInvites.refused'
    );
    return { ok: false, message: COULD_NOT_SEND };
  }
  return {
    ok: true,
    sent: Number(answer.sent) || 0,
    seenLater: Number(answer.seen_later) || 0,
    statuses: new Map(
      answer.results.flatMap((r) => (r.user_id && r.status ? [[r.user_id, r.status]] : []))
    ),
  };
}

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'Player' : 'Players'}`;

/**
 * What one tap did, in plain words, and whether any of it is bad news. Every
 * outcome the server can give has a sentence: a tap is never answered by
 * silence.
 */
export function describeGameInvites(
  result: GameInvitesResult,
  /** The player's name when exactly one was invited. */
  onlyName?: string,
  /** True where a link to this game can be shared from the same popup. */
  canShareLink = false
): { tone: 'good' | 'bad'; text: string } {
  if (!result.ok) return { tone: 'bad', text: result.message };
  const count = (...wanted: GameInviteStatus[]) =>
    [...result.statuses.values()].filter((status) => wanted.includes(status)).length;
  const one = result.statuses.size === 1;
  const lines: string[] = [];
  if (result.sent > 0) {
    lines.push(`Invite Sent To ${one && onlyName ? onlyName : people(result.sent)}.`);
  }
  if (result.seenLater > 0) {
    lines.push(
      `${one ? 'They Are' : result.seenLater === 1 ? '1 Of Them Is' : `${result.seenLater.toLocaleString()} Of Them Are`} Away With Alerts Off And May Not See It In Time.${
        canShareLink ? ' Share The Link To Reach Them Now.' : ''
      }`
    );
  }
  const say = (n: number, single: string, many: string) => {
    if (n > 0) lines.push(one ? single : `${people(n)} ${many}`);
  };
  say(count('already_sent'), 'Invite Already Sent Recently.', 'Already Had This Invite.');
  say(
    count('already_playing'),
    'They Are Already In This Game.',
    `${count('already_playing') === 1 ? 'Is' : 'Are'} Already In This Game.`
  );
  say(
    count('not_a_member', 'not_allowed', 'self'),
    'Only Members Of This Club Can Be Invited To Its Games.',
    'Cannot Be Invited To This Game.'
  );
  say(
    count('recipient_busy'),
    'They Have Had A Lot Of Invites. Try Again In A Few Minutes.',
    'Had A Lot Of Invites Already. Try Them Again In A Few Minutes.'
  );
  if (count('rate_limited') > 0) lines.push(TOO_MANY_INVITES);
  say(count('not_delivered'), COULD_NOT_SEND, 'Could Not Be Reached. Please Try Again.');
  return { tone: result.sent > 0 ? 'good' : 'bad', text: lines.join(' ') || COULD_NOT_SEND };
}

/** What public.fn_send_game_invite answers (20261123013356). */
interface SendGameInviteAnswer {
  ok?: boolean;
  duplicate?: boolean;
  reason?: string;
  path?: string;
  retry_after_seconds?: number;
}

/**
 * Sends one `table_invite` notification to `recipientUserId`, through the
 * server.
 *
 * THE BROWSER NEVER WRITES ANOTHER PLAYER'S INBOX (2026-11-22). This used to
 * insert the friend's notification row itself. Production refuses that write
 * (the browser holds SELECT and UPDATE on notifications and no INSERT policy
 * admits it: World Hub migrations 20261020170027 and 20261020171316), so every
 * in-app invite answered "Could Not Send Invite" and nobody received one. And
 * where a wide INSERT policy did exist it let any account write any notice to
 * anyone. public.fn_send_game_invite is the one door: it checks the invited
 * player already plays in the game's club, that the sender can see the game,
 * names the game the way the share door does (a tournament as its tournament,
 * a Heads Up hold as its table and token), builds the title, sentence and
 * link itself, answers a repeat inside a minute with the first invite and
 * allows 30 a sender in ten minutes.
 *
 * The guards below run first so an impossible tap never reaches the network,
 * and success is reported only when the server says it delivered.
 */
export async function sendInAppTableInvite(
  params: SendTableInviteParams
): Promise<SendTableInviteResult> {
  const recipientUserId = cleanText(params.recipientUserId);
  const senderUserId = cleanText(params.senderUserId);

  if (!recipientUserId || !senderUserId) {
    return {
      ok: false,
      reason: 'invalid_target',
      message: 'Invalid Invite Recipient Or Sender.',
    };
  }

  if (recipientUserId === senderUserId) {
    return {
      ok: false,
      reason: 'self',
      message: 'You Cannot Invite Yourself To A Table.',
    };
  }

  const targetKey = buildTableInviteTargetKey(params);
  const recipientId = normalizeUuid(recipientUserId);
  const tableId = normalizeUuid(params.tableId);
  const tournamentId = normalizeUuid(params.tournamentId);
  const clusterId = normalizeUuid(params.clusterId);
  const namesAGame =
    params.kind === 'lightning'
      ? Boolean(clusterId)
      : params.kind === 'tournament'
        ? Boolean(tournamentId || tableId)
        : Boolean(tableId);
  if (!targetKey || !recipientId || !namesAGame) {
    return {
      ok: false,
      reason: 'invalid_target',
      message: 'No Active Table Target Available For Invite.',
    };
  }

  const now = Date.now();
  const remaining = getTableInviteCooldownRemainingMs(recipientUserId, targetKey, now);
  if (remaining > 0) {
    return {
      ok: false,
      reason: 'cooldown',
      message: 'Invite Already Sent Recently.',
      retryAfterMs: remaining,
    };
  }

  const { data, error } = await supabase.rpc('fn_send_game_invite', {
    p_recipient_id: recipientId,
    p_kind: params.kind,
    p_table_id: tableId,
    p_tournament_id: tournamentId,
    p_cluster_id: clusterId,
    p_invite_code: normalizeInviteCode(params.inviteCode),
    p_invite_token: normalizeInviteToken(params.inviteToken),
  });

  if (error) {
    reportError(error, 'TableInviteService.sendInAppTableInvite');
    return {
      ok: false,
      reason: 'insert_failed',
      message: 'Could Not Send Invite Right Now. Please Try Again.',
    };
  }

  const answer = (data && typeof data === 'object' ? data : {}) as SendGameInviteAnswer;
  if (answer.ok === true && typeof answer.path === 'string' && answer.path.startsWith('/')) {
    pruneExpiredCooldowns(now);
    inviteCooldowns.set(cooldownKeyOf(recipientUserId, targetKey), now + TABLE_INVITE_COOLDOWN_MS);
    return { ok: true, actionUrl: answer.path, cooldownMs: TABLE_INVITE_COOLDOWN_MS };
  }

  const retryAfterMs =
    typeof answer.retry_after_seconds === 'number' && answer.retry_after_seconds > 0
      ? answer.retry_after_seconds * 1000
      : undefined;
  switch (answer.reason) {
    case 'self':
      return { ok: false, reason: 'self', message: 'You Cannot Invite Yourself To A Table.' };
    case 'not_allowed':
      return {
        ok: false,
        reason: 'not_allowed',
        message: 'Only Friends And Clubmates Can Be Invited To This Game.',
      };
    case 'not_a_member':
      return {
        ok: false,
        reason: 'not_a_member',
        message: 'Only Members Of This Club Can Be Invited To Its Games.',
      };
    case 'already_playing':
      return {
        ok: false,
        reason: 'already_playing',
        message: 'They Are Already In This Game.',
      };
    case 'recipient_busy':
      return {
        ok: false,
        reason: 'rate_limited',
        message: 'They Have Had A Lot Of Invites. Try Again In A Few Minutes.',
        ...(retryAfterMs ? { retryAfterMs } : {}),
      };
    case 'rate_limited':
      return {
        ok: false,
        reason: 'rate_limited',
        message: TOO_MANY_INVITES,
        ...(retryAfterMs ? { retryAfterMs } : {}),
      };
    case 'not_found':
    case 'invalid_target':
      return {
        ok: false,
        reason: 'invalid_target',
        message: GAME_NOT_OPEN_FOR_INVITES,
      };
    default:
      // sign_in_required, not_delivered or an answer this client cannot read:
      // never reported as sent.
      reportError(
        new Error(`fn_send_game_invite answered ${String(answer.reason ?? 'unreadable')}`),
        'TableInviteService.sendInAppTableInvite.refused'
      );
      return {
        ok: false,
        reason: 'insert_failed',
        message: 'Could Not Send Invite Right Now. Please Try Again.',
      };
  }
}

/**
 * Looks up the user's most recent active seat (`table_seats.left_at IS NULL`)
 * joined with its live `tables` row so surfaces like ProfilePage can send an
 * in-app table invite when the player is currently seated.
 */
export async function fetchUserActiveTableTarget(
  userId: string
): Promise<ActiveTableInviteTarget | null> {
  const cleanUserId = cleanText(userId);
  if (!cleanUserId) return null;

  const { data: seatRows, error } = await supabase
    .from('table_seats')
    .select(
      'table_id, joined_at, tables!table_seats_table_id_fkey(id, name, club_id, cluster_id, tournament_id, status)'
    )
    .eq('user_id', cleanUserId)
    .is('left_at', null)
    .order('joined_at', { ascending: false })
    .limit(5);

  if (error) {
    reportError(error, 'TableInviteService.fetchUserActiveTableTarget');
    return null;
  }

  if (!Array.isArray(seatRows) || seatRows.length === 0) return null;

  for (const row of seatRows) {
    const rawTable = (row as { tables?: unknown }).tables;
    const tableObj = (Array.isArray(rawTable) ? rawTable[0] : rawTable) as {
      id?: unknown;
      name?: unknown;
      club_id?: unknown;
      cluster_id?: unknown;
      tournament_id?: unknown;
      status?: unknown;
    } | null;

    if (!tableObj) continue;

    const status = cleanText(tableObj.status).toLowerCase();
    if (status && TERMINAL_TABLE_STATUSES.has(status)) continue;

    const tableId = cleanText(tableObj.id) || cleanText((row as { table_id?: unknown }).table_id);
    if (!tableId) continue;

    const tournamentId = cleanText(tableObj.tournament_id) || null;
    const clusterId = cleanText(tableObj.cluster_id) || null;
    const clubId = cleanText(tableObj.club_id) || null;
    const tableName = cleanText(tableObj.name) || 'Active Table';
    const kind: TableInviteKind = tournamentId ? 'tournament' : 'cash';

    return {
      kind,
      tableId,
      tableName,
      clubId,
      clusterId,
      tournamentId,
    };
  }

  return null;
}

/** Resolves an arena display name for a single player ID (safe fallback). */
export async function fetchInviteeDisplayName(userId: string): Promise<string> {
  const cleanUserId = cleanText(userId);
  if (!cleanUserId) return 'Friend';

  const { data, error } = await supabase
    .from('ca_listed_profiles')
    .select(`id, ${PLAYER_NAME_COLUMNS}`)
    .eq('id', cleanUserId)
    .maybeSingle();

  if (error) {
    reportError(error, 'TableInviteService.fetchInviteeDisplayName');
    return 'Friend';
  }

  return data ? playerDisplayName(data) : 'Friend';
}

export interface GameInviteResults {
  days: number;
  sent: number;
  seen: number;
  joined: number;
  hands: number;
  players: {
    userId: string;
    name: string;
    sent: number;
    seen: number;
    joined: number;
    hands: number;
  }[];
}

/** What became of this player's own invites in one club. Throws when it cannot be read. */
export async function readGameInviteResults(clubId: string): Promise<GameInviteResults> {
  const clubUuid = normalizeUuid(clubId) ?? normalizeUuid(await resolveClubUUIDStrict(clubId));
  const { data, error } = await supabase.rpc('fn_game_invite_results', { p_club_id: clubUuid });
  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (error || row.ok !== true) {
    const failure = error ?? new Error(`fn_game_invite_results answered ${String(row.reason)}`);
    reportError(failure, 'TableInviteService.readGameInviteResults');
    throw failure;
  }
  const counts = (from: Record<string, unknown>) => ({
    sent: Number(from.sent) || 0,
    seen: Number(from.seen) || 0,
    joined: Number(from.joined) || 0,
    hands: Number(from.hands) || 0,
  });
  return {
    days: Number(row.days) || 30,
    ...counts(row),
    players: (Array.isArray(row.players) ? row.players : []).map((p: Record<string, unknown>) => ({
      userId: cleanText(p.user_id),
      name: cleanText(p.name) || 'Player',
      ...counts(p),
    })),
  };
}

/** Everyone else who was in a game that starts when it fills: nine at most. */
export async function readTablemates(tournamentId: string, userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('tournament_players')
    .select('user_id')
    .eq('tournament_id', tournamentId)
    .limit(10);
  if (error) throw error;
  return [...new Set((data ?? []).map((row) => cleanText(row.user_id)))].filter(
    (id) => id && id !== userId
  );
}

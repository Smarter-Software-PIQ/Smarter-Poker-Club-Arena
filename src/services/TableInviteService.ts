/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TABLE INVITE SERVICE - In-App Friend & Clubmate Table Invitations
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Loads invitable contacts (accepted friends + optional active clubmates),
 * sends one `table_invite` notification per tap through the server
 * (public.fn_send_game_invite), enforces self-invite / invalid-target /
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
const CLUBMATE_FETCH_LIMIT = 60;
/** Ids per profile read: an owner's downline is a whole club, and the ids ride in the URL. */
const PROFILE_READ_CHUNK = 100;
const INACTIVE_MEMBER_STATUSES = new Set(['banned', 'suspended', 'pending', 'rejected', 'left']);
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

/**
 * SHARE WITH PLAYER (Dan 2027-01-01): "IT SHOULD ALSO BE A 'SHARE WITH PLAYER'
 * WHERE YOU CAN SHARE WITH A UPLINE OR DOWNLINE."
 *
 * The viewer's own line in the club they are inside, and only that club. The
 * upline is the agent on their own membership row, or the club owner when they
 * have none. The downline is ca_tournament_my_downline_ids, the reader the
 * tournament Ranking's "Mine Only" already uses: it checks the club belongs to
 * the game and answers nothing for a plain player. A failed read throws, so the
 * picker says it could not load instead of showing an empty line.
 */
async function fetchMyLine(
  userId: string,
  clubId: string,
  tournamentId: string
): Promise<Map<string, InvitableContactSource>> {
  const [downlineRes, membershipRes, clubRes] = await Promise.all([
    supabase.rpc('ca_tournament_my_downline_ids', {
      p_tournament_id: tournamentId,
      p_club_id: clubId,
    }),
    supabase
      .from('club_members')
      .select('agent_id, status')
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .limit(5),
    supabase.from('clubs').select('owner_id').eq('id', clubId).maybeSingle(),
  ]);
  if (downlineRes.error) {
    reportError(downlineRes.error, 'TableInviteService.fetchMyLine.downline');
    throw downlineRes.error;
  }
  if (membershipRes.error) {
    reportError(membershipRes.error, 'TableInviteService.fetchMyLine.upline');
    throw membershipRes.error;
  }
  if (clubRes.error) {
    reportError(clubRes.error, 'TableInviteService.fetchMyLine.owner');
    throw clubRes.error;
  }

  const line = new Map<string, InvitableContactSource>();
  for (const raw of Array.isArray(downlineRes.data) ? downlineRes.data : []) {
    const id = cleanText(raw);
    if (id && id !== userId) line.set(id, 'downline');
  }
  const memberships = (membershipRes.data || []).filter(
    (row) => !INACTIVE_MEMBER_STATUSES.has(cleanText(row.status).toLowerCase())
  );
  if (memberships.length > 0) {
    const agentId = memberships.map((row) => cleanText(row.agent_id)).find(Boolean);
    const uplineId = agentId || cleanText(clubRes.data?.owner_id);
    if (uplineId && uplineId !== userId) line.set(uplineId, 'upline');
  }
  return line;
}

/**
 * A GAME INVITE STAYS INSIDE ITS CLUB (2026-12-31): with a club named, a friend
 * is offered only when the server says that club's games may be brought to him.
 *
 * Loads accepted friends (bidirectional) and optionally active clubmates
 * (deduplicated, preferring 'friend'), hydrated with arena-safe profile fields.
 * Never selects `is_horse` or social-only `profiles.avatar_url`.
 */
export async function fetchInvitableContacts(
  userId: string,
  clubId?: string | null,
  /** With a club named, also offers the viewer's upline and downline in it. */
  tournamentId?: string | null
): Promise<InvitableContact[]> {
  const cleanUserId = cleanText(userId);
  if (!cleanUserId) return [];

  const cleanTournamentId = normalizeUuid(tournamentId);
  // A lobby names its club by slug or number; the line is read by the club's id.
  const givenClubId = cleanText(clubId);
  const cleanClubId =
    givenClubId && cleanTournamentId && !normalizeUuid(givenClubId)
      ? await resolveClubUUIDStrict(givenClubId)
      : givenClubId;

  const [outboundRes, inboundRes, clubRes, reachRes, line] = await Promise.all([
    supabase
      .from('friendships')
      .select('friend_id')
      .eq('user_id', cleanUserId)
      .eq('status', 'accepted'),
    supabase
      .from('friendships')
      .select('user_id')
      .eq('friend_id', cleanUserId)
      .eq('status', 'accepted'),
    cleanClubId
      ? supabase
          .from('club_members')
          .select('user_id, status')
          .eq('club_id', cleanClubId)
          .neq('user_id', cleanUserId)
          .limit(CLUBMATE_FETCH_LIMIT)
      : Promise.resolve({ data: null, error: null }),
    cleanClubId
      ? supabase.rpc('fn_game_invite_friends', { p_club_id: cleanClubId })
      : Promise.resolve({ data: null, error: null }),
    cleanClubId && cleanTournamentId
      ? fetchMyLine(cleanUserId, cleanClubId, cleanTournamentId)
      : Promise.resolve(new Map<string, InvitableContactSource>()),
  ]);

  if (outboundRes.error) {
    reportError(outboundRes.error, 'TableInviteService.fetchInvitableContacts.outbound');
  }
  if (inboundRes.error) {
    reportError(inboundRes.error, 'TableInviteService.fetchInvitableContacts.inbound');
  }
  if (clubRes.error) {
    reportError(clubRes.error, 'TableInviteService.fetchInvitableContacts.clubmates');
  }

  if (reachRes.error) {
    reportError(reachRes.error, 'TableInviteService.fetchInvitableContacts.reach');
  }
  // Unread is nobody: the server would refuse a friend from outside the club.
  const reachable = cleanClubId
    ? new Set(Array.isArray(reachRes.data) ? reachRes.data.map(cleanText) : [])
    : null;

  const sourceByUserId = new Map<string, InvitableContactSource>();

  for (const row of outboundRes.data || []) {
    const id = cleanText((row as { friend_id?: unknown }).friend_id);
    if (id && id !== cleanUserId && (!reachable || reachable.has(id)))
      sourceByUserId.set(id, 'friend');
  }
  for (const row of inboundRes.data || []) {
    const id = cleanText((row as { user_id?: unknown }).user_id);
    if (id && id !== cleanUserId && (!reachable || reachable.has(id)))
      sourceByUserId.set(id, 'friend');
  }
  for (const row of clubRes.data || []) {
    const member = row as { user_id?: unknown; status?: unknown };
    const id = cleanText(member.user_id);
    const status = cleanText(member.status).toLowerCase();
    if (!id || id === cleanUserId) continue;
    if (status && INACTIVE_MEMBER_STATUSES.has(status)) continue;
    if (!sourceByUserId.has(id)) {
      sourceByUserId.set(id, 'clubmate');
    }
  }

  // An upline or a downline who is also a friend is shown as the line.
  for (const [id, source] of line) sourceByUserId.set(id, source);

  const allIds = [...sourceByUserId.keys()];
  if (allIds.length === 0) return [];

  const profileMap = new Map<string, Record<string, unknown>>();
  const chunks: string[][] = [];
  for (let i = 0; i < allIds.length; i += PROFILE_READ_CHUNK) {
    chunks.push(allIds.slice(i, i + PROFILE_READ_CHUNK));
  }
  const profileReads = await Promise.all(
    chunks.map((ids) =>
      supabase
        .from('ca_listed_profiles')
        .select(
          `id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url, level, is_vip, vip_tier, vip_expires_at`
        )
        .in('id', ids)
    )
  );
  for (const { data: profiles, error: profileErr } of profileReads) {
    if (profileErr) {
      reportError(profileErr, 'TableInviteService.fetchInvitableContacts.profiles');
      throw profileErr;
    }
    for (const row of Array.isArray(profiles) ? profiles : []) {
      const id = cleanText((row as { id?: unknown }).id);
      if (id) profileMap.set(id, row as unknown as Record<string, unknown>);
    }
  }

  const contacts: InvitableContact[] = allIds
    .filter((id) => profileMap.has(id))
    .map((id) => {
      const profile = profileMap.get(id);
      return {
        userId: id,
        displayName: playerDisplayName(profile),
        username: cleanText(profile?.username),
        avatarUrl: cleanText(profile?.avatar_url) || undefined,
        level: typeof profile?.level === 'number' ? profile.level : 1,
        vipTier: ringTier(profile as VipColumns | undefined),
        source: sourceByUserId.get(id) ?? 'clubmate',
      };
    });

  contacts.sort((a, b) => {
    if (a.source !== b.source) return compareInvitableSource(a, b);
    return a.displayName.localeCompare(b.displayName);
  });

  return contacts;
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
    case 'rate_limited':
      return {
        ok: false,
        reason: 'rate_limited',
        message: 'Too Many Invites Sent. Try Again In A Few Minutes.',
        ...(retryAfterMs ? { retryAfterMs } : {}),
      };
    case 'not_found':
    case 'invalid_target':
      return {
        ok: false,
        reason: 'invalid_target',
        message: 'This Game Is No Longer Open For Invites.',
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

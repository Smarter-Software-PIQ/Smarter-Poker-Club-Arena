/**
 * REMIND FRIENDS (2026-12-31): one tap sends the game's invite again to every
 * friend already invited from this screen who has not sat down.
 *
 * It goes through sendInAppTableInvite (fn_send_game_invite), the only door a
 * player has to another player's inbox, so the server still checks the friend,
 * still allows one invite a minute and 30 in ten minutes, and still delivers
 * nothing to a player who turned Table Invites off
 * (fn_notification_type_turned_off_silences).
 *
 * The tighter limit here is this device's memory of who was invited and when:
 * five minutes between notices to one friend, and three reminders a match.
 */
import { sendInAppTableInvite, type SendTableInviteParams } from '../services/TableInviteService';

export const REMIND_GAP_MS = 5 * 60_000;
export const MAX_REMINDERS = 3;
const KEEP_MS = 24 * 60 * 60_000;
const PREFIX = 'ca-private-match-invites:';

export interface InvitedFriend {
  userId: string;
  name: string;
  lastSentAtMs: number;
  reminders: number;
}

const keyFor = (senderId: string, tournamentId: string) => `${PREFIX}${senderId}:${tournamentId}`;

export function readInvitedFriends(senderId: string, tournamentId: string): InvitedFriend[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(keyFor(senderId, tournamentId)) ?? '[]'
    );
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is InvitedFriend =>
        !!f &&
        typeof f.userId === 'string' &&
        typeof f.name === 'string' &&
        Number.isFinite(f.lastSentAtMs) &&
        Number.isFinite(f.reminders)
    );
  } catch {
    return [];
  }
}

function save(senderId: string, tournamentId: string, friends: InvitedFriend[]): void {
  try {
    const now = Date.now();
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX) || key === keyFor(senderId, tournamentId)) continue;
      const rows = JSON.parse(localStorage.getItem(key) ?? '[]') as InvitedFriend[];
      if (!rows.some((f) => now - f.lastSentAtMs < KEEP_MS)) localStorage.removeItem(key);
    }
    localStorage.setItem(keyFor(senderId, tournamentId), JSON.stringify(friends));
  } catch {
    // Storage refused: the server's own limits still hold.
  }
}

export function noteFriendInvited(
  senderId: string,
  tournamentId: string,
  friend: { userId: string; name: string },
  nowMs: number = Date.now()
): InvitedFriend[] {
  const friends = readInvitedFriends(senderId, tournamentId);
  const known = friends.find((f) => f.userId === friend.userId);
  const next = known
    ? friends.map((f) => (f === known ? { ...f, name: friend.name, lastSentAtMs: nowMs } : f))
    : [...friends, { ...friend, lastSentAtMs: nowMs, reminders: 0 }];
  save(senderId, tournamentId, next);
  return next;
}

export type RemindStatus =
  | { kind: 'nobody' }
  | { kind: 'ready'; friends: InvitedFriend[] }
  | { kind: 'wait'; readyAtMs: number }
  | { kind: 'spent' };

/** Who a tap would remind right now. Seated friends are never reminded. */
export function remindStatus(
  invited: readonly InvitedFriend[],
  seatedIds: readonly string[],
  nowMs: number
): RemindStatus {
  const missing = invited.filter((f) => !seatedIds.includes(f.userId));
  if (missing.length === 0) return { kind: 'nobody' };
  const left = missing.filter((f) => f.reminders < MAX_REMINDERS);
  if (left.length === 0) return { kind: 'spent' };
  const ready = left.filter((f) => nowMs - f.lastSentAtMs >= REMIND_GAP_MS);
  if (ready.length > 0) return { kind: 'ready', friends: ready };
  return { kind: 'wait', readyAtMs: Math.min(...left.map((f) => f.lastSentAtMs)) + REMIND_GAP_MS };
}

export interface RemindResult {
  sent: number;
  /** The first refusal's own words, when any was refused. */
  refusal: string | null;
  invited: InvitedFriend[];
}

export async function remindFriends(
  target: Omit<SendTableInviteParams, 'recipientUserId'> & { tournamentId: string },
  friends: readonly InvitedFriend[]
): Promise<RemindResult> {
  let sent = 0;
  let refusal: string | null = null;
  for (const friend of friends) {
    const answer = await sendInAppTableInvite({ ...target, recipientUserId: friend.userId });
    if (answer.ok) {
      sent += 1;
      save(
        target.senderUserId,
        target.tournamentId,
        readInvitedFriends(target.senderUserId, target.tournamentId).map((f) =>
          f.userId === friend.userId
            ? { ...f, lastSentAtMs: Date.now(), reminders: f.reminders + 1 }
            : f
        )
      );
      continue;
    }
    refusal ??= answer.message;
    // The server's limit is per sender, so nobody after this one would be told either.
    if (answer.reason === 'rate_limited') break;
  }
  return {
    sent,
    refusal,
    invited: readInvitedFriends(target.senderUserId, target.tournamentId),
  };
}

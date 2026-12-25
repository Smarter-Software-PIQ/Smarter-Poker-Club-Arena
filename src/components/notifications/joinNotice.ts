/** The feed's join notice shape and its wording (JoinNoticeActions.tsx). */

export type JoinNoticeState = 'pending' | 'active' | 'none' | 'other' | 'unknown';

export interface JoinNotice {
  clubId: string;
  playerId: string;
  requested: boolean;
  clubName: string | null;
  state: JoinNoticeState;
  canReview: boolean;
  welcomeLink: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const JOIN_NOTICE_STATES: JoinNoticeState[] = [
  'pending',
  'active',
  'none',
  'other',
  'unknown',
];

/** The feed's joinNotice, only when every field is what the server writes. */
export function readJoinNotice(value: unknown): JoinNotice | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.clubId !== 'string' || !UUID.test(v.clubId)) return null;
  if (typeof v.playerId !== 'string' || !UUID.test(v.playerId)) return null;
  if (!JOIN_NOTICE_STATES.includes(v.state as JoinNoticeState)) return null;
  const welcome =
    typeof v.welcomeLink === 'string' && v.welcomeLink.startsWith('/hub/messenger?')
      ? v.welcomeLink
      : `/hub/messenger?recipientId=${encodeURIComponent(v.playerId)}`;
  return {
    clubId: v.clubId,
    playerId: v.playerId,
    requested: v.requested === true,
    clubName: typeof v.clubName === 'string' ? v.clubName : null,
    state: v.state as JoinNoticeState,
    canReview: v.canReview === true,
    welcomeLink: welcome,
  };
}

/** What the row says about the request right now. */
export function joinStatusLabel(n: JoinNotice): { text: string; tone: string } | null {
  if (n.state === 'unknown') return { text: 'Status Unavailable', tone: 'muted' };
  if (n.requested) {
    if (n.state === 'pending')
      return n.canReview
        ? { text: 'Waiting For Your Review', tone: 'pending' }
        : { text: 'Waiting For A Club Admin', tone: 'pending' };
    if (n.state === 'active') return { text: 'Approved', tone: 'success' };
    return { text: 'Request Closed', tone: 'muted' };
  }
  if (n.state === 'active') return null;
  return { text: 'No Longer A Member', tone: 'muted' };
}

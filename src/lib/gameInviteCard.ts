/** The card an invited player sees while Club Arena is open (GameInviteAlertHost). */
import { buildTableInviteDeepLink } from '../services/NotificationService';
import { titleCase } from '../utils/titleCase';
import { stripClubArenaBasePrefix } from './notificationDisplay';

/** Long enough to finish a hand; the invite stays in Notifications after it. */
export const GAME_INVITE_CARD_MS = 45_000;

export interface GameInviteCard {
  id: string;
  from: string;
  game: string;
  path: string;
}

/** Pure: the invite a notification row describes, or null when there is none to show. */
export function gameInviteFromRow(row: unknown): GameInviteCard | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as {
    id?: unknown;
    type?: unknown;
    read?: unknown;
    action_url?: unknown;
    data?: Record<string, unknown> | null;
  };
  const data = r.data ?? {};
  // A player who turned Table Invites off is delivered a row already read.
  if (r.type !== 'table_invite' || typeof r.id !== 'string' || r.read === true) return null;
  if ('turned_off' in data) return null;
  const raw = typeof r.action_url === 'string' ? r.action_url : buildTableInviteDeepLink(data);
  const path = stripClubArenaBasePrefix(raw) ?? raw;
  if (!/^\/(table|tournaments|lightning)\/[^/]/.test(path)) return null;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return {
    id: r.id,
    from: text(data.from_name, 'A Player'),
    game: titleCase(text(data.table_name, 'A Game')),
    path,
  };
}

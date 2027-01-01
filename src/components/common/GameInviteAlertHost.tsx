/**
 * A GAME INVITE, ON SCREEN (2027-01-01).
 *
 * An invite used to be a bell count and, for the few players with alerts on, a
 * push. Most invites are to a Spin or a Sit N Go that fills in minutes, so an
 * invite nobody sees in time is no invite. A player who has Club Arena open now
 * gets a card: who, which game, Join or Not Now.
 *
 * It offers and never moves anyone: only the player's own Join goes anywhere.
 * With tables running, a tournament opens in the lobby tab beside them (the
 * route would hide the felt), and a cash table opens as its own tab, which is
 * what /table/:id already does. The game's own page handles an invite that
 * landed late: it offers the next open game of the same kind.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { GAME_INVITE_EVENT } from '../../stores/useHeaderDataStore';
import { masterBus } from '../../core/MasterBus';
import { tournamentTargetFromTo } from '../../context/InTabLobbyContext';
import { buildTableInviteDeepLink, notificationService } from '../../services/NotificationService';
import { stripClubArenaBasePrefix } from '../../lib/notificationDisplay';
import { requestPushNudge } from '../../lib/pushNudgePolicy';
import { reportError } from '../../utils/errorReporter';
import { titleCase } from '../../utils/titleCase';
import { TopNotice } from './TopNotice';
import './GameInviteAlertHost.css';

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

const onTheFelt = (): boolean =>
  /^\/(table|multi)/.test(stripClubArenaBasePrefix(window.location.pathname) ?? '') &&
  Number(document.body?.dataset.caLiveTables ?? '0') > 0;

export default function GameInviteAlertHost() {
  const navigate = useNavigate();
  const [cards, setCards] = useState<GameInviteCard[]>([]);
  const card = cards[0];

  useEffect(() => {
    const onInvite = (event: Event) => {
      const next = gameInviteFromRow((event as CustomEvent).detail);
      if (!next) return;
      // The newest invite to a game replaces an older one to the same game.
      setCards((prev) => [...prev.filter((c) => c.id !== next.id && c.path !== next.path), next]);
    };
    window.addEventListener(GAME_INVITE_EVENT, onInvite);
    return () => window.removeEventListener(GAME_INVITE_EVENT, onInvite);
  }, []);

  const cardId = card?.id;
  useEffect(() => {
    if (!cardId) return undefined;
    const timer = window.setTimeout(() => {
      setCards((prev) => prev.filter((c) => c.id !== cardId));
      requestPushNudge('game_invite');
    }, GAME_INVITE_CARD_MS);
    return () => window.clearTimeout(timer);
  }, [cardId]);

  if (!card) return null;

  const answer = (joining: boolean) => {
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    // Answered is seen: the inviter's list says so, and the bell stops counting it.
    notificationService
      .markAsRead(card.id)
      .catch((error: unknown) => reportError(error, 'GameInviteAlertHost.mark_read'));
    requestPushNudge('game_invite');
    if (!joining) return;
    const tournament = tournamentTargetFromTo(card.path);
    if (tournament && onTheFelt()) masterBus.emit('OPEN_LOBBY_TAB', { tournament });
    else navigate(card.path);
  };

  return (
    <TopNotice>
      <section className="game-invite-card" aria-label="Game Invite" data-testid="game-invite-card">
        <p className="game-invite-card__copy">
          <strong>{card.from} Invited You</strong>
          <small>{card.game}</small>
        </p>
        <div className="game-invite-card__keys">
          <button type="button" onClick={() => answer(false)}>
            Not Now
          </button>
          <button type="button" className="is-primary" onClick={() => answer(true)}>
            Join
          </button>
        </div>
      </section>
    </TopNotice>
  );
}

import { wholePrizePool } from '../../utils/tournamentPrizeFunding';
import { useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { avatarService } from '../../services/AvatarService';
import { reportError } from '../../utils/errorReporter';
import type { ArenaGameCardActions, ArenaGameCardData } from './game-cards/arenaGameCardTypes';
import type { LobbyEntry } from './lobbyEntries';
import { getDefaultPokerAvatarUrl, handleAvatarImageError } from '../../utils/avatarGenerator';
import { pokerSpinScene } from './pokerSpinScene';
import './EventShowcase.css';

function Occupants({ entry }: { entry: LobbyEntry }) {
  const [photos, setPhotos] = useState<string[]>([]);
  const count = Math.min(3, entry.players);
  const show =
    entry.kind !== 'mtt' &&
    !entry.live &&
    !entry.rules.some((r) => r.key === 'anonymous') &&
    (entry.status === 'open' || entry.status === 'registering' || entry.status === 'full');
  useEffect(() => {
    setPhotos([]);
    if (!show || !count) return;
    const controller = new AbortController();
    async function load() {
      const { data, error } = await supabase
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', entry.id)
        .limit(count)
        .abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      if (error) throw error;
      const ids = (data ?? []).map((row) => row.user_id);
      if (!ids.length) return;
      const avatars = await avatarService.getUserAvatars(ids);
      if (!controller.signal.aborted) setPhotos(ids.map((id) => avatars.get(id) || ''));
    }
    void load().catch((e) => {
      if (!controller.signal.aborted) reportError(e, 'EventShowcase.avatars');
    });
    return () => controller.abort();
  }, [entry.id, entry.players, count, show]);
  const open =
    entry.capacity > entry.players && (entry.status === 'open' || entry.status === 'registering');
  return (
    <div className="es-people" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i}>
          <img
            src={(show && photos[i]) || getDefaultPokerAvatarUrl()}
            alt=""
            onError={handleAvatarImageError}
          />
        </span>
      ))}
      {open && <b>+</b>}
    </div>
  );
}

interface Props {
  entry: LobbyEntry;
  data: ArenaGameCardData;
  actions: ArenaGameCardActions;
  satellite: boolean;
  tickets: number;
  destination?: string | null;
  pool: number;
  starts: string;
  stack: number;
  blinds: string | null;
  invite: ReactNode;
}
export function EventShowcase({
  entry,
  data,
  actions,
  satellite,
  tickets,
  destination,
  pool,
  starts,
  stack,
  blinds,
  invite,
}: Props) {
  const spin = !satellite && entry.kind === 'spin';
  const drawn = data.topPrize?.startsWith('Prize Pool');
  const amount = pool > 0 ? wholePrizePool(pool).toLocaleString() : '-';
  const prize = satellite
    ? tickets
      ? String(tickets)
      : 'Ticket'
    : spin
      ? data.topPrize?.replace(/^(top prize|prize pool)\s*/i, '')
      : entry.guaranteeValue > 0
        ? entry.guaranteeValue.toLocaleString()
        : amount;
  const caption = satellite
    ? tickets
      ? 'Guaranteed Tickets'
      : 'Play For A'
    : spin && !drawn
      ? 'Top Prize'
      : !spin && entry.guaranteeValue > 0
        ? 'Guaranteed'
        : 'Prize Pool';
  const price =
    ['Join Spin', 'Take Seat', 'Register', 'Late Register'].includes(actions.primaryLabel) &&
    data.buyIn;
  const stats = [
    ['Starts', starts],
    ['Starting Stack', stack > 0 ? stack.toLocaleString() : '-'],
    ['Blinds', blinds || '-'],
    ['Prize Pool', amount],
  ];
  const title =
    entry.name
      .replace(/^([\d,.]+)\s+chips?\s+/i, '')
      .replace(/\b(?:diamond )?spin\b/i, '')
      .trim() || entry.gameLabel;
  return (
    <article className="glp__arena-card es" aria-label={entry.name}>
      <div className="es-banner" data-board-scene={spin ? pokerSpinScene(entry) : undefined}>
        <div>
          <h2>
            {satellite ? (
              'Satellites'
            ) : spin ? (
              <>
                Poker
                <br />
                Spins
              </>
            ) : (
              <>
                Sit &amp;
                <br />
                Go
              </>
            )}
          </h2>
          <small>{caption}</small>
          <strong style={{ fontSize: Math.min(13, 80 / Math.max(1, prize?.length || 1)) + 'cqw' }}>
            {prize || '-'}
          </strong>
          <em>
            {spin
              ? data.maxPayout?.replace(/^win up to /i, 'Up To ').replace(/x$/, '×')
              : satellite
                ? 'Seat Into'
                : entry.gameLabel}
          </em>
        </div>
      </div>
      <div className="es-case">
        {satellite && (
          <div className="es-destination" role="note" aria-label="Ticket Destination">
            {destination || 'Loading Satellite Destination...'}
          </div>
        )}
        <div className="es-line">
          <h3>{title}</h3>
          <Occupants key={entry.id} entry={entry} />
          <div className="es-count">
            {entry.kind === 'mtt' ? entry.players : data.registered}
            <small>{entry.kind === 'mtt' ? 'Entries' : 'Seated'}</small>
          </div>
        </div>
        <dl>
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="es-actions">
          {invite}
          <button
            type="button"
            data-zone="primaryAction"
            data-tone={actions.primaryTone}
            disabled={actions.primaryDisabled || actions.busy || !actions.onPrimary}
            onClick={actions.onPrimary}
          >
            {actions.busy ? (
              'Working…'
            ) : (
              <>
                {price && (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 2 4 5v6c0 5 3.4 8.7 8 11 4.6-2.3 8-6 8-11V5l-8-3Z" />
                    <path d="M12 8v8M8 12h8" />
                  </svg>
                )}
                {actions.primaryLabel}
                {price && (
                  <span>
                    {' '}
                    • {price}
                    {entry.buyInValue > 0 ? ' Chips' : ''}
                  </span>
                )}
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}

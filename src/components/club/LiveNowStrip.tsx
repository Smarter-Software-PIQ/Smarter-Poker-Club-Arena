import { memo, useState } from 'react';
import './LiveNowStrip.css';
import type { LiveSeat } from '../../lib/clubLiveSeats';
import { handleAvatarImageError, getAvatarWithFallback } from '../../utils/avatarGenerator';
import { withStakes } from '../../utils/tableEyebrow';
import { titleCase } from '../../utils/titleCase';

/**
 * LIVE NOW (Dan, 2026-11-12, Player Management item 4): every member of the
 * club who is at a table right now, pinned above the roster whatever the
 * sort, page or search, so a seated player beyond the loaded page is never
 * out of sight. One chip per player (their newest seat), tap to watch.
 * Fed by src/lib/clubLiveSeats.ts, one read per club per minute.
 *
 * ONLY THE OWNER SEES THE WHOLE CLUB (Dan, 2026-11-21): the club's owner of
 * record (KingFish for KINGS CLUB) is listed every seated player; everyone
 * else, co-owner, admin, agent or player, is listed only players in their own
 * downline. The rule lives in the server reader `ca_club_live_seats`
 * (migration 20261121153607), so the strip cannot be widened from here;
 * `scope="downline"` only labels it so the viewer can see what it covers.
 *
 * OPENED UP BY DEFAULT (Dan, 2026-12-21): the strip always opens expanded so
 * seated players, their avatars and their tables are immediately visible, and
 * collapses only when the viewer explicitly clicks the Live Now toggle.
 */
export interface LiveNowStripProps {
  seats: readonly LiveSeat[];
  onWatch: (table: LiveSeat, member: { userId: string; name: string }) => void;
  /** 'downline' for every viewer but the club owner: the server lists only their own downline. */
  scope?: 'club' | 'downline';
}

function firstSeatPerPlayer(seats: readonly LiveSeat[]): LiveSeat[] {
  const seen = new Set<string>();
  const out: LiveSeat[] = [];
  for (const seat of seats) {
    if (seen.has(seat.user_id)) continue;
    seen.add(seat.user_id);
    out.push(seat);
  }
  out.sort((a, b) => a.alias.localeCompare(b.alias));
  return out;
}

const LiveNowStrip = memo(function LiveNowStrip({
  seats,
  onWatch,
  scope = 'club',
}: LiveNowStripProps) {
  const [expanded, setExpanded] = useState(true);
  const players = firstSeatPerPlayer(seats);
  if (players.length === 0) {
    if (!expanded) setExpanded(true);
    return null;
  }
  const downline = scope === 'downline';
  return (
    <section
      className="members-live-now"
      aria-label={downline ? 'Live Now, My Downline' : 'Live Now'}
      data-scope={scope}
      data-expanded={expanded}
    >
      <h2 className="members-live-now__title">
        <button
          type="button"
          className="members-live-now__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          Live Now
          {downline && <span className="members-live-now__scope">My Downline</span>}
          <span className="members-live-now__count">{players.length.toLocaleString()}</span>
        </button>
      </h2>
      <ul className="members-live-now__chips" role="list">
        {players.map((seat) => {
          const name = seat.alias || seat.username || 'Player';
          const table = withStakes(titleCase(seat.name), titleCase(seat.stakes));
          return (
            <li key={seat.user_id}>
              <button
                type="button"
                className="members-live-now__chip"
                onClick={() => onWatch(seat, { userId: seat.user_id, name })}
                aria-label={`Watch ${name} At Table, ${titleCase(seat.name)}`}
                title="Watch At Table"
              >
                <span className="members-live-now__avatar" aria-hidden="true">
                  <img
                    src={getAvatarWithFallback(seat.avatar_url, seat.user_id, name, 48)}
                    alt=""
                    loading="lazy"
                    onError={handleAvatarImageError}
                  />
                </span>
                <span className="members-live-now__text">
                  <span className="members-live-now__name">{name}</span>
                  <span className="members-live-now__table">{table}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
});

export default LiveNowStrip;

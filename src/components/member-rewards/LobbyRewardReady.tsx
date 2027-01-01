import '../lobby/LobbyIcon.css';
import '../lobby/ClubPromotionsPill.css';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInTabLobby } from '../../context/InTabLobbyContext';
import haptic from '../../services/HapticService';
import { withClubContext } from '../../utils/clubScopedPath';
import { diamondsCopy, rewardsRpc, type Pilot } from './memberRewards';
import { uuid } from './wornRewardState';

/**
 * The lobby's door to today's check-in, there only while the server says it is
 * unclaimed. Leaving a table lands on this lobby, so it greets a player there
 * too. One read per visit; an unknown answer shows nothing. The lobby inside a
 * table tab never asks: live tables are running beside it.
 */
export default function LobbyRewardReady({ clubId, userId }: { clubId: string; userId?: string }) {
  const besideTables = useInTabLobby() !== null;
  const [answer, setAnswer] = useState<{ member: string; state: Pilot } | null>(null);
  const member = !besideTables && userId && uuid.test(userId) ? userId : null;
  const ready =
    answer && answer.member === member && !answer.state.claimed && answer.state.eligible === true
      ? answer.state
      : null;
  useEffect(() => {
    if (!member) return;
    let active = true;
    // After the lobby's own reads: this is never what the lobby waits for.
    const timer = setTimeout(() => {
      void rewardsRpc(member, 'arena')
        .then((state) => {
          if (active) setAnswer(state.program === 'daily_v1' ? { member, state } : null);
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [member]);
  const showing = ready !== null;
  useEffect(() => {
    if (!member || !showing || typeof BroadcastChannel === 'undefined') return;
    let active = true;
    // The check-in page announces a claim made in another tab.
    const bus = new BroadcastChannel('daily-rewards:' + member);
    bus.onmessage = () => {
      void rewardsRpc(member, 'arena')
        .then((state) => {
          if (active) setAnswer(state.program === 'daily_v1' ? { member, state } : null);
        })
        .catch(() => {
          if (active) setAnswer(null);
        });
    };
    return () => {
      active = false;
      bus.close();
    };
  }, [member, showing]);
  if (!ready) return null;
  const offer = ready.funded === false ? 0 : (ready.terms?.offer ?? 0);
  return (
    <Link
      to={withClubContext('/bonuses', clubId)}
      className="lobby-club-promotions-pill"
      data-testid="club-lobby-reward-ready"
      onClick={() => haptic.light()}
    >
      <span aria-hidden="true" className="lobby-icon lobby-icon--gift" />
      <span className="lobby-club-promotions-pill__copy">
        <span className="lobby-club-promotions-pill__label">Reward Ready</span>
        <span className="lobby-club-promotions-pill__sub">
          {offer > 0 ? diamondsCopy(offer) + ' And An Item' : 'Your Daily Check-In'}
        </span>
      </span>
      <span className="lobby-club-promotions-pill__cta" aria-hidden="true">
        Claim
      </span>
    </Link>
  );
}

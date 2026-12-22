import { friendLine, type ReferralStatus } from '../../lib/clubPromoReady';
import './ClubPromotions.css';

/** Where each invited friend stands, in the inviter's own words. */
export default function ReferralProgress({ referral }: { referral: ReferralStatus }) {
  if (referral.friends.length === 0) return null;
  return (
    <div className="club-offers-friends">
      <h3>Your Invites</h3>
      <ul>
        {referral.friends.map((friend) => (
          <li key={friend.id} data-state={friend.state}>
            <span>{friend.name}</span>
            <span>{friendLine(friend, referral.closed)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

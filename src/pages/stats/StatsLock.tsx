/**
 * The members only panel of one stats tab. The words live here, not in the tabs, so a tab
 * carries only the check of the server's own `locked_sections`.
 */
import MemberLock from '../../components/vip/MemberLock';

const COPY = {
  positions: ['Position Stats', 'Win Rate, Hands And Shape By Position Come With VIP.'],
  performance: [
    'Advanced Stats',
    '3-Bet, C-Bet, WTSD, Aggression, Steals, Squeezes And Every Street Come With VIP.',
  ],
  analysis: ['Betting And Showdown Statistics', '3-Bet, C-Bet, WTSD And Aggression Come With VIP.'],
  tournament: [
    'Advanced Tournament Stats',
    '3-Bet, C-Bet, WTSD, Aggression And Position Stats Come With VIP.',
  ],
} as const;

export default function StatsLock({ tab }: { tab: keyof typeof COPY }) {
  const [title, body] = COPY[tab];
  return (
    <MemberLock
      title={title}
      free="Hands, VPIP, PFR, Profit, BB/100, Sessions, Stakes And Tournament Results Are Always Free."
    >
      {body}
    </MemberLock>
  );
}

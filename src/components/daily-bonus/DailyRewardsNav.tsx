/** @jsxImportSource ../../lib/rewardText */
import { Link, useLocation } from 'react-router-dom';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import { useRewardLanguage } from '../../lib/rewardText/translate';
import './DailyRewardsNav.css';

const destinations = [
  ['bonuses', 'Check-In'],
  ['challenges', 'Missions'],
  ['achievements', 'Achievements'],
] as const;

export function DailyRewardsNav({ current }: { current: (typeof destinations)[number][0] }) {
  useRewardLanguage();
  const club = readClubContextParam(useLocation().search);
  return (
    <nav className="arena-switch daily-rewards-nav" aria-label="Daily Rewards">
      {destinations.map(([route, label]) => (
        <Link
          key={route}
          to={withClubContext('/' + route, club)}
          aria-current={current === route ? 'page' : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

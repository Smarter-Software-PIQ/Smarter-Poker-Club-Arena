import { Link, useLocation } from 'react-router-dom';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import './DailyRewardsNav.css';

const destinations = [
  ['bonuses', 'Check-In'],
  ['challenges', 'Missions'],
  ['achievements', 'Achievements'],
] as const;

export function DailyRewardsNav({
  current,
  say = (text) => text,
}: {
  current: (typeof destinations)[number][0];
  /** The page's own language. A page without one keeps English. */
  say?: (text: string) => string;
}) {
  const club = readClubContextParam(useLocation().search);
  return (
    <nav className="arena-switch daily-rewards-nav" aria-label={say('Daily Rewards')}>
      {destinations.map(([route, label]) => (
        <Link
          key={route}
          to={withClubContext('/' + route, club)}
          aria-current={current === route ? 'page' : undefined}
        >
          {say(label)}
        </Link>
      ))}
    </nav>
  );
}

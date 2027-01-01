/**
 * NEW CLUB PROGRESS (2027-01-01): how many new clubs got past each step, and the
 * names of the ones that did not. On Platform Analytics, for the platform owner:
 * the database refuses anybody else, and then this prints nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { titleCase } from '../../utils/titleCase';
import {
  fetchNewClubProgress,
  secondWeekFigure,
  type ClubKind,
  type NewClub,
  type NewClubAnswer,
  type NewClubWeek,
} from '../../services/newClubProgressService';
import { ArenaRow, ArenaState } from './ArenaOps';
import './NewClubProgress.css';

const KINDS: [ClubKind, string][] = [
  ['standalone', 'Standalone Clubs'],
  ['union', 'Union Clubs'],
];

const STALLS: [string, (club: NewClub) => boolean][] = [
  ['Nobody Has Joined', (c) => c.step === 1],
  ['Somebody Joined, No Game Played', (c) => c.step === 2],
  ['Played, Then Quiet In Week Two', (c) => c.step === 3 && !c.waiting],
  ['Playing, Week Two Not Over', (c) => c.step === 3 && c.waiting],
];

const weekOf = (week: string) =>
  new Date(`${week}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
const openedOn = (at: string) =>
  new Date(at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Chicago',
  });
const whole = (n: number) => n.toLocaleString('en-US');

function Weeks({ title, weeks }: { title: string; weeks: NewClubWeek[] }) {
  return (
    <table className="new-club-progress__weeks" aria-label={title}>
      <thead>
        <tr>
          <th scope="col">Week Of</th>
          <th scope="col">Created</th>
          <th scope="col">Player Joined</th>
          <th scope="col">Game Played</th>
          <th scope="col">Active Week Two</th>
        </tr>
      </thead>
      <tbody>
        {weeks.map((w) => {
          const figure = secondWeekFigure(w.secondWeek, w.waiting);
          const notDue = figure === 'Not Due';
          return (
            <tr key={w.week}>
              <th scope="row">{weekOf(w.week)}</th>
              <td>{whole(w.created)}</td>
              <td>{whole(w.joined)}</td>
              <td>{whole(w.played)}</td>
              <td data-not-due={notDue || undefined}>
                {figure}
                {!notDue && w.waiting > 0 && <small>{whole(w.waiting)} Not Due</small>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Kind({ kind, title, answer }: { kind: ClubKind; title: string; answer: Ready }) {
  const weeks = answer.weeks.filter((w) => w.kind === kind);
  const clubs = answer.clubs.filter((c) => c.kind === kind);
  return (
    <section className="arena-case new-club-progress" aria-labelledby={`new-clubs-${kind}`}>
      <h2 id={`new-clubs-${kind}`} className="arena-section-title">
        New {title}
        <small>Last {whole(answer.weeksShown)} Weeks</small>
      </h2>
      {weeks.length === 0 ? (
        <p className="new-club-progress__note">No New Clubs In These Weeks.</p>
      ) : (
        <Weeks title={title} weeks={weeks} />
      )}
      {STALLS.map(([label, here]) => {
        const stuck = clubs.filter(here);
        if (stuck.length === 0) return null;
        return (
          <div key={label}>
            <h3>
              {label} ({whole(stuck.length)})
            </h3>
            <ul className="arena-ops-rows">
              {stuck.map((c) => (
                <li key={c.id}>
                  <ArenaRow
                    title={titleCase(c.name)}
                    line={`Created ${openedOn(c.createdAt)}`}
                    signal={c.open ? 'Open' : 'Closed'}
                  />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

type Ready = Extract<NewClubAnswer, { state: 'ready' }>;

export default function NewClubProgress() {
  const [answer, setAnswer] = useState<NewClubAnswer | null>(null);
  const isMounted = useIsMounted();
  const read = useCallback(async () => {
    setAnswer(null);
    const next = await fetchNewClubProgress();
    if (isMounted.current) setAnswer(next);
  }, [isMounted]);
  useEffect(() => {
    void read();
  }, [read]);

  if (answer?.state === 'not_owner') return null;
  return (
    <div className="arena-workspace new-club-progress-shell" data-testid="new-club-progress">
      {answer === null && <ArenaState tone="loading" title="Reading New Clubs" />}
      {answer?.state === 'failed' && (
        <ArenaState
          tone="error"
          title="New Clubs Could Not Be Read"
          actions={
            <button type="button" onClick={() => void read()}>
              Try Again
            </button>
          }
        />
      )}
      {answer?.state === 'ready' &&
        KINDS.map(([kind, title]) => <Kind key={kind} kind={kind} title={title} answer={answer} />)}
    </div>
  );
}

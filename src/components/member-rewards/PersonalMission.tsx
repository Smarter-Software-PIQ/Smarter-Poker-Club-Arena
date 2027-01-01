/** @jsxImportSource ../../lib/rewardText */
import { Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import type { PracticeTask } from './memberRewards';

const HandReplay = lazyWithRetry(() => import('../replay/HandReplay'));

const seatNames: Record<string, string> = {
  BTN: 'The Button',
  SB: 'The Small Blind',
  BB: 'The Big Blind',
  other: 'Another Seat',
};
const endings: Record<string, string> = {
  showdown: 'You Reached Showdown',
  won: 'Everyone Else Folded',
  folded: 'You Folded',
};
const questions: Record<string, string> = {
  position: 'Which Seat Did You Play This Hand From?',
  ending: 'How Did The Hand End For You?',
  loosest: 'Which Seat Has Your Highest Played Rate?',
  raiser: 'Which Seat Has Your Highest Raised Rate?',
  winner: 'Who Won This Event?',
  second: 'Who Finished Second?',
};

/**
 * One question about the player's own hand, statistics or club. The server
 * wrote it from its own records and checks the answer: nothing here can
 * complete the mission, and the right answer never reaches this page.
 */
export function PersonalMission({
  task,
  busy,
  answer,
}: {
  task: PracticeTask;
  busy: boolean;
  answer: (choice: string) => void;
}) {
  const [watching, watch] = useState(false);
  const brief = task.brief;
  if (!brief?.question || !brief.options) return null;
  const label = (option: string) =>
    brief.question === 'position'
      ? (seatNames[option] ?? option)
      : brief.question === 'ending'
        ? (endings[option] ?? option)
        : option;
  return (
    <section className="mr-task arena-case" aria-label="Personal Mission">
      {brief.kind === 'hand' && (
        <>
          <strong>One Of Your Recent Hands</strong>
          <p>Watch It Again, Then Answer Two Questions.</p>
          <div className="arena-switch">
            <button type="button" aria-expanded={watching} onClick={() => watch(!watching)}>
              {watching ? 'Close The Hand' : 'Watch This Hand'}
            </button>
          </div>
          {watching && (
            <Suspense fallback={<p role="status">Loading Your Hand</p>}>
              <HandReplay handId={brief.ref} onClose={() => watch(false)} />
            </Suspense>
          )}
        </>
      )}
      {brief.kind === 'stats' && (
        <>
          <strong>Your Last {(brief.hands ?? 0).toLocaleString('en-US')} Hands</strong>
          <table className="mr-brief">
            <thead>
              <tr>
                <th scope="col">Seat</th>
                <th scope="col">Hands</th>
                <th scope="col">Played</th>
                <th scope="col">Raised</th>
              </tr>
            </thead>
            <tbody>
              {(brief.table ?? []).map((row) => (
                <tr key={row.position}>
                  <th scope="row">{row.position}</th>
                  <td>{row.hands.toLocaleString('en-US')}</td>
                  <td>{row.played}%</td>
                  <td>{row.raised}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="arena-switch">
            <Link to="/stats">Open Full Statistics</Link>
          </div>
        </>
      )}
      {brief.kind === 'club' && (
        <>
          <strong>{brief.title}</strong>
          <p>This Event Finished In Your Club’s Lobby. The Results Page Has The Answer.</p>
          <div className="arena-switch">
            <Link to={'/tournaments/' + brief.ref}>Open Results</Link>
          </div>
        </>
      )}
      <h3>{questions[brief.question] ?? 'Choose The Right Answer'}</h3>
      <div className="arena-switch mr-answers" role="group" aria-label="Answers">
        {brief.options.map((option) => (
          <button key={option} type="button" disabled={busy} onClick={() => answer(option)}>
            {label(option)}
          </button>
        ))}
      </div>
    </section>
  );
}

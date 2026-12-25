import {
  goalLine,
  recentPayoutLine,
  type EarnGoal,
  type EarnRecentPayout,
} from '../../lib/earnDiamondsFeed';
import './MicroTasksGuide.css';

const STEPS = [
  ['Pick A Task', 'Easy Ones Come First'],
  ['Finish It', 'Do What The Card Says'],
  ['Get Paid', 'When The Partner Confirms'],
] as const;

/** Three steps, behind the How It Works key. */
export function HowItWorks() {
  return (
    <section className="micro-guide" aria-label="How It Works">
      <ol className="micro-guide__steps">
        {STEPS.map(([title, line], index) => (
          <li key={title}>
            <b aria-hidden="true">{index + 1}</b>
            <strong>{title}</strong>
            <small>{line}</small>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** How far the next Diamond price is, and the newest real payout: one slim line each,
 *  and nothing for what the feed did not say. */
export function SlimLines({
  goal,
  payouts,
}: {
  goal?: EarnGoal | null;
  payouts?: readonly EarnRecentPayout[];
}) {
  const recent = recentPayoutLine(payouts);
  return (
    <>
      {goal && <p className="micro-line micro-line--goal">{goalLine(goal)}</p>}
      {recent && <p className="micro-line">{recent}</p>}
    </>
  );
}

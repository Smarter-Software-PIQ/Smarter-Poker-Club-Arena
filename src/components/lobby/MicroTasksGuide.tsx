import {
  goalLine,
  recentPayoutLine,
  type EarnGoal,
  type EarnOffer,
  type EarnRecentPayout,
} from '../../lib/earnDiamondsFeed';
import './MicroTasksGuide.css';

const STEPS = [
  ['Pick A Task', 'Easy Ones Come First'],
  ['Finish It', 'Do What The Card Says'],
  ['Get Paid', 'When The Partner Confirms'],
] as const;

/** Three steps, shown the first time and from the How It Works key after that. */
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

/** How far the next Diamond price is, and the tasks that cover it. */
export function GoalLine({
  goal,
  offers,
  onStart,
}: {
  goal: EarnGoal;
  /** The goal's tasks that are not already on screen beside this line. */
  offers: readonly EarnOffer[];
  onStart: (offer: EarnOffer) => void;
}) {
  return (
    <section className="micro-goal" aria-label="Your Next Goal">
      <p>{goalLine(goal)}</p>
      {offers.length > 0 && (
        <ul>
          {offers.map((offer) => (
            <li key={offer.id}>
              <button type="button" className="arena-ledger-row" onClick={() => onStart(offer)}>
                <span>{offer.title}</span>
                <b>{offer.payoutDiamonds.toLocaleString('en-US')} Diamonds</b>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One quiet line about the newest real payout. Nothing when there is none. */
export function RecentPayoutLine({ payouts }: { payouts?: readonly EarnRecentPayout[] }) {
  const line = recentPayoutLine(payouts);
  return line ? <p className="micro-recent">{line}</p> : null;
}

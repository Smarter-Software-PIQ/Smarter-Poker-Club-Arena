import './ClubHorsesGuide.css';
import { horsesGuide } from '../../lib/horsesGuide';

/** The guide to Horses (src/lib/horsesGuide.ts), folded under its own key in Club Settings. */
export default function ClubHorsesGuide({
  limitDays,
  events,
}: {
  limitDays: number | null;
  events: boolean;
}) {
  return (
    <details className="club-horses-guide">
      <summary className="arena-ledger-row">How Horses Work</summary>
      {horsesGuide(limitDays, events).map((part) => (
        <section key={part.title}>
          <h4>{part.title}</h4>
          {part.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      ))}
    </details>
  );
}

import './ClubHorsesGuide.css';
import { horsesGuide } from '../../lib/horsesGuide';

/** The guide to Horses (src/lib/horsesGuide.ts), folded under its own key in Club Settings. */
export default function ClubHorsesGuide({ limitDays }: { limitDays: number | null }) {
  return (
    <details className="club-horses-guide">
      <summary className="arena-ledger-row">How Horses Work</summary>
      {horsesGuide(limitDays).map((part) => (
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

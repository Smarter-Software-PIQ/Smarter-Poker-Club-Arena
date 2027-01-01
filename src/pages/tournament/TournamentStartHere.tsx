import { ArenaRow } from '../../components/ops/ArenaOps';
import {
  startHereLine,
  type StartHere,
  type StartHerePick,
  type StartHereRow,
} from './startHereSelection';
import './TournamentStartHere.css';

/**
 * The tournament lobby's "Start Here" strip (2026-12-31): for a player who has
 * never entered a paid tournament, the next Free Buy and the cheapest scheduled
 * paid event. Built from the #SmarterDesign kit (an `arena-case`, an
 * `arena-section-title`, `ArenaRow` chrome rows and `arena-switch` keys); it
 * owns no state.
 *
 * NO STACKED BUTTON BOXES (owner, 2026-12-31; rebuilt 2027-01-01). The first
 * version put its Register keys and a full-width Not Now box in a block under
 * the rows. Each row now carries its own single Register key at its right end,
 * the rest of the row opens the event page, and the strip is dismissed by a
 * close key in its header corner.
 * Law: tests/up-next-and-start-here-wear-chrome.law.test.tsx.
 */
interface Props<Row extends StartHereRow> {
  picks: StartHere<Row>;
  /** Signed in: the Register keys are offered. */
  canRegister: boolean;
  /** Title printed for a row (the page's own event title). */
  titleOf: (row: Row) => string;
  /** Price printed for a row (the page's own buy-in label). */
  priceOf: (row: Row) => string;
  /** Start time printed for a row, in the viewer's own clock. */
  clockOf: (startTime: string) => string;
  onRegister: (id: string) => void;
  onDismiss: () => void;
}

/**
 * "Free Entry · Starts 8:54 PM" as two unbreakable parts: one line where the
 * row has room, price over time on a phone, never a clock split from its AM.
 */
function StartHereLine({ text }: { text: string }) {
  const [price, ...rest] = text.split(' \u00b7 ');
  return (
    <>
      <span className="tl-start-here__part">{price}</span>
      {rest.length > 0 && (
        <>
          <span className="tl-start-here__dot">{' \u00b7 '}</span>
          <span className="tl-start-here__part">{rest.join(' \u00b7 ')}</span>
        </>
      )}
    </>
  );
}

export default function TournamentStartHere<Row extends StartHereRow>({
  picks,
  canRegister,
  titleOf,
  priceOf,
  clockOf,
  onRegister,
  onDismiss,
}: Props<Row>) {
  const shown: Array<{ kind: 'free' | 'paid'; pick: StartHerePick<Row> }> = [];
  if (picks.free) shown.push({ kind: 'free', pick: picks.free });
  if (picks.paid) shown.push({ kind: 'paid', pick: picks.paid });

  // A key is offered only where the lobby knows the viewer is not entered yet.
  const keyed = (pick: StartHerePick<Row>) => canRegister && pick.row.isRegistered === false;
  // One lit key in the strip: the first one offered (the free row when it has one).
  const lit = shown.find(({ pick }) => keyed(pick))?.pick.row.id;

  return (
    <section
      className="arena-case arena-ops-case tl-start-here"
      aria-labelledby="tl-start-here"
      data-lobby-start-here=""
    >
      <div className="tl-start-here__head">
        <h2 className="arena-section-title" id="tl-start-here">
          Start Here<small>Your First Games</small>
        </h2>
        <div className="arena-switch tl-start-here__close">
          <button type="button" aria-label="Dismiss Start Here" onClick={onDismiss}>
            <span className="tl-start-here__x" aria-hidden="true" />
          </button>
        </div>
      </div>
      <ul className={shown.length > 1 ? 'arena-ops-rows' : 'arena-ops-rows arena-ops-rows--single'}>
        {shown.map(({ kind, pick }, index) => (
          <li
            key={pick.row.id}
            className={
              keyed(pick) ? 'tl-start-here__row tl-start-here__row--keyed' : 'tl-start-here__row'
            }
          >
            <ArenaRow
              to={`/tournaments/${pick.row.id}`}
              index={index + 1}
              title={titleOf(pick.row)}
              line={<StartHereLine text={startHereLine(pick, priceOf(pick.row), clockOf)} />}
              signal={pick.row.isRegistered === true ? 'Registered' : undefined}
              data-start-here={kind}
            />
            {keyed(pick) && (
              <div
                className={
                  pick.row.id === lit
                    ? 'arena-switch arena-ops-keys arena-ops-primary tl-start-here__key'
                    : 'arena-switch arena-ops-keys tl-start-here__key'
                }
              >
                <button
                  type="button"
                  aria-label={`Register For ${titleOf(pick.row)}`}
                  onClick={() => onRegister(pick.row.id)}
                >
                  Register
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

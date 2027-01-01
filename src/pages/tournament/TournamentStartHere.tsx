import { ArenaRow } from '../../components/ops/ArenaOps';
import {
  startHereLine,
  type StartHere,
  type StartHerePick,
  type StartHereRow,
} from './tournamentStartHere';

/**
 * The tournament lobby's "Start Here" strip (2026-12-31): for a player who has
 * never entered a paid tournament, the next Free Buy and the cheapest scheduled
 * paid event, each opening its own event page, with the lobby's own Register
 * action underneath. Built only from the #SmarterDesign kit (an `arena-case`,
 * an `arena-section-title`, `ArenaRow` chrome rows and an `arena-switch` with
 * one lit primary); it owns no state and no stylesheet.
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

export default function TournamentStartHere<Row extends StartHereRow>({
  picks,
  canRegister,
  titleOf,
  priceOf,
  clockOf,
  onRegister,
  onDismiss,
}: Props<Row>) {
  const shown: Array<{ kind: 'Free' | 'Paid'; pick: StartHerePick<Row> }> = [];
  if (picks.free) shown.push({ kind: 'Free', pick: picks.free });
  if (picks.paid) shown.push({ kind: 'Paid', pick: picks.paid });

  // A key is offered only where the lobby knows the viewer is not entered yet.
  const open = canRegister ? shown.filter(({ pick }) => pick.row.isRegistered === false) : [];

  return (
    <section
      className="arena-case arena-ops-case"
      aria-labelledby="tl-start-here"
      data-lobby-start-here=""
    >
      <h2 className="arena-section-title" id="tl-start-here">
        Start Here<small>Your First Games</small>
      </h2>
      <ul className={shown.length > 1 ? 'arena-ops-rows' : 'arena-ops-rows arena-ops-rows--single'}>
        {shown.map(({ kind, pick }, index) => (
          <li key={pick.row.id}>
            <ArenaRow
              to={`/tournaments/${pick.row.id}`}
              index={index + 1}
              title={titleOf(pick.row)}
              line={startHereLine(pick, priceOf(pick.row), clockOf)}
              signal={pick.row.isRegistered === true ? 'Registered' : undefined}
              data-start-here={kind.toLowerCase()}
            />
          </li>
        ))}
      </ul>
      <div
        className={
          open.length
            ? 'arena-switch arena-ops-keys arena-ops-primary'
            : 'arena-switch arena-ops-keys'
        }
      >
        {open.map(({ kind, pick }) => (
          <button
            key={pick.row.id}
            type="button"
            aria-label={`Register For ${titleOf(pick.row)}`}
            onClick={() => onRegister(pick.row.id)}
          >
            Register {kind}
          </button>
        ))}
        <button type="button" onClick={onDismiss}>
          Not Now
        </button>
      </div>
    </section>
  );
}

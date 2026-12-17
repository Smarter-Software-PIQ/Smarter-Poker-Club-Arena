/**
 * MULTI-DAY: STAGE SCHEDULE, YOUR BAG, CHIP LEADERS, YOUR DAY 2 SEAT.
 *
 * The caller-scoped fn_tournament_stage_view must report a sealed plan.
 * A change in creation readiness cannot erase a schedule or a bag.
 *
 * NEVER MOVES THE PLAYER (CLAUDE.md 10.6). "Your Day 2 Seat" is information
 * with an Open Table button; the only navigation in this file is that button's
 * onClick. No effect, timer or status change here ever opens, switches or
 * focuses a table (tests/no-auto-table-switch.law.test.ts).
 *
 * Horses and humans read the same view: the leaders list is display names and
 * stacks, with no horse flag in the data to branch on (CLAUDE.md 10.5).
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTournamentStageView, useStageQualifiers } from '../../../hooks/useTournamentStageView';
import {
  QUALIFIERS_PER_PAGE,
  type StageRow,
  type StageState,
} from '../../../services/TournamentStageService';
import {
  dayCompleteLabel,
  formatStageStart,
  isBaggedStatus,
  nextDayStartsLabel,
} from '../../../utils/multiDaySchedule';
import '../../../styles/tournament-lobby-3d.css';
import './MultiDayStagePanel.css';

const STATE_LABEL: Record<StageState, string> = {
  planned: 'Not Started',
  running: 'Running',
  day_ending: 'Final Hands',
  // Held for the operators (20261217154119); players see the day ending.
  blocked: 'Final Hands',
  bagged: 'Complete',
  scheduled: 'Scheduled',
  resuming: 'Seating',
  closed: 'Complete',
};

function stageWhen(stage: StageRow, zone: string): string {
  if (stage.stageNo === 1) {
    return stage.endAfterLevel !== null
      ? `Ends After Level ${stage.endAfterLevel.toLocaleString()}`
      : 'Plays To A Winner';
  }
  const start = formatStageStart(stage.scheduledStartUtc, zone) ?? 'Start Time Unavailable';
  return stage.endAfterLevel !== null
    ? `Starts ${start}, Ends After Level ${stage.endAfterLevel.toLocaleString()}`
    : `Starts ${start}, Plays To A Winner`;
}

/** The one way this panel moves anybody: a tap. Rendered only with a seat,
    so an Overview mounted outside a router never needs one until then. */
function OpenTableButton({ tableId }: { tableId: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" className="md-stage__open" onClick={() => navigate(`/table/${tableId}`)}>
      Open Table
    </button>
  );
}

type QualifierScope = { tournamentId: string; stageNo: number; total?: number };

function QualifierList(scope: QualifierScope) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="md-stage__qualifiers"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Day {scope.stageNo + 1} Qualified Players</summary>
      {open && <QualifierPages {...scope} />}
    </details>
  );
}

function QualifierPages({ tournamentId, stageNo, total }: QualifierScope) {
  const { offset, change, result } = useStageQualifiers(tournamentId, stageNo, total);
  if (!result) return <p role="status">Checking Qualifications…</p>;
  if (result.status === 'restricted')
    return <p role="status">Available To Participants And Tournament Operators Only.</p>;
  if (result.status !== 'ok')
    return (
      <>
        <p role="alert">Qualified Players Unavailable.</p>
        <button type="button" className="md-stage__open" onClick={() => change(offset)}>
          Retry List
        </button>
      </>
    );
  const end = offset + result.players.length;
  return (
    <>
      <p role="status">
        Alphabetical · {(offset + 1).toLocaleString()} To {end.toLocaleString()} Of{' '}
        {result.total.toLocaleString()}
      </p>
      <ul aria-label="Qualified Players">
        {result.players.map((player, index) => (
          <li key={offset + index}>
            <bdi>{player.name}</bdi>
            {player.self && <strong>You</strong>}
          </li>
        ))}
      </ul>
      {offset > 0 && (
        <button
          type="button"
          className="md-stage__open"
          onClick={() => change(offset - QUALIFIERS_PER_PAGE)}
        >
          Previous Players
        </button>
      )}
      {end < result.total && (
        <button type="button" className="md-stage__open" onClick={() => change(end)}>
          Next Players
        </button>
      )}
    </>
  );
}

export default function MultiDayStagePanel({
  tournamentId,
  status,
}: {
  tournamentId: string;
  status: string | null | undefined;
}) {
  const { view } = useTournamentStageView(tournamentId, status ?? null);
  if (!view || !view.plan) return null;

  const zone = view.plan.timeZone;
  const single = view.plan.ruleVersion === 'multi-day-v1';
  const sources = single
    ? view.stages.filter(
        (stage, index) =>
          stage.stageNo === index + 1 &&
          stage.dayNo === stage.stageNo &&
          stage.stageNo < view.plan!.stageCount &&
          (stage.state === 'bagged' || stage.state === 'closed') &&
          stage.endAfterLevel !== null &&
          view.stages[index + 1]?.stageNo === stage.stageNo + 1
      )
    : [];
  const bagged = isBaggedStatus(view.status);
  const next = view.nextStart;
  const headline = bagged
    ? dayCompleteLabel(view.currentStage?.dayNo)
    : view.currentStage && view.currentStage.state !== 'planned'
      ? `Day ${view.currentStage.dayNo} ${STATE_LABEL[view.currentStage.state]}`
      : `${view.plan.stageCount.toLocaleString()} Day Event`;
  const nextLine = next ? nextDayStartsLabel(next.dayNo, next.scheduledStartUtc, zone) : null;

  return (
    <section className="tl-panel md-stage" aria-label="Multi-Day Schedule">
      <div className="tl-section-head">
        <h3>Stage Schedule</h3>
        <span className="tl-section-note">{headline}</span>
      </div>
      {nextLine && (
        <p className="md-stage__next" role="status">
          {nextLine}
        </p>
      )}
      {single && (
        <p className="md-stage__sub">
          Single Flight · Survive The Final Hands Of Each Day To Carry Your Stack Into The Next Day.
        </p>
      )}
      <ol className="md-stage__days">
        {view.stages.map((stage) => (
          <li key={stage.stageNo} className="md-stage__day">
            <span className="md-stage__dayname">Day {stage.dayNo.toLocaleString()}</span>
            <span className="md-stage__when">{stageWhen(stage, zone)}</span>
            <span className="md-stage__state">{STATE_LABEL[stage.state]}</span>
          </li>
        ))}
      </ol>

      {bagged && view.bag && view.bag.stageNo === view.currentStage?.stageNo && (
        <p className="md-stage__next">
          {view.bag.players.toLocaleString()} {view.bag.players === 1 ? 'Player' : 'Players'}{' '}
          Advanced
        </p>
      )}

      {view.status.toUpperCase() === 'RUNNING' &&
        (view.currentStage?.state === 'running' ||
          view.currentStage?.state === 'day_ending' ||
          view.currentStage?.state === 'blocked') &&
        view.mySeat &&
        view.mySeat.stageNo === view.currentStage.stageNo && (
          <div className="md-stage__seat">
            <span className="md-stage__label">
              Your Day {view.mySeat.dayNo.toLocaleString()} Seat
            </span>
            <span className="md-stage__value">
              {view.mySeat.tableName ?? 'Your Table'}, Seat{' '}
              {view.mySeat.seatNumber.toLocaleString()}
            </span>
            <OpenTableButton tableId={view.mySeat.tableId} />
          </div>
        )}

      {bagged && view.myBag && view.myBag.stageNo === view.currentStage?.stageNo && (
        <div className="md-stage__bag" aria-label="Your Bag">
          <span className="md-stage__label">Your Bag</span>
          <span className="md-stage__value">{view.myBag.stack.toLocaleString()} Chips</span>
          {view.myBag.bountyHead > 0 && (
            <span className="md-stage__sub">Bounty {view.myBag.bountyHead.toLocaleString()}</span>
          )}
        </div>
      )}

      {bagged && view.chipLeaders.length > 0 && (
        <div className="md-stage__leaders">
          <span className="md-stage__label">Chip Leaders</span>
          <ol className="md-stage__leaderlist" aria-label="Chip Leaders">
            {view.chipLeaders.map((leader) => (
              <li key={leader.rank} className="md-stage__leader">
                <span className="md-stage__rank">{leader.rank.toLocaleString()}</span>
                <span className="md-stage__name">{leader.displayName}</span>
                <span className="md-stage__stack">{leader.stack.toLocaleString()}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {sources.map((stage) => {
        const total = view.bag?.stageNo === stage.stageNo ? view.bag.players : undefined;
        return (
          <QualifierList
            key={JSON.stringify([view.tournamentId, stage.stageNo, total])}
            tournamentId={view.tournamentId}
            stageNo={stage.stageNo}
            total={total}
          />
        );
      })}
    </section>
  );
}

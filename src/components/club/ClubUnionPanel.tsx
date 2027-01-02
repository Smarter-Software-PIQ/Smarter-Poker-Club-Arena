/**
 * THE CLUB AND ITS UNION, on Club Settings, for the owner.
 *
 * One question at a time: join, take the application back, leave, or take that back. Joining and
 * leaving are asked twice because each one changes every player's games. What is left to do before a
 * club can join is the database's own list, in its own order.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { readClubUnionStanding, type ClubUnionStanding } from '../../services/ClubUnionService';
import { unionApi } from '../../services/UnionApiService';
import { reportError } from '../../utils/errorReporter';
import { useToast } from '../common/Toast';
import './ClubUnionPanel.css';

const asked = (at: string) => {
  const when = new Date(at);
  return Number.isNaN(when.getTime())
    ? ''
    : ` On ${when.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
};

export default function ClubUnionPanel({ clubId }: { clubId: string }) {
  const toast = useToast();
  const [standing, setStanding] = useState<ClubUnionStanding | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const arrived = useRef(false);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await readClubUnionStanding(clubId);
      if (mine === generation.current) setStanding(next);
    } catch (error) {
      // Nothing is offered that could not be read.
      if (mine !== generation.current) return;
      setStanding(null);
      reportError(error, 'ClubUnionPanel.load');
    }
  }, [clubId]);

  useEffect(() => {
    const reads = generation;
    setStanding(null);
    setAsking(false);
    setRefused(null);
    void load();
    return () => {
      reads.current++;
    };
  }, [load]);

  /** A notice opens this section, which is not on the page yet when the browser looks for it. */
  const section = useCallback((node: HTMLElement | null) => {
    if (!node || arrived.current || window.location.hash !== '#settings-union') return;
    arrived.current = true;
    node.scrollIntoView?.({ block: 'start' });
  }, []);

  if (!standing) return null;
  const { union, inUnion, application, leaveRequest, toDo, reviewNote } = standing;
  const waiting = inUnion
    ? leaveRequest?.status === 'pending'
      ? leaveRequest
      : null
    : application?.status === 'pending'
      ? application
      : null;
  const declined = inUnion ? leaveRequest?.status === 'denied' : application?.status === 'rejected';

  const act = async (run: () => Promise<unknown>, said: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setRefused(null);
    try {
      await run();
      toast.success(said);
      setAsking(false);
    } catch (error) {
      setRefused(error instanceof Error ? error.message : 'That Could Not Be Sent');
    } finally {
      inFlight.current = false;
      setBusy(false);
      void load();
    }
  };

  const ask = () =>
    act(
      () => (inUnion ? unionApi.requestLeave(union.id, clubId) : unionApi.apply(union.id, clubId)),
      inUnion ? 'Your Request To Leave Was Sent' : `Your Application To ${union.name} Was Sent`
    );
  const takeBack = () =>
    act(
      () => unionApi.withdraw(union.id, clubId, inUnion ? 'leave' : 'application'),
      inUnion ? 'Your Club Stays In The Union' : 'Your Application Was Taken Back'
    );

  return (
    <section
      ref={section}
      className="settings-section arena-case arena-ops-case club-union"
      aria-labelledby="settings-union"
    >
      <h3 id="settings-union" className="arena-section-title">
        Union
      </h3>

      <p className="club-union__standing">
        <strong>{inUnion ? union.name : waiting ? 'Waiting' : 'On Its Own'}</strong>
        <span>
          {inUnion
            ? waiting
              ? `You Asked To Leave${asked(waiting.at)}`
              : 'This Club Is In The Union'
            : waiting
              ? `You Asked To Join ${union.name}${asked(waiting.at)}`
              : 'This Club Is In No Union'}
        </span>
      </p>

      {declined && !waiting && (
        <p className="club-union__words" role="status">
          {inUnion
            ? `${union.name} Declined Your Last Request To Leave.`
            : `${union.name} Declined Your Last Application.`}
          {!inUnion && reviewNote ? ` Reason: ${reviewNote.replace(/[.!?]*$/, '')}.` : ''} You May
          Ask Again.
        </p>
      )}

      {inUnion ? (
        <p className="club-union__words">
          A Club That Leaves Keeps Its Bank, Members And Agents, And Runs Its Own Games Again. It
          Leaves Between Weeks: After The Union Closes The Week On Monday Morning, And Before Its
          Players Play Again.
        </p>
      ) : (
        <>
          <p className="club-union__words">
            Players Of A Club In {union.name} Sit In The Union’s Games With Every Other Club. The
            Club’s Own Games And Schedules Stop, And Its Horses Go Home.
            {waiting ? ' Horses Stay Off While You Wait.' : ''}
          </p>
          {toDo && !toDo.ready && (
            <>
              <h4 className="club-union__before">Before It Can Join</h4>
              <ol className="club-union__steps">
                {toDo.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
                {toDo.rakeThisWeek && (
                  <li>
                    This Club Has Taken Rake This Week. It Joins After The Week Turns, Monday At
                    12:00 AM Pacific, Before It Deals A Raked Game.
                  </li>
                )}
              </ol>
            </>
          )}
          {toDo?.ready && (
            <p className="club-union__words club-union__ready">
              Nothing Is Left To Do. This Club Is Ready To Join.
            </p>
          )}
        </>
      )}

      <div className="arena-switch settings-inline-keys club-union__keys">
        {waiting ? (
          <button type="button" disabled={busy} onClick={() => void takeBack()}>
            {busy ? 'Taking It Back' : 'Take My Request Back'}
          </button>
        ) : asking ? (
          <>
            <button type="button" disabled={busy} onClick={() => setAsking(false)}>
              {inUnion ? 'Stay In The Union' : 'Not Now'}
            </button>
            <button
              type="button"
              className="club-union__send"
              disabled={busy}
              onClick={() => void ask()}
            >
              {busy ? 'Sending' : inUnion ? 'Yes, Ask To Leave' : 'Yes, Ask To Join'}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setRefused(null);
              setAsking(true);
            }}
          >
            {inUnion ? `Ask To Leave ${union.name}` : `Ask To Join ${union.name}`}
          </button>
        )}
      </div>
      {refused && (
        <p className="club-union__refused" role="alert">
          {refused}
        </p>
      )}
    </section>
  );
}

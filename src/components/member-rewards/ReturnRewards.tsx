/** @jsxImportSource ../../lib/rewardText */
import { useCallback, useEffect, useRef, useState } from 'react';
import { assetRoot, dateCopy, type Lane } from './memberRewards';
import { rewardCall, type ReturnState } from './rewardCalls';
import './RewardEvents.css';

/** Club goals and long-streak marks. Keepsakes only: nothing here pays Diamonds. */
export function ReturnRewards({
  member,
  lane,
  revision,
  onChange,
}: {
  member: string;
  lane: Lane;
  revision: string;
  onChange: () => void;
}) {
  const [state, setState] = useState<ReturnState>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const turn = useRef(0);
  const locked = useRef(false);
  const load = useCallback(
    async (action = 'status', input: Record<string, unknown> = {}) => {
      const mine = ++turn.current;
      const next = await rewardCall<ReturnState>('sp_reward_return_v1', action, input, member);
      if (!Array.isArray(next.clubs) || !Array.isArray(next.marks)) throw new Error('Try Again.');
      if (mine === turn.current) {
        setState(next);
        setFailed(false);
      }
    },
    [member]
  );
  useEffect(() => {
    const turns = turn;
    load().catch(() => setFailed(true));
    return () => {
      turns.current++;
    };
  }, [load, revision]);
  async function collect(action: string, input: Record<string, unknown>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice('');
    try {
      await load(action, input);
      setNotice('Added To Your Collection.');
      onChange();
    } catch (cause) {
      setNotice((cause as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  if (!state)
    return failed ? (
      <p className="mr-caption" role="alert">
        Club Goals Are Unavailable Right Now.{' '}
        <button type="button" onClick={() => void load().catch(() => setFailed(true))}>
          Refresh
        </button>
      </p>
    ) : null;
  if (lane === 'missions')
    return state.switches.missions ? null : (
      <p className="mr-caption" role="status">
        Daily Missions Are Paused Right Now. Your Progress And Your Check-In Are Safe.
      </p>
    );
  const next = state.marks.find((m) => !m.owned);
  if (!state.clubs.length && !next && !state.crests.length) return null;
  return (
    <section className="reward-ops" aria-label="Club Goals And Streak Marks">
      <h3>Club Goals And Streak Marks</h3>
      <span role="status">{notice}</span>
      {state.clubs.map((c) => (
        <article key={c.club + c.week}>
          <small>{dateCopy(c.week) + ' To ' + dateCopy(c.ends)}</small>
          <strong>{c.name}</strong>
          <progress value={Math.min(c.count, c.goal)} max={c.goal} aria-label="Weekly Goal" />
          <p>
            {c.count +
              ' Of ' +
              c.goal +
              (c.ends < state.today
                ? ' Members Checked In That Week.'
                : ' Members Checked In This Week.')}{' '}
            {c.claimed
              ? 'You Have This Crest.'
              : c.reached
                ? c.mine
                  ? 'Goal Reached.'
                  : 'Goal Reached. Check In This Week To Earn The Crest.'
                : c.mine
                  ? 'You Are In. Reach The Goal Together To Earn A Club Crest.'
                  : 'Check In To Be Part Of It.'}
          </p>
          {c.reached && c.mine && !c.claimed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void collect('crest', { club: c.club, week: c.week })}
            >
              Collect Your Club Crest
            </button>
          )}
        </article>
      ))}
      {next && (
        <article>
          <strong>{next.days + ' Days In A Row'}</strong>
          <progress
            value={Math.min(state.best, next.days)}
            max={next.days}
            aria-label={next.days + ' Day Streak Mark'}
          />
          <p>
            {'Your Longest Streak Is ' + state.best + (state.best === 1 ? ' Day.' : ' Days.')}{' '}
            {'A Personal Keepsake Is Waiting At ' + next.days + ' Days.'}
          </p>
          {next.reached && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void collect('mark', { days: next.days })}
            >
              {'Collect Your ' + next.days + ' Day Mark'}
            </button>
          )}
        </article>
      )}
      {state.crests.length > 0 && (
        <details>
          <summary>Your Club Crests · {state.crests.length}</summary>
          {state.crests.map((c, i) => (
            <p key={i}>
              <img
                src={assetRoot + 'honorannual.webp'}
                alt=""
                width="28"
                height="28"
                loading="lazy"
              />{' '}
              {c.name ?? 'Former Club'} · {'Week Of ' + dateCopy(c.week)}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

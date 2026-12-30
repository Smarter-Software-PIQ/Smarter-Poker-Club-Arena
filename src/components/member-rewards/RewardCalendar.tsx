import { useState, useEffect } from 'react';
import { assetRoot, diamondsCopy, type Award, type Pilot } from './memberRewards';
import './RewardCalendar.css';

const chests: Record<number, string> = {
  7: 'game-card-icons/mystery-chest-v1.webp',
  14: 'rewards/daily-v2/legacy/Two-Week-Chest.webp',
  21: 'rewards/daily-v2/legacy/Three-Week-Chest.webp',
  28: 'game-card-icons/mystery-chest-cobalt-v1.webp',
  30: 'rewards/daily-v2/legacy/Thirty-Day-Chest.webp',
};
function chest(day: number) {
  return import.meta.env.BASE_URL + chests[day];
}
export function RewardCountdown({ resetAt }: { resetAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.ceil((Date.parse(resetAt) - now) / 1000);
  if (!Number.isFinite(left) || left <= 0) return <span>Refresh For Today’s Rewards</span>;
  return (
    <time dateTime={resetAt}>
      {[Math.floor(left / 3600), Math.floor(left / 60) % 60, left % 60]
        .map((v) => String(v).padStart(2, '0'))
        .join(':')}
    </time>
  );
}
/** Whole reward dates since the last check-in, while today's is still unclaimed. */
export function daysAway(state: Pick<Pilot, 'date' | 'claimed' | 'history'>) {
  const dates = (state.history ?? []).map((row) => row.date).sort();
  const last = dates[dates.length - 1];
  if (state.claimed || !last) return 0;
  return Math.round((Date.parse(state.date) - Date.parse(last)) / 86400000);
}
export function RewardCalendar({
  state,
  award,
  inspect,
  history,
}: {
  state: Pilot;
  award: (key: string) => Award | undefined;
  inspect: (item: Award, n: number) => void;
  history: () => void;
}) {
  const calendar = state.calendar;
  if (!calendar) return null;
  const done = calendar.slot - Number(!state.claimed);
  const tomorrow = calendar.slot < 30 ? award(calendar.items[calendar.slot]) : undefined;
  const next = [7, 14, 21, 28, 30].find((n) => n > done);
  const away = daysAway(state);
  return (
    <>
      {away >= 7 && (
        <p className="mr-caption" role="status">
          Welcome Back. Your Collection Is Safe And Resumes At Day {calendar.slot}.
        </p>
      )}
      <div className="reward-run">
        <strong>{calendar.streak} Day Streak</strong>
        <span>
          {state.protection?.automatic
            ? 'VIP Protection'
            : state.protection?.held
              ? '1 Freeze'
              : 'No Freeze'}
        </span>
      </div>
      {tomorrow && (
        <p className="mr-caption">
          Tomorrow · {chests[calendar.slot + 1] ? 'Mystery Chest · ' : ''}
          {tomorrow.label}
        </p>
      )}
      <section className="reward-next arena-meter">
        <div>
          <strong>{next ? 'Next Mystery Chest' : 'Collection Complete'}</strong>
          <div>
            {next ? 'Day ' + next + ' · ' + done + ' / ' + next : 'New Collection Tomorrow'}
          </div>
          <progress aria-label="Chest Progress" value={done} max={next ?? 30} />
        </div>
        <img src={chest(next ?? 30)} alt="" />
      </section>
      <section className="reward-collection">
        <h2 className="arena-section-title">
          30-Day Rewards{' '}
          <button type="button" onClick={history}>
            Reward History ›
          </button>
        </h2>
        <div className="reward-days">
          {calendar.items.map((id, i) => {
            const n = i + 1,
              item = award(id),
              received = n <= done,
              today = n === calendar.slot;
            return (
              <button
                key={n}
                type="button"
                className="arena-meter"
                aria-current={today ? 'date' : undefined}
                aria-label={
                  'Day ' +
                  n +
                  ' · ' +
                  (chests[n] ? 'Mystery Chest · ' : '') +
                  (item?.label ?? 'Unavailable') +
                  (received ? ' · Claimed' : today ? ' · Today' : ' · Preview')
                }
                disabled={!item}
                onClick={() => item && inspect(item, state.day - calendar.slot + n)}
              >
                <b>{n}</b>
                {item && (
                  <img
                    loading="lazy"
                    decoding="async"
                    alt=""
                    src={chests[n] ? chest(n) : assetRoot + item.art + '.webp'}
                  />
                )}
                {received && <span aria-hidden="true">✓</span>}
              </button>
            );
          })}
        </div>
        <p className="mr-caption">
          Miss A Day? Your Next Prize Waits. An Unprotected Miss Resets Only Your Streak. After Day
          30 A New Collection Starts.
        </p>
      </section>
    </>
  );
}
export function CheckInHero({ state, item }: { state: Pilot; item?: Award }) {
  const paid = state.terms?.checkIn?.diamonds;
  const offer = state.funded ? state.terms?.offer : 0;
  return (
    <div className="reward-banner" data-earned={state.claimed}>
      <div>
        <b>Day {state.calendar?.slot}</b>
        <strong>
          {paid ? diamondsCopy(paid) + ' Paid' : offer ? diamondsCopy(offer) : 'Item Reward'}
        </strong>
        <span>{item?.label}</span>
        {state.claimed && (
          <div>
            Next Claim In <RewardCountdown resetAt={state.resetAt} />
          </div>
        )}
      </div>
      {state.calendar && chests[state.calendar.slot] ? (
        <img alt="" src={chest(state.calendar.slot)} />
      ) : (
        <span className="reward-gift" aria-hidden="true" />
      )}
    </div>
  );
}

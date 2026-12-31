import type { PrizePlacesState } from '../../hooks/useLeaderboardPrizePlaces';
import type { LeaderboardMetric } from '../../services/LeaderboardService';
import { compactChips } from '../../utils/format';
import { chicagoBoundary, chicagoTurnover } from '../../utils/chicagoBoundary';
import './LeaderboardPrizePlaces.css';

function ordinal(place: number): string {
  const tens = place % 100;
  if (tens >= 11 && tens <= 13) return `${place}th`;
  return `${place}${['th', 'st', 'nd', 'rd'][place % 10] ?? 'th'}`;
}

/** What a player still needs, in the unit the board counts. */
function needed(metric: LeaderboardMetric, gap: number): string {
  const count = Math.max(1, Math.ceil(gap));
  const n = count.toLocaleString('en-US');
  switch (metric) {
    case 'hands_played':
      return `${n} ${count === 1 ? 'Hand' : 'Hands'}`;
    case 'tournaments_won':
      return `${n} Tournament ${count === 1 ? 'Win' : 'Wins'}`;
    case 'profit':
      return `${gap.toLocaleString('en-US', { maximumFractionDigits: 2 })} Chips Of Profit`;
    default:
      return `${gap.toLocaleString('en-US', { maximumFractionDigits: 2 })} Points`;
  }
}

export function LeaderboardPrizePlaces({
  state,
  currentUserId,
}: {
  state: PrizePlacesState;
  currentUserId?: string;
}) {
  const { places, standing, winners } = state;
  const me = standing?.me;
  const progress = (() => {
    if (!standing || !me) return null;
    if (!me.eligible) return null;
    if (me.place === 1) return 'You Are In 1st Place.';
    const inPrizes = Boolean(me.amount && me.amount > 0 && me.place);
    const lead = inPrizes ? `You Are In ${ordinal(me.place as number)} Place. ` : '';
    if (me.nextPlace == null || me.nextValue == null || !me.nextAmount) {
      return me.openPlaces > 0 && !inPrizes
        ? 'A Prize Place Is Open. Play A Hand To Take It.'
        : lead.trim() || null;
    }
    if (!inPrizes && me.openPlaces > 0) return 'A Prize Place Is Open. Play A Hand To Take It.';
    return `${lead}${needed(standing.metric, me.nextValue - (me.value ?? 0))} From ${ordinal(me.nextPlace)} Place And ${compactChips(me.nextAmount)} Chips.`;
  })();

  return (
    <>
      {standing && (
        <section className="lb-prize-places lb-metallic-panel vip-panel" aria-label="Prize Places">
          <span className="lb-prize-program-kicker">In The Prizes Right Now</span>
          {progress && (
            <p className="lb-prize-places-progress" role="status">
              {progress}
            </p>
          )}
          {places.length === 0 ? (
            <p className="lb-prize-places-empty">
              No Hands Played Yet This Round. Every Prize Is Open.
            </p>
          ) : (
            <ol className="lb-prize-places-list">
              {places.map((place) => (
                <li key={place.userId} className={place.userId === currentUserId ? 'is-self' : ''}>
                  <span className="lb-prize-places-rank">{ordinal(place.place)}</span>
                  <span className="lb-prize-places-name">{place.username}</span>
                  <strong>{compactChips(place.amount)} Chips</strong>
                </li>
              ))}
            </ol>
          )}
          <span className="lb-prize-places-close">
            Closes {chicagoBoundary(standing.periodEnd)} Chicago Time
          </span>
        </section>
      )}
      {winners && winners.winners.length > 0 && (
        <section className="lb-prize-places lb-metallic-panel vip-panel" aria-label="Last Winners">
          <span className="lb-prize-program-kicker">
            {winners.period === 'weekly' ? "Last Week's Winners" : "Last Month's Winners"}
          </span>
          <ol className="lb-prize-places-list">
            {winners.winners.map((winner) => (
              <li key={winner.userId} className={winner.userId === currentUserId ? 'is-self' : ''}>
                <span className="lb-prize-places-rank">{ordinal(winner.place)}</span>
                <span className="lb-prize-places-name">{winner.username}</span>
                <strong>{compactChips(winner.amount)} Chips</strong>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

export function LeaderboardPrizeRules({
  metricLabel,
  unionBoard,
  fundingLabel,
  underfunded,
}: {
  metricLabel: string;
  unionBoard: boolean;
  fundingLabel: string;
  underfunded: boolean;
}) {
  const turnover = chicagoTurnover();
  return (
    <ul className="lb-prize-rules" role="list" aria-label="Prize Rules">
      <li>{`Ranked By ${metricLabel} Across Each Weekly And Monthly Round.`}</li>
      {unionBoard && (
        <>
          <li>Prizes Go To Real Players Who Are Active In A Club Of This Union.</li>
          <li>House And Staff Accounts Can Appear In The Rankings But Never Win A Prize.</li>
          <li>Each Prize Goes To The Next Best Placed Player Who Can Win It.</li>
        </>
      )}
      <li>{`Weeks Run Saturday ${turnover} To Saturday ${turnover} Chicago Time. Months Turn Over At ${turnover} On Their Last Day.`}</li>
      <li>Weekly Prizes Pay Monday At 2:00 AM Chicago Time.</li>
      <li>Tied Places Share Their Occupied Prizes.</li>
      {unionBoard && (
        <li>
          An Account Under Review Is Paid When Its Review Clears. Everyone Else Is Paid On Time.
        </li>
      )}
      <li>Rule Changes Start With The Next Round.</li>
      <li>
        {underfunded
          ? `Paid From ${fundingLabel} After The Round Closes, Once It Covers The Published Prizes.`
          : `Paid From ${fundingLabel} After The Round Closes.`}
      </li>
      <li>Prize Marks A Planned Amount While A Round Is Live. Paid Marks A Verified Receipt.</li>
    </ul>
  );
}

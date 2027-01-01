import { useCallback, useEffect, useRef, useState } from 'react';
import {
  claimMicroTasksChipMilestone,
  readMicroTasksChipMilestones,
  readMicroTasksComeback,
  readMicroTasksLeaderboard,
  readMicroTasksSpendOptions,
  setMicroTasksComebackOptOut,
  setMicroTasksLeaderboardPrivacy,
  spendMicroTasksDiamonds,
  type ChipMilestone,
  type ComebackNudge,
  type LeaderboardRow,
  type SpendOption,
} from '../../lib/microTasksPlayer';
import { playerDisplayName } from '../../utils/playerDisplayName';
import './ClubPromotions.css';

function Retry({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className="club-offers-retry">
      {words}
      <button type="button" onClick={onRetry}>
        Retry This List
      </button>
    </div>
  );
}

export default function MicroTasksPlayerPanel({
  userId,
  onOpenOffer,
}: {
  userId: string;
  onOpenOffer?: (offerId: string) => void;
}) {
  const [leaders, setLeaders] = useState<LeaderboardRow[]>([]);
  const [optOut, setOptOut] = useState(false);
  const [leaderStatus, setLeaderStatus] = useState('loading');
  const [leaderError, setLeaderError] = useState('');
  const [spend, setSpend] = useState<SpendOption[]>([]);
  const [spendStatus, setSpendStatus] = useState('loading');
  const [spendError, setSpendError] = useState('');
  const [spendNote, setSpendNote] = useState('');
  const [spendHref, setSpendHref] = useState('');
  const [milestones, setMilestones] = useState<ChipMilestone[]>([]);
  const [mileStatus, setMileStatus] = useState('loading');
  const [mileError, setMileError] = useState('');
  const [mileNote, setMileNote] = useState('');
  const [nudge, setNudge] = useState<ComebackNudge | null>(null);
  const [comeStatus, setComeStatus] = useState('loading');
  const [comeError, setComeError] = useState('');
  const [comeOptOut, setComeOptOut] = useState(false);
  // One purchase at a time: every press is a new request, so a second tap would pay twice.
  const [buying, setBuying] = useState(false);
  const buyingNow = useRef(false);
  const buy = <Answer extends { ok: boolean; error: string }>(
    ask: () => Promise<Answer>,
    done: (answer: Answer) => void
  ) => {
    if (buyingNow.current) return;
    buyingNow.current = true;
    setBuying(true);
    void ask()
      .then(done)
      .finally(() => {
        buyingNow.current = false;
        setBuying(false);
      });
  };

  const loadLeaders = useCallback(async () => {
    setLeaderStatus('loading');
    const answer = await readMicroTasksLeaderboard();
    setLeaders(answer.rows);
    setOptOut(answer.optOut);
    setLeaderStatus(answer.status);
    setLeaderError(answer.error);
  }, []);

  const loadSpend = useCallback(async () => {
    setSpendStatus('loading');
    const answer = await readMicroTasksSpendOptions();
    setSpend(answer.options);
    setSpendStatus(answer.status);
    setSpendError(answer.error);
  }, []);

  const loadMiles = useCallback(async () => {
    setMileStatus('loading');
    const answer = await readMicroTasksChipMilestones();
    setMilestones(answer.milestones);
    setMileStatus(answer.status);
    setMileError(answer.error);
  }, []);

  const loadComeback = useCallback(async () => {
    setComeStatus('loading');
    const answer = await readMicroTasksComeback();
    setNudge(answer.nudge);
    setComeOptOut(answer.optOut);
    setComeStatus(answer.status);
    setComeError(answer.error);
  }, []);

  useEffect(() => {
    void loadLeaders();
    void loadSpend();
    void loadMiles();
    void loadComeback();
  }, [userId, loadLeaders, loadSpend, loadMiles, loadComeback]);

  return (
    <div className="micro-player-panel">
      {comeStatus === 'ready' && nudge && !comeOptOut && (
        <section className="micro-comeback" aria-label="Comeback Reminder">
          <p>
            {nudge.words ||
              (nudge.diamondsRemaining !== null
                ? `You're 1 Step From ${nudge.diamondsRemaining.toLocaleString('en-US')} Diamonds`
                : nudge.title)}
          </p>
          {nudge.offerId && onOpenOffer && (
            <button type="button" onClick={() => onOpenOffer(nudge.offerId)}>
              Continue Task
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void setMicroTasksComebackOptOut(true).then((answer) => {
                if (answer.ok) {
                  setComeOptOut(true);
                  setNudge(null);
                } else setComeError(answer.error);
              });
            }}
          >
            Stop These Reminders
          </button>
        </section>
      )}
      {(comeStatus === 'unavailable' || comeStatus === 'error') && comeError && (
        <Retry words={comeError} onRetry={() => void loadComeback()} />
      )}

      <section className="micro-leaders" aria-label="Weekly Top Earners">
        <h3 className="micro-subhead">Weekly Top Earners</h3>
        <p>Diamonds Earned From Micro Tasks. Usernames Only.</p>
        <label className="micro-leaders__opt">
          <input
            type="checkbox"
            checked={optOut}
            onChange={(event) => {
              const next = event.target.checked;
              void setMicroTasksLeaderboardPrivacy(next).then((answer) => {
                if (answer.ok) {
                  setOptOut(answer.optOut);
                  void loadLeaders();
                } else setLeaderError(answer.error);
              });
            }}
          />
          Hide My Name On This Board
        </label>
        {leaderStatus === 'loading' && <div role="status">Reading Weekly Top Earners</div>}
        {(leaderStatus === 'unavailable' || leaderStatus === 'error') && (
          <Retry
            words={leaderError || 'Weekly Top Earners Could Not Be Loaded'}
            onRetry={() => void loadLeaders()}
          />
        )}
        {leaderStatus === 'empty' && <div role="status">No Weekly Top Earners Yet</div>}
        {leaderStatus === 'ready' && (
          <ol className="micro-leaders__list">
            {leaders.map((row) => {
              const name = playerDisplayName(row);
              return (
                <li key={`${row.rank}-${name}`}>
                  <span>
                    {row.rank}. {name}
                  </span>
                  <b>{row.diamonds.toLocaleString('en-US')} Diamonds</b>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="micro-spend" aria-label="Spend Diamonds">
        <h3 className="micro-subhead">Spend Diamonds</h3>
        <p>Chips, Kings Club Perks And Prize Tournament Entries.</p>
        {spendStatus === 'loading' && <div role="status">Reading Diamond Spending Options</div>}
        {(spendStatus === 'unavailable' || spendStatus === 'error') && (
          <Retry
            words={spendError || 'Diamond Spending Options Could Not Be Loaded'}
            onRetry={() => void loadSpend()}
          />
        )}
        {spendStatus === 'empty' && <div role="status">No Diamond Spending Options Right Now</div>}
        {spendNote && (
          <p role="status">
            {spendNote} {spendHref && <a href={spendHref}>Open That Page</a>}
          </p>
        )}
        {spendStatus === 'ready' && (
          <ul className="micro-spend__list">
            {spend.map((option) => (
              <li key={option.id}>
                <span>
                  {option.title} · {option.diamonds.toLocaleString('en-US')} Diamonds
                  {option.chips !== undefined
                    ? ` · ${option.chips.toLocaleString('en-US')} Chips`
                    : ''}
                </span>
                <button
                  type="button"
                  disabled={buying}
                  onClick={() =>
                    buy(
                      () => spendMicroTasksDiamonds(option.id),
                      (answer) => {
                        setSpendNote(
                          answer.ok
                            ? answer.note || 'Your Diamonds Were Spent.'
                            : answer.error || 'Try Again.'
                        );
                        setSpendHref(answer.href);
                        if (answer.ok) void loadSpend();
                      }
                    )
                  }
                >
                  Spend {option.diamonds.toLocaleString('en-US')} Diamonds
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="micro-chip-miles" aria-label="Diamonds To Chips Milestones">
        <h3 className="micro-subhead">Diamonds To Chips Milestones</h3>
        {mileStatus === 'loading' && <div role="status">Reading Chip Milestones</div>}
        {(mileStatus === 'unavailable' || mileStatus === 'error') && (
          <Retry
            words={mileError || 'Chip Milestones Could Not Be Loaded'}
            onRetry={() => void loadMiles()}
          />
        )}
        {mileStatus === 'empty' && <div role="status">No Chip Milestones Right Now</div>}
        {mileNote && <p role="status">{mileNote}</p>}
        {mileStatus === 'ready' && (
          <ul className="micro-chip-miles__list">
            {milestones.map((level) => (
              <li key={level.id}>
                <span>
                  {level.title}: {level.diamonds.toLocaleString('en-US')} Diamonds For{' '}
                  {level.chips.toLocaleString('en-US')} Chips
                </span>
                {level.claimed ? (
                  <b>Claimed</b>
                ) : (
                  <button
                    type="button"
                    disabled={buying}
                    onClick={() =>
                      buy(
                        () => claimMicroTasksChipMilestone(level.id),
                        (answer) => {
                          setMileNote(
                            answer.ok ? 'Your Milestone Was Claimed.' : answer.error || 'Try Again.'
                          );
                          if (answer.ok) void loadMiles();
                        }
                      )
                    }
                  >
                    Claim
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

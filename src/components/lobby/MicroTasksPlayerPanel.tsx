import { useCallback, useEffect, useRef, useState } from 'react';
import {
  claimMicroTasksChipMilestone,
  readMicroTasksChipMilestones,
  readMicroTasksLeaderboard,
  readMicroTasksSpendOptions,
  setMicroTasksLeaderboardPrivacy,
  spendMicroTasksDiamonds,
  type ChipMilestonesRead,
  type LeaderboardRead,
  type PlayerReadStatus,
  type SpendRead,
} from '../../lib/microTasksPlayer';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { ArenaRow, ArenaState } from '../ops/ArenaOps';
import './ClubPromotions.css';

const figure = (amount: number) => amount.toLocaleString('en-US');

/** A list that has no rows to draw: still reading, nothing there, or not read. */
function ListState({
  status,
  reading,
  empty,
  error,
  onRetry,
}: {
  status: PlayerReadStatus | undefined;
  reading: string;
  empty: string;
  error?: string;
  onRetry: () => void;
}) {
  if (!status) return <ArenaState tone="loading" title={reading} />;
  if (status === 'empty') return <ArenaState tone="empty" title={empty} />;
  if (status === 'signed_out') return <ArenaState tone="empty" title="Sign In Again To See This" />;
  return (
    <ArenaState
      tone="error"
      title={error || 'This List Could Not Be Loaded'}
      actions={
        <button type="button" onClick={onRetry}>
          Retry This List
        </button>
      }
    />
  );
}

/** What a player does with Diamonds from tasks. It sits under the tasks: the tasks come first. */
export default function MicroTasksPlayerPanel({ userId }: { userId: string }) {
  const [board, setBoard] = useState<LeaderboardRead>();
  const [boardNote, setBoardNote] = useState('');
  const [spend, setSpend] = useState<SpendRead>();
  const [miles, setMiles] = useState<ChipMilestonesRead>();
  // What the last press answered, on the row that was pressed.
  const [answered, setAnswered] = useState({ id: '', words: '', href: '' });
  // One purchase at a time: every press is a new request, so a second tap would pay twice.
  const [buying, setBuying] = useState(false);
  const buyingNow = useRef(false);

  const loadBoard = useCallback(async () => setBoard(await readMicroTasksLeaderboard()), []);
  const loadSpend = useCallback(async () => setSpend(await readMicroTasksSpendOptions()), []);
  const loadMiles = useCallback(async () => setMiles(await readMicroTasksChipMilestones()), []);

  useEffect(() => {
    void loadBoard();
    void loadSpend();
    void loadMiles();
  }, [userId, loadBoard, loadSpend, loadMiles]);

  const buy = async (
    id: string,
    ask: () => Promise<{ ok: boolean; error: string; href?: string; note?: string }>,
    done: string
  ) => {
    if (buyingNow.current) return;
    buyingNow.current = true;
    setBuying(true);
    setAnswered({ id: '', words: '', href: '' });
    try {
      const answer = await ask();
      setAnswered({
        id,
        words: answer.ok ? answer.note || done : answer.error || 'Try Again.',
        href: answer.href ?? '',
      });
      if (answer.ok) void loadMiles();
    } finally {
      buyingNow.current = false;
      setBuying(false);
    }
  };
  const answerOn = (id: string) =>
    answered.id === id ? (
      <span role="status">
        {answered.words} {answered.href && <a href={answered.href}>Open That Page</a>}
      </span>
    ) : null;

  return (
    <>
      <section className="arena-case arena-ops-case" aria-label="Weekly Top Earners">
        <h2 className="arena-section-title">
          Weekly Top Earners<small>From Tasks This Week</small>
        </h2>
        {board?.status === 'ready' ? (
          <ol className="arena-ops-rows">
            {board.rows.map((row) => (
              <li key={row.rank}>
                <ArenaRow
                  index={row.rank}
                  title={playerDisplayName(row)}
                  signal={`${figure(row.diamonds)} Diamonds`}
                />
              </li>
            ))}
          </ol>
        ) : (
          <ListState
            status={board?.status}
            reading="Reading Weekly Top Earners"
            empty="No Weekly Top Earners Yet"
            error={board?.error}
            onRetry={() => void loadBoard()}
          />
        )}
        {(board?.status === 'ready' || board?.status === 'empty') && (
          <div className="arena-switch">
            <button
              type="button"
              aria-pressed={board.optOut}
              onClick={() => {
                void setMicroTasksLeaderboardPrivacy(!board.optOut).then((answer) => {
                  setBoardNote(answer.error);
                  if (answer.ok) void loadBoard();
                });
              }}
            >
              {board.optOut ? 'My Name Is Hidden On This Board' : 'Hide My Name On This Board'}
            </button>
          </div>
        )}
        {boardNote && <div role="alert">{boardNote}</div>}
      </section>

      <section className="arena-case arena-ops-case" aria-label="Spend Diamonds">
        <h2 className="arena-section-title">
          Spend Diamonds<small>Chips, Perks, Entries</small>
        </h2>
        {spend?.status === 'ready' ? (
          <ul className="arena-ops-rows">
            {spend.options.map((option) => (
              <li key={option.id} className="arena-ledger-row arena-ops-row">
                <span className="arena-ops-row__copy">
                  <strong>{option.title}</strong>
                  <small>{answerOn(option.id) ?? `${figure(option.diamonds)} Diamonds`}</small>
                </span>
                <span className="arena-switch micro-buy">
                  <button
                    type="button"
                    disabled={buying}
                    aria-label={
                      option.kind === 'chips'
                        ? `Spend ${figure(option.diamonds)} Diamonds`
                        : `See ${option.title}`
                    }
                    onClick={() =>
                      void buy(
                        option.id,
                        () => spendMicroTasksDiamonds(option.id),
                        'Your Diamonds Were Spent.'
                      )
                    }
                  >
                    {/* Only chips are bought here. The rest have their own page. */}
                    {option.kind === 'chips' ? `Spend ${figure(option.diamonds)}` : 'See It'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <ListState
            status={spend?.status}
            reading="Reading Diamond Spending Options"
            empty="No Diamond Spending Options Right Now"
            error={spend?.error}
            onRetry={() => void loadSpend()}
          />
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-label="Diamonds To Chips Milestones">
        <h2 className="arena-section-title">
          Diamonds To Chips Milestones
          {miles?.earned != null && <small>{figure(miles.earned)} Earned From Tasks</small>}
        </h2>
        {miles?.status === 'ready' ? (
          <ul className="arena-ops-rows">
            {miles.milestones.map((level) => (
              <li key={level.id} className="arena-ledger-row arena-ops-row">
                <span className="arena-ops-row__copy">
                  <strong>
                    {figure(level.diamonds)} Diamonds For {figure(level.chips)} Promo{' '}
                    {level.chips === 1 ? 'Chip' : 'Chips'}
                  </strong>
                  <small>
                    {answerOn(level.id) ??
                      (level.claimed
                        ? 'You Used This One'
                        : level.unlocked
                          ? 'Open To You, Once'
                          : `Opens At ${figure(level.earned)} Earned From Tasks`)}
                  </small>
                </span>
                {level.unlocked && !level.claimed ? (
                  <span className="arena-switch micro-buy">
                    <button
                      type="button"
                      disabled={buying}
                      aria-label={`Claim ${figure(level.chips)} Promo Chips For ${figure(level.diamonds)} Diamonds`}
                      onClick={() =>
                        void buy(
                          level.id,
                          () => claimMicroTasksChipMilestone(level.id),
                          'Your Milestone Was Claimed.'
                        )
                      }
                    >
                      Claim
                    </button>
                  </span>
                ) : (
                  <b className="micro-state">{level.claimed ? 'Claimed' : 'Locked'}</b>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ListState
            status={miles?.status}
            reading="Reading Chip Milestones"
            empty="No Chip Milestones Right Now"
            error={miles?.error}
            onRetry={() => void loadMiles()}
          />
        )}
      </section>
    </>
  );
}

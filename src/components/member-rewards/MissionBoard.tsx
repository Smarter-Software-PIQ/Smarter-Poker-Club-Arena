/** @jsxImportSource ../../lib/rewardText */
import { ConnectedMission } from './ConnectedMission';
import { PersonalMission } from './PersonalMission';
import { allDrills, type ConnectedTask } from './missionDrills';
import { useState } from 'react';
import { assetRoot, diamondsCopy, type Pilot, type PracticeTask } from './memberRewards';
import { RewardCountdown } from './RewardCalendar';

// Each option explains the specific trade-off. Both lines are legal and earn
// the same progress. There is no required answer or incentive to wager.
const practiceReview = [
  {
    Check: 'Keep Weaker Hands In And Protect Your Checking Range.',
    Bet: 'Weaker Aces Can Call For Value.',
  },
  {
    Check: 'Take A Free Turn When Checked To. A King Or Eight Makes Your Straight.',
    Bet: 'A Semi-Bluff Can Win Now Or Improve On The Turn.',
  },
  {
    Check: 'Leave Room To Check-Raise If The Button Bets.',
    Bet: 'Build A Pot Against Kings, Pairs And Straight Draws.',
  },
  {
    Check: 'See The Next Card For Free With A Draw To The Nut Flush.',
    Bet: 'Pressure Unpaired Hands While Keeping Your Flush Outs.',
  },
  {
    Check: 'Disguise The Straight, But Another Broadway Card Can Slow The Action.',
    Bet: 'Target Two Pair, Sets And Draws While You Have The Nuts.',
  },
];

const activities = {
  replay: {
    title: 'Replay A Hand',
    art: 'replaypack',
    steps: [
      ['Flop · A♠ K♠', 'Q♠  8♠  3♦', 'Nine Spades Complete Your Flush.'],
      ['Turn · A♠ K♠', 'Q♠  8♠  3♦  9♥', 'One Card To Come. The Flush Draw Is Still Live.'],
      ['River · A♠ K♠', 'Q♠  8♠  3♦  9♥  2♠', 'Ace-High Flush. Both Hole Cards Play.'],
    ],
  },
  practice: {
    title: 'Play 5 Practice Hands',
    art: 'midnightdeck',
    steps: [
      ['A♠ K♦ · Button', '2♦  8♥  A♣', 'Top Pair With A King Kicker'],
      ['J♣ 10♣ · Cutoff', 'Q♦  9♣  3♠', 'Open-Ended Straight Draw'],
      ['7♥ 7♣ · Big Blind', 'K♣  7♠  5♦', 'A Set Of Sevens'],
      ['A♣ 5♣ · Button', '2♣  K♣  8♦', 'Nut Flush Draw'],
      ['Q♠ J♦ · Cutoff', '10♦  9♣  K♥', 'King-High Straight'],
    ],
  },
  lesson: {
    title: 'Finish A Lesson',
    art: 'positionnotes',
    steps: [
      ['Position', 'Button', 'After The Flop You Act Last When You Have The Button.'],
      [
        'Information',
        'Watch The Action',
        'A Check Or Bet Gives You More Information Before You Act.',
      ],
      [
        'Hand Review',
        'Compare Seats',
        'Replay The Same Hand From The Blinds To See Who Acts First.',
      ],
    ],
  },
  odds: {
    title: 'Practice Pot Odds',
    art: 'positionpin',
    steps: [
      [
        'Pot 60 · Facing 20',
        '20 ÷ (60 + 20)',
        'Calling 20 Makes A Final Pot Of 80. Break-Even Equity Is 25% Before Rake.',
      ],
      [
        'Pot 90 · Facing 30',
        '30 ÷ (90 + 30)',
        'The Price Is The Same. A Call Needs 25% Equity Before Rake.',
      ],
    ],
  },
};
// Made from the player's own records. The server writes the question and checks the answer.
const personal = {
  hand: { title: 'Review Your Hand', art: 'replaypack' },
  stats: { title: 'Check Your Statistics', art: 'sessionnotes' },
  club: { title: 'Follow Your Club', art: 'watch' },
};
const isPersonal = (key: string): key is keyof typeof personal => key in personal;
export function MissionBoard({
  state,
  busy,
  advance,
  history,
  member,
  refresh,
}: {
  member?: string;
  refresh?: () => void;
  state: Pilot;
  busy: boolean;
  advance: (task: PracticeTask, swap: boolean, proof?: string) => void;
  history: () => void;
}) {
  const tasks: (PracticeTask & ConnectedTask)[] = state.practice ?? [];
  const third = tasks.find((task) => task.index === 2);
  const paidProgress = tasks.filter((t) => !t.linked && t.step === t.goal).length;
  const [open, setOpen] = useState<number | null>(null);
  const [swap, setSwap] = useState(false);
  const count = tasks.filter((t) => t.step === t.goal).length;
  const active = tasks.find((t) => t.index === open && t.step < t.goal);
  const week = state.weeklyChests ?? 0;
  const own = active && isPersonal(active.activity) ? active : null;
  const standing = active && !isPersonal(active.activity) ? activities[active.activity] : null;
  const current = active && standing?.steps[active.step];
  const [choice, choose] = useState<{ step: number; move: 'Check' | 'Bet' } | null>(null);
  const result =
    active?.activity === 'practice' && choice?.step === active.step ? choice.move : null;
  return (
    <>
      <div className="reward-banner" data-earned={state.claimed}>
        <div>
          <b>Daily Chest</b>
          <strong>{state.claimed ? 'Chest Earned' : 'Complete Any 2'}</strong>
          {!state.receipt?.diamonds && state.funded && state.terms?.offer ? (
            <div>
              {diamondsCopy(state.terms.offer)} · {Math.min(paidProgress, 2)} / 2 Arena
            </div>
          ) : null}
          {state.claimed && state.receipt?.diamonds ? (
            <div>{diamondsCopy(state.receipt.diamonds)} Paid</div>
          ) : null}
          <progress aria-label="Daily Chest" value={Math.min(count, 2)} max={2} />
          <span>{Math.min(count, 2)} Of 2 · Seal</span>
          <div>
            Resets In <RewardCountdown resetAt={state.resetAt} />
          </div>
        </div>
        <img
          alt=""
          src={import.meta.env.BASE_URL + 'game-card-icons/mystery-chest-cobalt-v1.webp'}
        />
      </div>
      {tasks.length === 0 && <p role="status">Missions Are Unavailable.</p>}
      {tasks.length === 0 && refresh && (
        <div className="arena-switch">
          <button type="button" disabled={busy} onClick={refresh}>
            Check Progress
          </button>
        </div>
      )}
      {tasks.map((t) => {
        const linked = allDrills.find((drill) => drill.id === t.linked);
        const a = isPersonal(t.activity) ? personal[t.activity] : activities[t.activity];
        const done = t.step === t.goal;
        // An activity this page is too old to draw is left out, never a broken page.
        if (!a) return null;
        return (
          <div className="arena-ledger-row reward-task" key={t.index}>
            <img src={assetRoot + a.art + '.webp'} alt="" />
            <div>
              <strong>
                {t.index + 1}. {linked?.title ?? a.title}
              </strong>
              <small>
                {linked
                  ? 'Verified'
                  : done
                    ? 'Arena'
                    : t.step + ' / ' + t.goal + ' · About ' + (t.goal > 3 ? '2 Min' : '1 Min')}{' '}
                ·{' '}
                {done
                  ? 'Completed'
                  : state.claimed
                    ? third?.linked
                      ? 'Arena Progress + Bonus Item'
                      : 'Bonus Item'
                    : 'Daily Chest Progress'}
              </small>
            </div>
            <div className="arena-switch">
              <button
                type="button"
                disabled={busy || done || (swap && t.step > 0)}
                onClick={() => {
                  choose(null);
                  if (swap) {
                    advance(t, true);
                    setSwap(false);
                    setOpen(null);
                  } else setOpen(open === t.index ? null : t.index);
                }}
              >
                {done
                  ? '✓ Done'
                  : swap
                    ? 'Swap'
                    : open === t.index
                      ? 'Close'
                      : t.step
                        ? 'Resume'
                        : 'Start'}
              </button>
            </div>
          </div>
        );
      })}
      {own && (
        <PersonalMission
          key={own.step}
          task={own}
          busy={busy}
          answer={(choice) => advance(own, false, own.activity + ':' + own.step + ':' + choice)}
        />
      )}
      {active && standing && current && (
        <section className="mr-task arena-case" aria-label={standing.title}>
          <strong>{current[0]}</strong>
          <h3>{current[1]}</h3>
          {active.activity === 'practice' && !result && (
            <p>
              {active.step === 2
                ? 'First To Act Against The Button.'
                : 'Checked To You On The Flop.'}{' '}
              Both Lines Count.
            </p>
          )}
          {active.activity === 'practice' && !result ? (
            <div className="arena-switch">
              {(['Check', 'Bet'] as const).map((move) => (
                <button
                  key={move}
                  type="button"
                  disabled={busy}
                  onClick={() => choose({ step: active.step, move })}
                >
                  {move}
                </button>
              ))}
            </div>
          ) : (
            <>
              <p>
                {result && result + ' · '}
                {current[2]}
                {result && '. ' + practiceReview[active.step][result]}
              </p>
              <button
                type="button"
                className="mr-cta"
                disabled={busy}
                onClick={() => {
                  advance(active, false);
                  choose(null);
                }}
              >
                {active.step + 1 === active.goal ? 'Finish' : 'Next'}
              </button>
            </>
          )}
        </section>
      )}
      {!tasks.some((t) => t.swapped) && tasks.some((t) => !t.step) && !state.claimed && (
        <div className="arena-switch">
          <button
            type="button"
            aria-pressed={swap}
            disabled={busy}
            onClick={() => {
              setOpen(null);
              setSwap(!swap);
            }}
          >
            {swap ? 'Cancel Swap' : 'Swap A Mission · Free'}
          </button>
        </div>
      )}
      {third && member && !swap && !active && (
        <ConnectedMission
          key={member + state.date}
          member={member}
          date={state.date}
          task={third}
          busy={busy}
          refresh={refresh}
          apply={(proof) => advance(third, false, proof)}
        />
      )}
      <div className="reward-next">
        <div>
          <strong>Weekly Bonus</strong>
          <div>Earn 5 Daily Chests · {Math.min(week, 5)} / 5</div>
          <progress value={Math.min(week, 5)} max={5} aria-label="Weekly Bonus" />
          <div>{week >= 5 ? 'Reward Earned' : 'Crown Frame Or Alternate Reward'}</div>
        </div>
        <img src={assetRoot + 'crownframe.webp'} alt="" />
      </div>
      <div className="arena-switch">
        <button type="button" onClick={history}>
          Reward History
        </button>
      </div>
    </>
  );
}

/** @jsxImportSource ../../lib/rewardText */
import { AfterClaim } from './AfterClaim';
import { RewardCenter } from './RewardCenter';
import { CollectionMilestone } from './CollectionStudio';
import { RewardEvents, RewardIssue } from './RewardEvents';
import { ReturnRewards } from './ReturnRewards';
import { isChestDay } from './chestDays';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LegacyRewardArchive } from './LegacyRewardArchive';
import { MissionBoard } from './MissionBoard';
import { CheckInHero, RewardCalendar } from './RewardCalendar';
import { RewardStage } from './RewardStage';
import { StudyTool } from './StudyTool';
import { DailyRewardsNav } from '../daily-bonus/DailyRewardsNav';
import ArenaWorkspaceHeader from '../lobby/ArenaWorkspaceHeader';
import { rewardText } from '../../lib/rewardText/translate';
import { checkInEmblem, checkInPanorama } from './checkInArt';
import './memberRewards.css';
import './memberRewardsArena.css';
import './RewardStage.css';
import '../../styles/vipRewards.css';
import { publicOrigin } from '../../lib/appBase';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import {
  assetRoot,
  dateCopy,
  diamondsCopy,
  titleCopy,
  type Action,
  type Award,
  type Catalog,
  type Pilot,
} from './memberRewards';

interface Props {
  member?: string;
  state: Pilot;
  catalog: Catalog;
  wallet?: boolean;
  /** The card is the page: mast, chrome keys and arena cases instead of the panel. */
  arena?: boolean;
  modal?: boolean;
  onClose?: () => void;
  busy: boolean;
  error: string;
  act: (
    action: Action,
    args: { p_item?: string; p_objective?: number; p_answer?: string }
  ) => Promise<void>;
  protect: () => Promise<void>;
  refresh: () => void;
}
function Art({ item, large = false }: { item: Award; large?: boolean }) {
  return (
    <img
      className={large ? 'mr-art' : 'mr-icon'}
      src={assetRoot + item.art + '.webp'}
      alt={item.label}
      decoding="async"
    />
  );
}
function weekMilestone(n: number) {
  return n < 30 ? 30 : n < 60 ? 60 : n < 100 ? 100 : 365 * (Math.floor(n / 365) + 1);
}
export function MemberRewardCard({
  member,
  state,
  catalog,
  wallet,
  arena,
  modal,
  onClose,
  busy,
  error,
  act,
  protect,
  refresh,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<'today' | 'calendar' | 'history'>('today');
  const location = useLocation();
  const clubParam = readClubContextParam(location.search);
  const [shieldDate, setShieldDate] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [objective, setObjective] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [details, setDetails] = useState<Award | null>(null);
  const [engraving, setEngraving] = useState(state.day);
  const dialogArt = useRef<HTMLDialogElement>(null);
  const owner = catalog.index;
  const award = (id: string) => owner.find((row) => row.id === id);
  const items = (ids: string[] | undefined) =>
    (ids || []).map(award).filter((x): x is Award => Boolean(x));
  useEffect(() => {
    const el = dialog.current;
    if (modal && el && !el.open) el.showModal();
    return () => {
      if (el?.open) el.close();
    };
  }, [modal]);
  useEffect(() => {
    const el = dialogArt.current;
    if (details && el && !el.open) el.showModal();
    return () => {
      if (el?.open) el.close();
    };
  }, [details]);
  const receipt = state.receipt;
  const available = items(state.choices),
    recorded = items(receipt?.items);
  const chosen = available.find((i) => i.id === choice) ?? available[0];
  const mission = state.lane === 'missions';
  const badge = award('mission-seal');
  const earned = recorded.find((i) => i.kind === 'Lifetime Milestone') || recorded[0];
  const hero = (state.claimed ? earned : undefined) || (mission ? badge : chosen);
  const dayNumber = state.day.toLocaleString('en-US');
  const tasks = state.tasks || [];
  const terms = state.terms;
  const paid = state.diamonds || receipt?.diamonds || 0;
  const credited = paid > 0;
  // Every amount and limit shown here is read from the server's reward terms. None is spelled in this file.
  const missionOffer = terms?.offer || terms?.mission || 0;
  const reason = receipt?.date === state.date ? receipt.fundingReason : null;
  const pending = mission && !credited && reason === 'issuer_unavailable';
  let receiptStatus = '';
  if (pending) receiptStatus = 'Mission Progress Saved · Diamond Payout Pending';
  else if (reason === 'rolling_cap')
    receiptStatus = 'Mission Progress Saved · Rolling Diamond Limit Reached';
  else if (reason && reason !== 'funded')
    receiptStatus = 'Mission Progress Saved · Diamond Funding Unavailable';
  const fundingStatus = credited
    ? 'Daily Mission Payout Recorded · ' + diamondsCopy(paid)
    : receiptStatus ||
      (state.funded
        ? 'Eligible Mission Payout' + (missionOffer ? ' · ' + diamondsCopy(missionOffer) : '')
        : 'Diamond Funding Is Unavailable For This Reward Date');
  const checkIn = terms?.checkIn;
  const ladderToday = terms?.ladder?.[(terms.streakDay || 1) - 1] || 0;
  let checkInStatus = '';
  if (!mission && terms) {
    if ((checkIn?.diamonds || 0) > 0)
      checkInStatus = 'Check-In Diamonds Recorded · ' + diamondsCopy(checkIn?.diamonds || 0);
    else if (checkIn?.fundingReason === 'issuer_unavailable')
      checkInStatus = 'Check-In Saved · Diamond Payout Pending';
    else if (checkIn?.fundingReason === 'rolling_cap')
      checkInStatus = 'Check-In Saved · Diamond Limit Reached';
    else if (checkIn?.fundingReason && checkIn.fundingReason !== 'funded')
      checkInStatus = 'Check-In Saved · Diamond Funding Unavailable';
    else if (terms.offer > 0)
      checkInStatus =
        'Day ' + terms.streakDay + ' Of 7 · Check-In Pays ' + diamondsCopy(terms.offer);
    else if (ladderToday > 0)
      checkInStatus = 'Day ' + terms.streakDay + ' Of 7 · Diamond Limit Reached';
  }
  const shield = mission ? null : state.protection;
  const lastProtected = [shield?.dates[0]?.date, shield?.covered?.[0]].filter(Boolean).sort().pop();
  let shieldStatus = '';
  if (shield?.willProtect)
    shieldStatus = dateCopy(shield.willProtect) + ' Is Protected When You Check In Today';
  else if (shield?.canBuy)
    shieldStatus = shield.covers
      ? 'You Missed ' +
        dateCopy(shield.covers) +
        // A check-in already paid is not paid again at the higher day, so say so while it matters.
        (checkIn?.diamonds
          ? '. A Streak Shield Forgives It.'
          : '. Protect It Before You Check In Today.')
      : 'A Streak Shield Forgives Your Next Missed Date.';
  else if (shield?.held) shieldStatus = 'Streak Shield Ready For Your Next Missed Date';
  else if (shield?.automatic) shieldStatus = 'VIP Forgives One Missed Date In Any 7';
  else if (shield?.availableOn)
    shieldStatus = 'Next Streak Shield Available ' + dateCopy(shield.availableOn);
  const sealOnly = tasks.some((t) => t.completed && t.source && t.source !== 'daily_v1');
  const active = tasks.find((t) => t.index === objective && !t.completed);
  const closeArt = () => setDetails(null);
  const openTitle = wallet ? 'Wallet Earnings' : mission ? 'Daily Missions' : 'Club Arena Check-In';
  const objectButton = (item: Award, earnedOn?: number) => (
    <button
      key={item.id}
      type="button"
      className="mr-object"
      onClick={() => {
        setEngraving(earnedOn ?? state.day);
        setDetails(item);
      }}
    >
      <Art item={item} />
      <span>{item.label}</span>
    </button>
  );
  function goBack() {
    if (active) {
      setObjective(null);
      setNote('');
    } else if (view !== 'today') setView('today');
    else onClose?.();
  }
  async function submitAnswer(answer: string) {
    if (!active || !answer.trim()) return;
    await act('answer', { p_objective: active.index, p_answer: answer.trim() });
  }
  const meter = (label: string, left: number | null | undefined, limit?: number | null) => (
    <div>
      <small>{label}</small>
      <b>
        {(left ?? 0).toLocaleString('en-US')}
        {limit != null ? ' Of ' + limit.toLocaleString('en-US') : ''} Left
      </b>
    </div>
  );
  const funding = (
    <div className="mr-meters" aria-label="Mission Funding Limits">
      {terms && terms.window7Limit == null
        ? meter('Today', terms.remainingToday, terms.dailyLimit)
        : meter('Rolling 7 Days', state.remaining7, terms?.window7Limit)}
      {meter('Rolling 30 Days', state.remaining30, terms?.window30Limit)}
    </div>
  );
  const chapterDay = 'Chapter ' + state.chapter + ' · Day ' + dayNumber;
  const viewLabel = {
    today: 'Today',
    calendar: 'Calendar',
    history: 'Receipts',
  } as const;
  const tabs = (
    <nav className={arena ? 'arena-switch vip-tiles' : 'mr-tabs'} aria-label="Reward Views">
      {(['today', 'calendar', 'history'] as const).map((x) => (
        <button
          key={x}
          className={arena ? 'vip-tile' : undefined}
          type="button"
          aria-pressed={view === x}
          onClick={() => {
            setView(x);
            setObjective(null);
          }}
        >
          {arena && (
            <img
              alt=""
              src={
                assetRoot +
                {
                  today: mission ? 'missionace' : 'diamonds',
                  calendar: 'watch',
                  history: 'sessionnotes',
                }[x] +
                '.webp'
              }
            />
          )}
          {viewLabel[x]}
        </button>
      ))}
    </nav>
  );
  const readouts = arena && !mission && terms && (
    <dl className="mr-arena__meters">
      <div className="arena-meter">
        <dt>Streak</dt>
        <dd>Day {terms.streakDay} Of 7</dd>
      </div>
      <div className="arena-meter" data-tone="live">
        <dt>{checkIn ? 'Diamonds Paid' : 'Diamonds Today'}</dt>
        <dd>{(checkIn ? checkIn.diamonds : terms.offer).toLocaleString('en-US')}</dd>
      </div>
      <div className="arena-meter">
        <dt>Left In 30 Days</dt>
        <dd>{(state.remaining30 ?? 0).toLocaleString('en-US')}</dd>
      </div>
    </dl>
  );
  const calendar = arena && !mission && state.calendar;
  const board = arena && mission && state.practice;
  const modern = calendar || board;
  const heading = arena ? (
    <>
      <ArenaWorkspaceHeader
        area="challenges"
        panoramaSrc={
          mission
            ? import.meta.env.BASE_URL + 'images/club-management/table-command-hero-v1.webp'
            : checkInPanorama
        }
        emblem={mission ? undefined : <img src={checkInEmblem} alt="" />}
        context={
          calendar
            ? 'Collection ' + Math.ceil(state.day / 30) + ' · Day ' + calendar.slot
            : board
              ? 'Daily Chest'
              : chapterDay
        }
        title={calendar ? 'Daily Check-In' : openTitle}
        summary={
          calendar
            ? 'Claim Once Each Chicago Day. Keep Your Collection When You Miss A Day. Earn A Freeze Every Seven Consecutive Claims If You Have No Protection.'
            : board
              ? 'Any Two Earn A Chest. Two Arena Activities Qualify For Diamonds. Finish All Three For An Item. Five Chests In A Week Earn A Bonus.'
              : mission
                ? 'Any Two Earn A Seal. Two Arena Activities Qualify For Diamonds.'
                : 'Check In Once A Day. The Diamonds Build Over Seven Days In A Row, And Each Day Adds A Club Arena Reward.'
        }
      />
      <DailyRewardsNav current={mission ? 'challenges' : 'bonuses'} say={rewardText} />
      {!modern && (
        <>
          {' '}
          <div
            className="vip-scene"
            data-scene={mission ? 'challenges' : 'bonuses'}
            aria-hidden="true"
          />
          {tabs}
          {readouts}
        </>
      )}
      {modern && view !== 'today' && (
        <div className="arena-switch">
          <button type="button" onClick={goBack}>
            Back To Today
          </button>
        </div>
      )}
    </>
  ) : null;
  const panelHead = (
    <>
      <header className="mr-bar">
        <img
          className="mr-wordmark"
          src={assetRoot + 'interface/wordmark.webp'}
          alt="Smarter.Poker"
          width={125}
          height={32}
        />
        {modal && (
          <button aria-label="Close Reward" onClick={onClose}>
            ×
          </button>
        )}
      </header>
      <p className="mr-eyebrow">{wallet ? 'Wallet · Earn' : chapterDay}</p>
      <h2>{openTitle}</h2>
    </>
  );
  const body = (
    <>
      {error && (
        <div className="mr-error" role="alert">
          <p>{error}</p>
          <button type="button" disabled={busy} onClick={refresh}>
            Refresh Status
          </button>
        </div>
      )}
      {wallet ? (
        <>
          <div className="mr-hero">
            <div>
              <strong>Daily Mission Allowance</strong>
              <p>
                {credited
                  ? 'Your ' +
                    paid.toLocaleString('en-US') +
                    ' Daily Mission ' +
                    (paid === 1 ? 'Diamond Has' : 'Diamonds Have') +
                    ' Been Recorded.'
                  : receiptStatus ||
                    (state.funded
                      ? 'A Qualifying Mission Completion Can Earn ' +
                        (missionOffer ? diamondsCopy(missionOffer) : 'Diamonds') +
                        ' Today.'
                      : 'Your Seal And Collection Progress Are Available On Eligible Activities.')}
              </p>
            </div>
            {award('mission-diamonds') && <Art item={award('mission-diamonds')!} large />}
          </div>
          {funding}
          <Link className="mr-cta" to="/challenges">
            Open Daily Missions
          </Link>
          <Link className="mr-link" to="/bonuses">
            Club Arena Check-In
          </Link>
          <a className="mr-link" href={publicOrigin() + '/hub/daily-rewards?from=wallet'}>
            View World Hub Passport
          </a>
        </>
      ) : (
        <>
          {!arena && tabs}
          {view === 'today' && (
            <>
              {calendar ? (
                <CheckInHero state={state} item={hero} />
              ) : board ? (
                <MissionBoard
                  key={state.date}
                  state={state}
                  busy={busy}
                  history={() => setView('history')}
                  member={member}
                  refresh={refresh}
                  advance={(task, swap, proof) =>
                    void act(swap ? 'swap' : 'step', {
                      p_objective: task.index,
                      p_answer: proof ?? task.activity + ':' + task.step,
                    })
                  }
                />
              ) : (
                <div className="mr-hero">
                  <div>
                    <small>
                      {state.claimed
                        ? 'Receipt Recorded'
                        : mission
                          ? 'Complete Two Objectives'
                          : 'Today’s Arena Reward'}
                    </small>
                    <strong>
                      {hero?.label || (mission ? 'Mission Seal' : 'Club Arena Rewards')}
                    </strong>
                    <p>
                      {state.claimed
                        ? 'Your Receipt Is Saved For This Reward Date.'
                        : mission
                          ? 'Choose Two Distinct Activities For Your Daily Seal.'
                          : state.eligible === false
                            ? 'Join A Club To Collect Arena Check-Ins.'
                            : chosen?.desc || 'Your Reward Is Being Prepared.'}
                    </p>
                  </div>
                  {hero && (
                    <button
                      className="mr-inspect"
                      aria-label={'Inspect ' + hero.label}
                      onClick={() => {
                        setEngraving(state.day);
                        setDetails(hero);
                      }}
                    >
                      <Art item={hero} large />
                    </button>
                  )}
                </div>
              )}
              {calendar && checkIn?.fundingReason && checkIn.fundingReason !== 'funded' && (
                <p role="status">{checkInStatus}</p>
              )}
              {shieldStatus && <p className="mr-caption">{shieldStatus}</p>}
              {shield?.canBuy &&
                (shieldDate === state.date ? (
                  <div className="arena-switch">
                    <button type="button" disabled={busy} onClick={() => setShieldDate(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setShieldDate(null);
                        void protect();
                      }}
                    >
                      Spend {diamondsCopy(shield.price)} On Shield
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="mr-link"
                    disabled={busy}
                    onClick={() => setShieldDate(state.date)}
                  >
                    {busy ? 'Checking…' : 'Protect My Streak, ' + diamondsCopy(shield.price)}
                  </button>
                ))}
              {!mission && !state.claimed && state.eligible !== false && (
                <>
                  {available.length > 1 && (
                    <fieldset className="mr-choice">
                      <legend>Choose One Reward</legend>
                      {available.map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          aria-pressed={chosen?.id === item.id}
                          onClick={() => setChoice(item.id)}
                        >
                          <Art item={item} />
                          {item.label}
                        </button>
                      ))}
                    </fieldset>
                  )}
                  <button
                    type="button"
                    className="mr-cta"
                    disabled={!chosen || busy || (shield?.canBuy && shieldDate === state.date)}
                    onClick={() => chosen && act('claim', { p_item: chosen.id })}
                  >
                    {busy
                      ? 'Checking…'
                      : calendar
                        ? 'Claim Today’s Reward'
                        : 'Claim ' + (chosen?.label || 'Reward')}
                  </button>
                </>
              )}
              {calendar && state.claimed && (
                <button type="button" className="mr-cta" disabled>
                  Claimed ✓
                </button>
              )}
              {member && !mission && state.claimed && (
                <AfterClaim
                  member={member}
                  state={state}
                  earned={recorded}
                  busy={busy}
                  wear={(id) => void act('equip', { p_item: id })}
                />
              )}
              {calendar && state.eligible === false && (
                <p>Join A Club To Collect Arena Check-Ins.</p>
              )}
              {member && calendar && state.claimed && isChestDay(calendar.slot) && (
                <CollectionMilestone member={member} pilot={state} onRefresh={refresh} />
              )}
              {member && modern && (
                <RewardCenter member={member} pilot={state} catalog={catalog} refresh={refresh} />
              )}
              {calendar && (
                <RewardCalendar
                  state={state}
                  award={award}
                  history={() => setView('history')}
                  inspect={(item, n) => {
                    setEngraving(n);
                    setDetails(item);
                  }}
                />
              )}
              {member && modern && (
                <ReturnRewards
                  member={member}
                  lane={state.lane}
                  revision={state.date + ':' + state.claimed}
                  onChange={refresh}
                />
              )}
              {member && calendar && (
                <RewardEvents
                  member={member}
                  clubId={clubParam}
                  progressKey={state.date + ':' + state.day + ':' + state.claimed}
                  onChange={refresh}
                />
              )}
              {!calendar && checkInStatus && <p className="mr-caption">{checkInStatus}</p>}
              {lastProtected && <p className="mr-caption">{dateCopy(lastProtected)} · Protected</p>}
              {mission && (
                <>
                  {funding}
                  <p className="mr-caption">{fundingStatus}</p>
                  {pending && (
                    <button
                      className="mr-cta"
                      type="button"
                      disabled={busy}
                      onClick={() => act('claim', {})}
                    >
                      Retry Diamond Payout
                    </button>
                  )}
                  {!board && (
                    <>
                      {sealOnly && !credited && !receiptStatus && state.funded && (
                        <p>
                          Your Outside Activity Counts Toward The Seal. Two Daily Mission Answers
                          Can Earn The Diamond Payout.
                        </p>
                      )}
                      <h3>Today’s Activities</h3>
                      {tasks.map((t, index) => (
                        <button
                          key={t.index}
                          className="mr-row"
                          type="button"
                          disabled={busy || t.completed}
                          onClick={() => {
                            setObjective(t.index);
                            setNote('');
                          }}
                        >
                          {arena && (
                            <img
                              alt=""
                              src={
                                assetRoot +
                                (['worksheet', 'analyst', 'potoddsnotes', 'positionnotes'][index] ??
                                  'boardlayout') +
                                '.webp'
                              }
                            />
                          )}
                          <span>{titleCopy(t.title)}</span>
                          <b>
                            {t.completed
                              ? t.source && t.source !== 'daily_v1'
                                ? 'Verified In ' + titleCopy(t.source) + ' · Seal Only'
                                : 'Verified'
                              : 'Open'}
                          </b>
                        </button>
                      ))}
                      {active && (
                        <section className="mr-task" aria-label="Mission Activity">
                          <h3>{titleCopy(active.prompt)}</h3>
                          {active.kind === 'note' ? (
                            <>
                              <label>
                                Hand Observation
                                <textarea
                                  value={note}
                                  maxLength={1200}
                                  onChange={(e) => setNote(e.target.value)}
                                />
                              </label>
                              <button
                                className="mr-cta"
                                disabled={
                                  busy || note.trim().length < 12 || !/\S\s+\S/.test(note.trim())
                                }
                                onClick={() => void submitAnswer(note)}
                              >
                                Submit Observation
                              </button>
                            </>
                          ) : (
                            active.options.map((option, i) => (
                              <button
                                className="mr-link"
                                type="button"
                                disabled={busy}
                                key={i}
                                onClick={() => void submitAnswer(option)}
                              >
                                {titleCopy(option)}
                              </button>
                            ))
                          )}
                          <button type="button" className="mr-link" onClick={goBack}>
                            Back To Activities
                          </button>
                        </section>
                      )}
                    </>
                  )}
                  <div className="mr-links">
                    <Link to={withClubContext('/challenges/weekly', clubParam)}>
                      Weekly Challenges
                    </Link>
                    <Link to={withClubContext('/challenges/monthly', clubParam)}>
                      Monthly Challenges
                    </Link>
                  </div>
                </>
              )}
              {state.claimed && receipt && (
                <section className="mr-ledger">
                  <h3>Confirmed Receipt</h3>
                  <p>
                    {receipt.date} · Day {receipt.day} · {receipt.diamonds || 0} Diamonds
                  </p>
                  {recorded.map((item) => objectButton(item, receipt?.day))}
                </section>
              )}
              {items(state.recognition).length > 0 && (
                <section className="mr-ledger">
                  <h3>Day {dayNumber} Recognition</h3>
                  {items(state.recognition).map((item) => objectButton(item, state.day))}
                </section>
              )}
              <p className="mr-caption">
                Next Recognition · Day {weekMilestone(state.day).toLocaleString('en-US')}
              </p>
            </>
          )}
          {view === 'calendar' && (
            <section>
              <h3>
                {mission ? 'Mission Rewards' : 'Club Arena Rewards'} · Chapter {state.chapter}
              </h3>
              <div className="mr-calendar">
                {catalog.arena.map((row, i) => {
                  const day = (state.chapter - 1) * 28 + i + 1;
                  const gallery = mission
                    ? [
                        owner.find(
                          (x) =>
                            x.group === 'missions' &&
                            x.kind === 'Lifetime Milestone' &&
                            x.firstDay === day
                        ) || badge,
                      ].filter((x): x is Award => Boolean(x))
                    : items(row.ids.map((id) => 'arena-' + id));
                  return (
                    <div key={day} className={state.slot === i + 1 ? 'mr-now' : ''}>
                      <small>Day {day}</small>
                      {gallery.map((item) => objectButton(item, day))}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {view === 'history' && (
            <section className="mr-ledger">
              <h3>Your Collection</h3>
              <div className="mr-calendar">{items(state.owned).map((i) => objectButton(i))}</div>
              <h3>Your Receipts</h3>
              {!mission && <LegacyRewardArchive />}
              {(shield?.dates || []).map((row) => (
                <article key={'protected-' + row.date}>
                  <strong>{row.date} · Protected</strong>
                  <p>
                    Missed Date Forgiven By {row.source === 'vip' ? 'VIP' : 'Your Streak Shield'}
                  </p>
                </article>
              ))}
              {(shield?.covered || []).map((date) => (
                <article key={'covered-' + date}>
                  <strong>{date} · Streak Kept</strong>
                  <p>
                    You Visited But Could Not Claim In World Hub. We Kept Your Streak. No Shield Was
                    Used And No Diamonds Were Paid.
                  </p>
                </article>
              ))}
              {(state.history || []).length === 0 && (
                <p>Your Confirmed Rewards Will Appear Here.</p>
              )}
              {(state.history || []).map((row) => (
                <article key={row.date}>
                  <strong>
                    {row.date} · Day {row.day}
                  </strong>
                  <p>{row.diamonds || 0} Diamonds</p>
                  {mission && !row.diamonds && row.fundingReason === 'issuer_unavailable' && (
                    <p>Mission Progress Saved · Diamond Payout Pending</p>
                  )}
                  {items(row.items).map((item) => objectButton(item, row.day))}
                  {member && arena && (
                    <RewardIssue member={member} lane={state.lane} date={row.date} />
                  )}
                </article>
              ))}
            </section>
          )}
          {!modern && (
            <footer className={arena ? 'arena-switch' : 'mr-links'}>
              <Link to={withClubContext(mission ? '/bonuses' : '/challenges', clubParam)}>
                {mission ? 'Club Arena Check-In' : 'Daily Missions'}
              </Link>
              <a href={publicOrigin() + '/hub/daily-rewards/collection'}>Reward Collection</a>
            </footer>
          )}
        </>
      )}
      <span className="mr-status" role="status" aria-live="polite">
        {busy ? 'Checking Reward Status…' : ''}
      </span>
      <dialog
        ref={dialogArt}
        className="mr-pop mr-art-pop"
        aria-label={details?.label}
        onCancel={closeArt}
        onClose={closeArt}
      >
        {details && (
          <>
            <RewardStage art={details.art} />
            <div className="mr-art-pop__body">
              <h3>{details.label}</h3>
              <p>{details.desc}</p>
              <StudyTool
                key={details.id}
                item={details}
                state={state}
                busy={busy}
                save={(text) => void act('save_note', { p_item: details.id, p_answer: text })}
                equip={() => void act('equip', { p_item: details.id })}
              />
              {error && <p role="alert">{error}</p>}
              {details.kind === 'Engraved Recognition' && (
                <p>
                  {openTitle} · Day {engraving.toLocaleString('en-US')}
                </p>
              )}
              <button type="button" className="mr-art-pop__done" onClick={closeArt}>
                Close
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
  const content = arena ? (
    <section className="arena-workspace mr-arena vip-rewards" aria-label={openTitle}>
      {heading}
      <div className="arena-case mr-arena__case">
        <h2 className="arena-section-title">
          {view === 'today' ? (mission ? 'Today’s Missions' : 'Today’s Check-In') : viewLabel[view]}
          <small>{dateCopy(state.date)}</small>
        </h2>
        {body}
      </div>
    </section>
  ) : (
    <section className="mr-panel" aria-label={openTitle}>
      {panelHead}
      {body}
    </section>
  );
  return modal ? (
    <dialog className="mr-pop" aria-label={openTitle} ref={dialog} onCancel={onClose}>
      {content}
    </dialog>
  ) : (
    content
  );
}

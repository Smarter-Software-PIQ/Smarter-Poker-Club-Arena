import { useCallback, useEffect, useRef, useState } from 'react';
import { ArenaReadings } from '../ops/ArenaOps';
import ClubHorsesGuide from './ClubHorsesGuide';
import { useToast } from '../common/Toast';
import { exactChips, winLossChips } from '../../utils/format';
import {
  readClubHorses,
  readLimits,
  saveClubHorseEvents,
  saveClubHorses,
  type ClubHorses,
} from '../../lib/clubHorses';

const REFRESH_MS = 20_000;

const WAITING = {
  limit: 'No More Horses Will Sit Down: The Next One Would Pass Your Limit.',
  bank: 'No More Horses Will Sit Down: The Club Bank Cannot Cover The Next One.',
  horse: 'No Horse Is Free Right Now. One Will Sit Down As Soon As It Is.',
} as const;

const STOPPED: Record<string, string> = {
  union: 'Turned Off Because Your Club Asked To Join A Union.',
  club: 'Turned Off Because This Club Could Not Have Horses.',
  closing: 'Turned Off Because The Club Is Closing.',
  platform: 'Turned Off By Smarter.Poker.',
  owner_changed: 'Turned Off Because The Club Has A New Owner. Turn Them On If You Want Them.',
  staff_changed: 'Turned Off Because The Person Who Turned Them On No Longer Runs This Club.',
};

const EVENTS_WAITING = {
  limit: 'No More Horses Will Enter: The Next Entries Would Pass Your Limit.',
  bank: 'No More Horses Will Enter: The Club Bank Cannot Cover The Next Entries.',
  horse: 'No Horse Is Free Right Now. One Will Enter As Soon As It Is.',
} as const;

const horsesIn = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'Horse Is' : 'Horses Are'}`;

/** What Horses are doing in events. One that has started is played to its end whatever the switches say. */
function eventsLine({ events }: ClubHorses): string | null {
  if (!events) return null;
  const line = [
    events.waiting > 0 && `${horsesIn(events.waiting)} In Events That Have Not Started.`,
    events.playing > 0 &&
      (events.enabled
        ? `${horsesIn(events.playing)} Playing In Events.`
        : `${horsesIn(events.playing)} Playing An Event To Its End. What It Pays Goes To The Bank.`),
    events.enabled && events.waitingFor && EVENTS_WAITING[events.waitingFor],
  ].filter(Boolean);
  return line.length > 0 ? line.join(' ') : null;
}

function statusLine(state: ClubHorses): string | null {
  if (state.enabled) return state.waitingFor ? WAITING[state.waitingFor] : null;
  const atTables = state.playing - (state.events ? state.events.waiting + state.events.playing : 0);
  if (atTables > 0)
    return 'The Horses Still Here Finish Their Hand, Then Their Chips Go Back To The Bank.';
  return state.refusal ?? (state.stoppedReason ? (STOPPED[state.stoppedReason] ?? null) : null);
}

/**
 * Club Settings, owner and co-owner of a club outside every union (owner order, 2027-01-01): Horses on or off, the two
 * limits, and what the bank has out right now. The database decides who sees it; for everybody else it draws nothing.
 */
export default function ClubHorsesPanel({ clubId }: { clubId: string }) {
  const toast = useToast();
  const [state, setState] = useState<ClubHorses | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [horses, setHorses] = useState('3');
  const [chips, setChips] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const clubRef = useRef(clubId);
  clubRef.current = clubId;

  const showLimits = (next: ClubHorses) => {
    if (next.maxHorses !== null) setHorses(String(next.maxHorses));
    if (next.maxChips !== null) setChips(exactChips(next.maxChips));
  };

  const refresh = useCallback(
    async (first: boolean) => {
      try {
        const next = await readClubHorses(clubId);
        if (clubRef.current !== clubId || savingRef.current) return;
        setState(next);
        setUnreadable(false);
        if (first && next) showLimits(next);
      } catch {
        if (clubRef.current === clubId) setUnreadable(true);
      }
    },
    [clubId]
  );

  useEffect(() => {
    setState(null);
    setUnreadable(false);
    setHorses('3');
    setChips('');
    setProblem(null);
    void refresh(true);
  }, [clubId, refresh]);

  // Arriving from the club lobby: the section is not on the page until the database has answered.
  const shown = state !== null;
  useEffect(() => {
    if (shown && window.location.hash === '#settings-horses')
      document.getElementById('settings-horses')?.scrollIntoView?.({ block: 'start' });
  }, [shown]);

  const live = state !== null && (state.enabled || state.playing > 0);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(false);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);

  if (!state) return null;

  const save = async (enabled: boolean) => {
    if (savingRef.current) return;
    const limits = readLimits(horses, chips);
    if (enabled && typeof limits === 'string') {
      setProblem(limits);
      return;
    }
    setProblem(null);
    savingRef.current = true;
    setSaving(true);
    const answer = await saveClubHorses(
      clubId,
      enabled,
      typeof limits === 'string' ? null : limits
    );
    savingRef.current = false;
    setSaving(false);
    if (clubRef.current !== clubId) return;
    if (!answer.ok) {
      setProblem(answer.message);
      return;
    }
    setState(answer.state);
    if (enabled) showLimits(answer.state);
    toast.success(!enabled ? 'Horses Are Off' : state.enabled ? 'Limits Saved' : 'Horses Are On');
  };

  const saveEvents = async (enabled: boolean) => {
    if (savingRef.current) return;
    setProblem(null);
    savingRef.current = true;
    setSaving(true);
    const answer = await saveClubHorseEvents(clubId, enabled);
    savingRef.current = false;
    setSaving(false);
    if (clubRef.current !== clubId) return;
    if (!answer.ok) {
      setProblem(answer.message);
      return;
    }
    setState(answer.state);
    toast.success(enabled ? 'Horses May Enter Events' : 'Horses No Longer Enter Events');
  };

  const { events } = state;
  const inEvents = eventsLine(state);
  const typed = readLimits(horses, chips);
  const changed =
    typeof typed === 'string' ||
    typed.maxHorses !== state.maxHorses ||
    typed.maxChips !== state.maxChips;
  const status = unreadable ? 'These Figures Could Not Be Refreshed Just Now.' : statusLine(state);

  return (
    <section className="settings-section arena-case arena-ops-case">
      <h3 id="settings-horses" className="arena-section-title">
        Horses
      </h3>
      <p className="setting-description">
        Horses Sit Down At A Cash Table When A Member Is There And Needs Players. Your Club Bank
        Pays Their Buy-Ins. Chips They Win Go To The Bank, And Chips They Lose Are Gone From It.
      </p>
      <ClubHorsesGuide
        limitDays={state.lostLately === null ? null : state.limitDays}
        events={events !== null}
      />
      <div className="toggle-row">
        <div className="toggle-info">
          <span className="toggle-label">Horses In This Club</span>
          <span className="toggle-desc">They Leave As Members Need The Seats</span>
        </div>
        <div className="arena-switch settings-toggle">
          <button
            type="button"
            role="switch"
            aria-checked={state.enabled}
            aria-label="Horses In This Club"
            className={state.enabled ? 'toggle-btn active' : 'toggle-btn'}
            onClick={() => void save(!state.enabled)}
            disabled={saving || (!state.enabled && state.refusal !== null)}
          >
            {state.enabled ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
      {events && (
        <div className="toggle-row">
          <div className="toggle-info">
            <span className="toggle-label">Sit &amp; Gos And Tournaments</span>
            <span className="toggle-desc">
              {state.enabled || events.enabled
                ? 'They Enter Only Events A Member Has Entered, Within The Same Limits'
                : 'Turn On Horses First'}
            </span>
            {inEvents && (
              <span className="toggle-desc" role="status">
                {inEvents}
              </span>
            )}
          </div>
          <div className="arena-switch settings-toggle">
            <button
              type="button"
              role="switch"
              aria-checked={events.enabled}
              aria-label="Horses In Sit & Gos And Tournaments"
              className={events.enabled ? 'toggle-btn active' : 'toggle-btn'}
              onClick={() => void saveEvents(!events.enabled)}
              disabled={saving || (!events.enabled && !state.enabled)}
            >
              {events.enabled ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
      )}
      <div className="form-row">
        <div className="form-group">
          <label htmlFor="club-horses-most">Most Horses At Once</label>
          <input
            id="club-horses-most"
            className="arena-ops-well"
            inputMode="numeric"
            value={horses}
            onChange={(e) => setHorses(e.target.value)}
            disabled={saving}
          />
        </div>
        <div className="form-group">
          <label htmlFor="club-horses-chips">Most Chips At Risk</label>
          <input
            id="club-horses-chips"
            className="arena-ops-well"
            inputMode="decimal"
            placeholder="Enter Chips"
            value={chips}
            onChange={(e) => setChips(e.target.value)}
            disabled={saving}
          />
        </div>
      </div>
      <small className="form-hint">
        {state.lostLately === null
          ? 'Chips At Risk Are The Chips Out, Plus Anything Horses Have Lost Since You Turned Them On.'
          : `Chips At Risk Are The Chips Out, Plus What Horses Lost In The Last ${state.limitDays} Days. Turning Them Off And On Does Not Start It Again.`}
        {state.enabled && state.maxChips !== null
          ? ` Now: ${exactChips(state.atRisk)} Of ${exactChips(state.maxChips)}.`
          : ''}
        {state.lostLately !== null && state.lostLately > 0
          ? ` Lost In The Last ${state.limitDays} Days: ${exactChips(state.lostLately)}.`
          : ''}
        {!state.mayRaise && state.ownerMaxChips !== null
          ? ` Only The Owner Can Set More Than ${exactChips(state.ownerMaxChips)}.`
          : ''}
      </small>
      {problem && (
        <small className="form-hint form-hint--error" role="alert">
          {problem}
        </small>
      )}
      {state.enabled && changed && (
        <div className="arena-switch arena-ops-primary">
          <button type="button" onClick={() => void save(true)} disabled={saving}>
            Save Limits
          </button>
        </div>
      )}
      <ArenaReadings
        label="Horses Right Now"
        readings={[
          {
            id: 'playing',
            label: 'Playing Now',
            value: exactChips(state.playing),
            tone: state.playing > 0 ? 'live' : undefined,
          },
          { id: 'out', label: 'Chips Out', value: exactChips(state.chipsOut) },
          {
            id: 'result',
            label: 'Won Or Lost',
            value: winLossChips(state.result),
            tone: state.result < 0 ? 'danger' : undefined,
          },
          { id: 'bank', label: 'Club Bank', value: exactChips(state.bank) },
        ]}
      />
      {status && (
        <small className="form-hint" role="status">
          {status}
        </small>
      )}
    </section>
  );
}

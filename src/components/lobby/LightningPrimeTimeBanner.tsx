/**
 * LIGHTNING PRIME TIME, IN THE LOBBY (2026-12-18; daily 10 AM-1 AM + off-hours
 * opt-in & 5 PM peak alert 2026-12-21).
 *
 * Server truth only. fn_lightning_prime_time_lobby says whether the window is
 * open, which games are actually running (on, live, Lightning, a live table),
 * the live counts, next_starts_at for the member's union, and both alert
 * switches (daily morning open + optional 5 PM peak). Outside the window, a
 * member of a union with a scheduled rule sees a compact off-hours strip with
 * both alert opt-ins; non-members or unscheduled responses render nothing.
 *
 * One tap joins: the same door a Lightning card opens (lightningJoinRoute).
 * Printed on the glass like the maintenance banner: engraved rules, the
 * console's inks, no drawn button, no :hover (tests/no-hover-effects).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { serverNow } from '../../utils/serverClock';
import { titleCase } from '../../utils/titleCase';
import {
  PRIME_TIME_CLOSED,
  fetchLightningPrimeTimeForClubs,
  nextPrimeTimePollMs,
  primeTimeBannerGames,
  primeTimeCountLine,
  primeTimeOffHoursNextStart,
  primeTimeSpeedLine,
  resolveLightningClubUuid,
  setLightningPrimeTimeAlerts,
  setLightningPrimeTimeEveningAlerts,
  type PrimeTimeState,
} from '../../lightning/lightningPrimeTime';
import '../console/SpadeConsole.css';
import './LightningPrimeTimeBanner.css';

const CHICAGO_TIME = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Chicago',
});

export interface LightningPrimeTimeBannerProps {
  clubId?: string | null | undefined;
  /** Optional list of candidate user club IDs probed in order until a scheduled union matches. */
  clubIds?: readonly (string | null | undefined)[];
  onJoin: (gameId: string) => void;
  highlighted?: boolean;
  compact?: boolean;
}

export function LightningPrimeTimeBanner({
  clubId,
  clubIds,
  onJoin,
  highlighted = false,
  compact = false,
}: LightningPrimeTimeBannerProps) {
  const [state, setState] = useState<PrimeTimeState>(PRIME_TIME_CLOSED);
  const [, setTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [savingEvening, setSavingEvening] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const resolvedIdsKey = (clubIds && clubIds.length > 0 ? clubIds : [clubId])
    .map((id) => resolveLightningClubUuid(id))
    .filter((id): id is string => id !== null)
    .join(',');

  useEffect(() => {
    let live = true;
    let inFlight = false;
    setState(PRIME_TIME_CLOSED);
    if (!resolvedIdsKey) return undefined;
    const candidateIds = resolvedIdsKey.split(',');
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const clearPollTimer = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
    const scheduleNext = (current: PrimeTimeState) => {
      clearPollTimer();
      if (!live || isHidden()) return;
      timer.current = setTimeout(
        () => {
          timer.current = null;
          if (!live || isHidden()) return;
          void read();
        },
        nextPrimeTimePollMs(current, serverNow())
      );
    };
    const read = async () => {
      if (!live || inFlight || isHidden()) return;
      inFlight = true;
      try {
        const next = await fetchLightningPrimeTimeForClubs(candidateIds);
        if (!live) return;
        setState(next);
        scheduleNext(next);
      } finally {
        inFlight = false;
      }
    };
    const onVisibilityChange = () => {
      if (!live) return;
      if (isHidden()) {
        clearPollTimer();
      } else {
        void read();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (!isHidden()) {
      void read();
    }
    return () => {
      live = false;
      clearPollTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [resolvedIdsKey]);

  /* The end instant is the server's; re-render once it passes so the banner
     transitions cleanly even between reads. */
  useEffect(() => {
    if (state.endsAtMs === null || !state.inWindow) return undefined;
    const wait = Math.max(0, state.endsAtMs - serverNow()) + 250;
    const t = setTimeout(() => setTick((n) => n + 1), wait);
    return () => clearTimeout(t);
  }, [state.endsAtMs, state.inWindow]);

  useEffect(() => {
    if (!highlighted || !sectionRef.current) return;
    if (typeof sectionRef.current.scrollIntoView === 'function') {
      sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlighted, state.games.length]);

  const toggleAlerts = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    const next = await setLightningPrimeTimeAlerts(!state.alerts);
    setSaving(false);
    if (next !== null) setState((s) => ({ ...s, alerts: next }));
  }, [saving, state.alerts]);

  const toggleEveningAlerts = useCallback(async () => {
    if (savingEvening) return;
    setSavingEvening(true);
    const next = await setLightningPrimeTimeEveningAlerts(!state.eveningAlerts);
    setSavingEvening(false);
    if (next !== null) setState((s) => ({ ...s, eveningAlerts: next }));
  }, [savingEvening, state.eveningAlerts]);

  const nowMs = serverNow();
  const games = primeTimeBannerGames(state, nowMs);
  const offHoursNext = primeTimeOffHoursNextStart(state, nowMs);

  const alertControls = (
    <div className="lightning-prime-banner__footer">
      <button
        type="button"
        className="lightning-prime-banner__alerts sc-ink--muted"
        aria-pressed={state.alerts}
        disabled={saving}
        data-testid="lightning-prime-time-alerts"
        onClick={() => void toggleAlerts()}
      >
        {state.alerts ? 'Daily Lightning Alert: On' : 'Daily Lightning Alert: Off'}
      </button>
      <button
        type="button"
        className="lightning-prime-banner__alerts sc-ink--muted"
        aria-pressed={state.eveningAlerts}
        disabled={savingEvening}
        data-testid="lightning-prime-time-evening-alerts"
        onClick={() => void toggleEveningAlerts()}
      >
        {state.eveningAlerts ? '5 PM Peak Alert: On' : '5 PM Peak Alert: Off'}
      </button>
    </div>
  );

  if (games.length === 0) {
    if (compact || offHoursNext === null) return null;
    const opensAt = CHICAGO_TIME.format(new Date(offHoursNext));
    return (
      <section
        ref={sectionRef}
        className={`lightning-prime-banner lightning-prime-banner--offhours${highlighted ? ' lightning-prime-banner--highlighted' : ''}`}
        aria-label="Lightning Schedule"
        data-testid="lightning-prime-time-offhours"
      >
        <p className="lightning-prime-banner__eyebrow sc-ink--silver">
          {`Lightning Opens At ${opensAt} Central`}
        </p>
        {alertControls}
      </section>
    );
  }

  const until = state.endsAtMs !== null ? CHICAGO_TIME.format(new Date(state.endsAtMs)) : '';
  const handsTodayLabel =
    state.totalHandsToday >= 100
      ? `${state.totalHandsToday.toLocaleString('en-US')} Hands Today`
      : '';

  return (
    <section
      ref={sectionRef}
      className={`lightning-prime-banner${compact ? ' lightning-prime-banner--compact' : ''}${highlighted ? ' lightning-prime-banner--highlighted' : ''}`}
      aria-label="Lightning Prime Time"
      data-testid={compact ? 'lightning-prime-time-home-banner' : 'lightning-prime-time-banner'}
    >
      <p className="lightning-prime-banner__eyebrow sc-ink--blue">
        <span className="lightning-prime-banner__dot" aria-hidden="true">
          &bull;
        </span>
        {`Lightning Prime Time Is Live${until ? ` Until ${until} Central` : ''}${handsTodayLabel ? ` · ${handsTodayLabel}` : ''}`}
      </p>
      <ul className="lightning-prime-banner__games">
        {games.map((game) => {
          const label = titleCase(game.label);
          const count = primeTimeCountLine(game);
          const speed = primeTimeSpeedLine(game);
          return (
            <li key={game.gameId}>
              <button
                type="button"
                className="lightning-prime-banner__join"
                aria-label={speed ? `Join ${label}, ${count}, ${speed}` : `Join ${label}, ${count}`}
                data-testid="lightning-prime-time-join"
                onClick={() => onJoin(game.gameId)}
              >
                <span className="lightning-prime-banner__label sc-ink--silver">{label}</span>
                <span className="lightning-prime-banner__count sc-ink--muted">
                  {speed ? `${count} · ${speed}` : count}
                </span>
                <span className="lightning-prime-banner__cta sc-ink--white">Join</span>
              </button>
            </li>
          );
        })}
      </ul>
      {!compact ? alertControls : null}
    </section>
  );
}

export default LightningPrimeTimeBanner;

/**
 * LIGHTNING PRIME TIME, IN THE LOBBY (2026-12-18).
 *
 * Dan 2026-12-17: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH
 * 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY". On 2026-12-18 the
 * floor held (17 and 15 playing on three tables each) and every census
 * counted nobody arriving: the lobby never said the games were on.
 *
 * Server truth only. fn_lightning_prime_time_lobby says whether the window is
 * open, which games are actually running (on, live, Lightning, a live table)
 * and the live counts; outside 17:00-23:00 Chicago, for a game that is off,
 * or for a club outside the ruled game's union, it names nothing and this
 * renders nothing. The client clock is used only to hide the banner at the
 * end instant the server named and to decide when to ask again.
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
  fetchLightningPrimeTime,
  nextPrimeTimePollMs,
  primeTimeBannerGames,
  primeTimeCountLine,
  resolveLightningClubUuid,
  setLightningPrimeTimeAlerts,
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
  clubId: string | null | undefined;
  onJoin: (gameId: string) => void;
}

export function LightningPrimeTimeBanner({ clubId, onJoin }: LightningPrimeTimeBannerProps) {
  const [state, setState] = useState<PrimeTimeState>(PRIME_TIME_CLOSED);
  const [, setTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let live = true;
    setState(PRIME_TIME_CLOSED);
    const resolvedClubId = resolveLightningClubUuid(clubId);
    if (!resolvedClubId) return undefined;
    const read = async () => {
      const next = await fetchLightningPrimeTime(resolvedClubId);
      if (!live) return;
      setState(next);
      timer.current = setTimeout(read, nextPrimeTimePollMs(next, serverNow()));
    };
    void read();
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [clubId]);

  /* The end instant is the server's; re-render once it passes so the banner
     hides on time even between reads. */
  useEffect(() => {
    if (state.endsAtMs === null || !state.inWindow) return undefined;
    const wait = Math.max(0, state.endsAtMs - serverNow()) + 250;
    const t = setTimeout(() => setTick((n) => n + 1), wait);
    return () => clearTimeout(t);
  }, [state.endsAtMs, state.inWindow]);

  const toggleAlerts = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    const next = await setLightningPrimeTimeAlerts(!state.alerts);
    setSaving(false);
    if (next !== null) setState((s) => ({ ...s, alerts: next }));
  }, [saving, state.alerts]);

  const games = primeTimeBannerGames(state, serverNow());
  if (games.length === 0) return null;
  const until = state.endsAtMs !== null ? CHICAGO_TIME.format(new Date(state.endsAtMs)) : '';

  return (
    <section
      className="lightning-prime-banner"
      aria-label="Lightning Prime Time"
      data-testid="lightning-prime-time-banner"
    >
      <p className="lightning-prime-banner__eyebrow sc-ink--blue">
        <span className="lightning-prime-banner__dot" aria-hidden="true">
          &bull;
        </span>
        {`Lightning Prime Time Is Live${until ? ` Until ${until} Central` : ''}`}
      </p>
      <ul className="lightning-prime-banner__games">
        {games.map((game) => {
          const label = titleCase(game.label);
          const count = primeTimeCountLine(game);
          return (
            <li key={game.gameId}>
              <button
                type="button"
                className="lightning-prime-banner__join"
                aria-label={`Join ${label}, ${count}`}
                data-testid="lightning-prime-time-join"
                onClick={() => onJoin(game.gameId)}
              >
                <span className="lightning-prime-banner__label sc-ink--silver">{label}</span>
                <span className="lightning-prime-banner__count sc-ink--muted">{count}</span>
                <span className="lightning-prime-banner__cta sc-ink--white">Join</span>
              </button>
            </li>
          );
        })}
      </ul>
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
    </section>
  );
}

export default LightningPrimeTimeBanner;

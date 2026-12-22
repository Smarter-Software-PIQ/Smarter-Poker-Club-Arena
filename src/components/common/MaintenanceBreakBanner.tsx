/**
 * THE LOBBY TELLS THE SAME TRUTH AS THE FELT (Dan 2026-09-01).
 *
 * During the :55 maintenance break the lobby used to look perfectly normal:
 * live player counts, enabled Join buttons, a working shopfront for a
 * platform that is deliberately standing still. A player who joined from
 * there had their buy-in refused by the freeze guard with no idea a break was
 * even running - the one place on the platform that never mentioned it was
 * the place people arrive through.
 *
 * Driven by the same hook as the table overlay, so the lobby and the felt can
 * never disagree about whether a break is on, and it keeps correct time
 * through the restart because the end instant is absolute. Renders nothing at
 * all outside a break, which is almost always.
 */

import React, { useEffect, useRef, useState } from 'react';
import { useMaintenanceBreak } from '../../hooks/useMaintenanceBreak';
import { serverNow } from '../../utils/serverClock';
import {
  bookedMaintenanceNotice,
  bookedMaintenanceNoticeText,
  isRoutineMaintenanceUpcoming,
} from '../../utils/maintenanceSchedule';
import { useEntryFreeze } from '../../hooks/useEntryFreeze';
/* The banner prints in the console's own inks, so it loads the console's sheet
   itself rather than trusting the chunk to carry it. */
import '../console/SpadeConsole.css';
import './MaintenanceBreakBanner.css';

function formatTime(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function MaintenanceBreakBanner() {
  const { maintenanceBreak, routineSchedule } = useMaintenanceBreak();
  /* THE BANNER ENDS WHEN THE DOOR OPENS (Dan 2026-11-07). The engine is back
     before the database's release boundary passes; until it does every new
     seat is refused. 13:20:17-13:21:37 Chicago this said "Maintenance
     Complete" while eleven Lightning joins were refused. */
  const entry = useEntryFreeze();
  const countingDown =
    maintenanceBreak.phase === 'counting_down' && !!maintenanceBreak.breakEndsAtMs;
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (!maintenanceBreak.active || !countingDown) return;
    const read = () =>
      Math.max(0, Math.round(((maintenanceBreak.breakEndsAtMs as number) - serverNow()) / 1000));
    setRemaining(read());
    const t = setInterval(() => setRemaining(read()), 1000);
    return () => clearInterval(t);
  }, [maintenanceBreak.active, countingDown, maintenanceBreak.breakEndsAtMs]);

  // The existing display tick never requests health or decides freeze/release.
  const [, setClockTick] = useState(0);
  const upcoming = isRoutineMaintenanceUpcoming(serverNow(), routineSchedule ?? 'unknown');
  useEffect(() => {
    if (maintenanceBreak.active) return;
    const refresh = () => setClockTick((tick) => tick + 1);
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [maintenanceBreak.active]);

  const engineHolding = maintenanceBreak.active && maintenanceBreak.phase !== 'resuming';
  const currentlyBlocked = engineHolding || entry.freeze.frozen;
  const stillInBreakOrFreeze = currentlyBlocked || maintenanceBreak.active;
  const wasBlockedRef = useRef(false);
  const [thawedNotice, setThawedNotice] = useState(false);

  useEffect(() => {
    if (stillInBreakOrFreeze) {
      wasBlockedRef.current = true;
      setThawedNotice(false);
      return undefined;
    }
    if (!wasBlockedRef.current) return undefined;
    wasBlockedRef.current = false;
    setThawedNotice(true);
    const t = setTimeout(() => setThawedNotice(false), 15_000);
    return () => clearTimeout(t);
  }, [stillInBreakOrFreeze]);

  if (!engineHolding && entry.freeze.frozen) {
    return (
      <div className="maintenance-banner" role="status" data-testid="maintenance-banner-entry">
        <span className="maintenance-banner__dot sc-ink--blue" aria-hidden="true">
          &bull;
        </span>
        <span className="maintenance-banner__text">
          {entry.secondsLeft !== null
            ? `Tables Are Back. New Seats Open In ${formatTime(entry.secondsLeft)}. Seats And Chips Are Safe.`
            : 'Finishing Maintenance. New Seats Open Shortly. Seats And Chips Are Safe.'}
        </span>
      </div>
    );
  }

  if (!maintenanceBreak.active) {
    /* A BOOKED WINDOW IS ANNOUNCED BEFORE IT FREEZES (Dan 2026-11-07). The
       13:16 cutover gave players two minutes' warning; a window booked in
       owner-maintenance-windows.json now shows from its playerNoticeAt (see
       utils/maintenanceSchedule.ts). Ahead of the routine notice: it is
       sooner and less expected. */
    const booked = bookedMaintenanceNotice(serverNow());
    if (booked) {
      return (
        <div
          className="maintenance-banner maintenance-banner--upcoming"
          role="status"
          data-testid="maintenance-banner-booked"
        >
          <span className="maintenance-banner__dot sc-ink--blue" aria-hidden="true">
            &bull;
          </span>
          <span className="maintenance-banner__text">
            {bookedMaintenanceNoticeText(booked, serverNow())}
          </span>
        </div>
      );
    }
    if (upcoming) {
      return (
        <div className="maintenance-banner maintenance-banner--upcoming" role="status">
          <span className="maintenance-banner__dot sc-ink--blue" aria-hidden="true">
            &bull;
          </span>
          <span className="maintenance-banner__text">
            {routineSchedule === 'phase1-hourly'
              ? 'Hourly Maintenance At The Top Of The Hour. Expected Resume Five Minutes Later.'
              : routineSchedule === 'three-hourly'
                ? 'Scheduled Maintenance At The Top Of The Hour. Expected Resume Five Minutes Later.'
                : 'Daily Maintenance At 4 AM Chicago Time. Expected Resume At 4:05 AM.'}
          </span>
        </div>
      );
    }
    if (thawedNotice) {
      return (
        <div
          className="maintenance-banner maintenance-banner--upcoming"
          role="note"
          aria-live="polite"
          data-testid="maintenance-banner-thawed"
        >
          <span className="maintenance-banner__dot sc-ink--blue" aria-hidden="true">
            &bull;
          </span>
          <span className="maintenance-banner__text">
            Tables Are Open Now. Seats And Lightning Pools Are Live.
          </span>
          <button
            type="button"
            className="maintenance-banner__dismiss"
            aria-label="Close Notice"
            onClick={() => setThawedNotice(false)}
          >
            &times;
          </button>
        </div>
      );
    }
    return null;
  }

  return (
    <div className="maintenance-banner" role="status">
      <span className="maintenance-banner__dot sc-ink--blue" aria-hidden="true">
        &bull;
      </span>
      <span className="maintenance-banner__text">
        {countingDown
          ? `Maintenance Break In Progress. Expected Resume In ${formatTime(remaining)}. Seats And Chips Are Safe.`
          : maintenanceBreak.phase === 'finalizing'
            ? 'Finalizing Maintenance. Seats And Chips Remain Held. Play Resumes When Ready.'
            : maintenanceBreak.phase === 'resuming'
              ? 'Maintenance Complete. Tables Are Resuming.'
              : 'Maintenance Break Starting. Tables Are Finishing Their Current Hand.'}
      </span>
    </div>
  );
}

export default MaintenanceBreakBanner;

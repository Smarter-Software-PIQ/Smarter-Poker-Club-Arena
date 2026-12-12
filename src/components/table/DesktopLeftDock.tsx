/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP LEFT-WING INFO DOCK (>= 1440px Widescreen, Opt-In)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Non-modal collapsible left-wing dock mounted on Dan's approved SpadeConsole
 * master (#ClubArenaConsole) so wide desktop monitors can keep live Tournament
 * details OR Cash Session Stats visible beside the felt with zero modals and
 * zero felt-reserve reflow.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SpadeConsole } from '../console/SpadeConsole';
import type { SessionStats } from '../../services/SessionStatsService';
import './DesktopLeftDock.css';

export interface DesktopLeftDockProps {
  isOpen: boolean;
  onClose: () => void;
  tableName: string;
  isTournament: boolean;
  blindsLabel: string;
  ante: number;
  bigBlind: number;
  heroStack: number;
  seatedCount: number;
  maxPlayers: number;
  pot: number;
  handNumber: number;
  sessionStats: SessionStats | null;
  onOpenTournamentLobby?: () => void;
}

function formatDuration(startedAtMs: number): string {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return '0m';
  const elapsedMin = Math.max(0, Math.floor((Date.now() - startedAtMs) / 60_000));
  const hrs = Math.floor(elapsedMin / 60);
  const mins = elapsedMin % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function formatChips(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2);
}

function finiteOrZero(n: number | undefined | null): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

export function DesktopLeftDock({
  isOpen,
  onClose,
  tableName,
  isTournament,
  blindsLabel,
  ante,
  bigBlind,
  heroStack,
  seatedCount,
  maxPlayers,
  pot,
  handNumber,
  sessionStats,
  onOpenTournamentLobby,
}: DesktopLeftDockProps) {
  const dockRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const focusInsideRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [, setDurationTick] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    const dockEl = dockRef.current;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape' || !dockEl) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && dockEl.contains(active)) {
        e.preventDefault();
        e.stopPropagation();
        focusInsideRef.current = true;
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const active = document.activeElement as HTMLElement | null;
      const hadFocus = focusInsideRef.current || Boolean(active && dockEl?.contains(active));
      const restoreTarget = previousFocusRef.current;
      focusInsideRef.current = false;
      previousFocusRef.current = null;
      if (hadFocus) {
        if (restoreTarget && restoreTarget.isConnected && !dockEl?.contains(restoreTarget)) {
          restoreTarget.focus();
        } else if (active && dockEl?.contains(active)) {
          active.blur();
        }
      }
    };
  }, [isOpen]);

  const trackSessionTime = isOpen && !isTournament && Boolean(sessionStats);
  useEffect(() => {
    if (!trackSessionTime) return;
    const timer = window.setInterval(() => {
      setDurationTick((t) => t + 1);
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [trackSessionTime]);

  const heroBb = useMemo(() => {
    if (!Number.isFinite(bigBlind) || bigBlind <= 0 || !Number.isFinite(heroStack)) return null;
    return Math.round((heroStack / bigBlind) * 10) / 10;
  }, [bigBlind, heroStack]);

  if (!isOpen) return null;

  const net = finiteOrZero(sessionStats?.profitLoss);
  const netSign = net > 0 ? '+' : '';
  const netTone = net > 0 ? 'sc-ink--green' : net < 0 ? 'sc-ink--red' : 'sc-ink--muted';
  const bbWon = finiteOrZero(sessionStats?.bigBlindsWon);
  const bbSign = bbWon > 0 ? '+' : '';
  const safeAnte = finiteOrZero(ante);
  const safeSeated = Math.max(0, Math.trunc(finiteOrZero(seatedCount)));
  const safeMaxPlayers = Math.max(0, Math.trunc(finiteOrZero(maxPlayers)));
  const safeHandNumber = Math.max(0, Math.trunc(finiteOrZero(handNumber)));

  return (
    <aside
      ref={dockRef}
      className="desktop-left-dock"
      aria-label={isTournament ? 'Tournament Dock' : 'Session Dock'}
      onFocus={(event) => {
        focusInsideRef.current = true;
        const from = event.relatedTarget as HTMLElement | null;
        if (from && !event.currentTarget.contains(from)) {
          previousFocusRef.current = from;
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusInsideRef.current = false;
        }
      }}
    >
      <SpadeConsole
        onClose={onClose}
        as="div"
        eyebrow={isTournament ? 'Tournament Wing' : 'Cash Session'}
        title={tableName || (isTournament ? 'Tournament' : 'Table Info')}
        crest="flat"
        pill={
          isTournament
            ? 'Live'
            : sessionStats
              ? `${Math.max(0, Math.trunc(finiteOrZero(sessionStats.handsPlayed)))} Hands`
              : 'Ready'
        }
        pillInk={isTournament ? 'blue' : net > 0 ? 'green' : net < 0 ? 'red' : 'blue'}
        foot="foot"
      >
        <div className="desktop-left-dock__body">
          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Blinds</span>
            <span className="desktop-left-dock__value">
              {blindsLabel}
              {safeAnte > 0 ? ` Ante ${formatChips(safeAnte)}` : ''}
            </span>
          </div>

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Your Stack</span>
            <span className="desktop-left-dock__value">
              {formatChips(heroStack)}
              {heroBb !== null ? ` (${heroBb} BB)` : ''}
            </span>
          </div>

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Seats Filled</span>
            <span className="desktop-left-dock__value">
              {safeSeated} / {safeMaxPlayers}
            </span>
          </div>

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Current Pot</span>
            <span className="desktop-left-dock__value">{formatChips(pot)}</span>
          </div>

          {safeHandNumber > 0 && (
            <div className="desktop-left-dock__row">
              <span className="desktop-left-dock__label">Hand Number</span>
              <span className="desktop-left-dock__value">#{safeHandNumber}</span>
            </div>
          )}

          {!isTournament && sessionStats && (
            <>
              <div className="desktop-left-dock__divider" />
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Session Net</span>
                <span className={`desktop-left-dock__value ${netTone}`}>
                  {netSign}
                  {formatChips(net)} ({bbSign}
                  {bbWon.toFixed(1)} BB)
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Session Time</span>
                <span className="desktop-left-dock__value">
                  {formatDuration(sessionStats.sessionStartTime)}
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">VPIP / PFR</span>
                <span className="desktop-left-dock__value">
                  {Math.round(finiteOrZero(sessionStats.vpipPercent))}% /{' '}
                  {Math.round(finiteOrZero(sessionStats.pfrPercent))}%
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Pace</span>
                <span className="desktop-left-dock__value">
                  {Math.round(finiteOrZero(sessionStats.handsPerHour))} Hands/Hr
                </span>
              </div>
            </>
          )}

          {isTournament && onOpenTournamentLobby && (
            <button
              type="button"
              className="desktop-left-dock__action sc-ink--blue"
              onClick={onOpenTournamentLobby}
            >
              Open Tournament Lobby
            </button>
          )}
        </div>
      </SpadeConsole>
    </aside>
  );
}

export default DesktopLeftDock;

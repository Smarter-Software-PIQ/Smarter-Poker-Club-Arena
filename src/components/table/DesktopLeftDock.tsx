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
import { formatBigBlinds, cutFixed } from '../../utils/format';
import { SpadeConsole } from '../console/SpadeConsole';
import { sessionStatsService, type SessionStats } from '../../services/SessionStatsService';
import type { TournamentHudSnapshot } from '../tournament/TournamentHUD';
import { masterBus } from '../../core/MasterBus';
import { serverNow } from '../../utils/serverClock';
import './DesktopLeftDock.css';

export interface DesktopLeftDockProps {
  isOpen: boolean;
  onClose: () => void;
  tableId?: string;
  tableName: string;
  isTournament: boolean;
  blindsLabel: string;
  ante: number;
  bigBlind: number;
  smallBlind?: number;
  heroStack: number;
  effectiveStack?: number | null;
  seatedCount: number;
  maxPlayers: number;
  pot: number;
  handNumber: number;
  hasBbjBanner?: boolean;
  tournamentSnapshot?: TournamentHudSnapshot | null;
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

function formatCountdown(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(remainingSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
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
  tableId,
  tableName,
  isTournament,
  blindsLabel,
  ante,
  bigBlind,
  smallBlind,
  heroStack,
  effectiveStack,
  seatedCount,
  maxPlayers,
  pot,
  handNumber,
  hasBbjBanner = false,
  tournamentSnapshot = null,
  sessionStats,
  onOpenTournamentLobby,
}: DesktopLeftDockProps) {
  const dockRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const focusInsideRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [, setDurationTick] = useState(0);
  const [, setCountdownTick] = useState(0);
  const [liveSessionStats, setLiveSessionStats] = useState<SessionStats | null>(null);

  useEffect(() => {
    setLiveSessionStats(null);
    if (!isOpen || isTournament || !tableId) return;
    const unsub = masterBus.subscribe('SESSION_STATS_UPDATE', (event) => {
      const payload = event.payload as unknown as
        | { tableId?: string; stats?: SessionStats }
        | undefined;
      if (!payload || payload.tableId !== tableId) return;
      const latest = sessionStatsService.getStats(tableId) ?? payload.stats ?? null;
      if (latest) setLiveSessionStats({ ...latest });
    });
    return () => unsub();
  }, [isOpen, isTournament, tableId]);

  const effectiveSessionStats = liveSessionStats ?? sessionStats;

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

  const trackSessionTime = isOpen && !isTournament && Boolean(effectiveSessionStats);
  useEffect(() => {
    if (!trackSessionTime) return;
    const timer = window.setInterval(() => {
      setDurationTick((t) => t + 1);
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [trackSessionTime]);

  const countdownTargetMs =
    isOpen && isTournament && tournamentSnapshot?.levelEndsAtMs != null
      ? tournamentSnapshot.levelEndsAtMs
      : null;
  const trackTournamentCountdown =
    countdownTargetMs !== null &&
    (!tournamentSnapshot?.isClockPaused || tournamentSnapshot?.isBreak);
  useEffect(() => {
    if (!trackTournamentCountdown) return;
    const timer = window.setInterval(() => {
      setCountdownTick((t) => (t + 1) % 3600);
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [trackTournamentCountdown]);

  const resolvedBigBlind =
    tournamentSnapshot?.currentBigBlind && tournamentSnapshot.currentBigBlind > 0
      ? tournamentSnapshot.currentBigBlind
      : bigBlind;
  const resolvedSmallBlind =
    tournamentSnapshot?.currentSmallBlind && tournamentSnapshot.currentSmallBlind > 0
      ? tournamentSnapshot.currentSmallBlind
      : typeof smallBlind === 'number' && Number.isFinite(smallBlind) && smallBlind > 0
        ? smallBlind
        : resolvedBigBlind > 0
          ? resolvedBigBlind / 2
          : 0;
  const resolvedAnte =
    tournamentSnapshot?.currentAnte !== null &&
    tournamentSnapshot?.currentAnte !== undefined &&
    Number.isFinite(tournamentSnapshot.currentAnte)
      ? tournamentSnapshot.currentAnte
      : finiteOrZero(ante);

  const heroBb = useMemo(() => {
    if (
      !Number.isFinite(resolvedBigBlind) ||
      resolvedBigBlind <= 0 ||
      !Number.isFinite(heroStack)
    ) {
      return null;
    }
    return Math.round((heroStack / resolvedBigBlind) * 10) / 10;
  }, [resolvedBigBlind, heroStack]);

  const effectiveBb = useMemo(() => {
    if (
      typeof effectiveStack !== 'number' ||
      !Number.isFinite(effectiveStack) ||
      effectiveStack <= 0 ||
      !Number.isFinite(resolvedBigBlind) ||
      resolvedBigBlind <= 0
    ) {
      return null;
    }
    return Math.round((effectiveStack / resolvedBigBlind) * 10) / 10;
  }, [effectiveStack, resolvedBigBlind]);

  const avgStackBb = useMemo(() => {
    const avg = tournamentSnapshot?.averageStack;
    if (
      typeof avg !== 'number' ||
      !Number.isFinite(avg) ||
      avg <= 0 ||
      !Number.isFinite(resolvedBigBlind) ||
      resolvedBigBlind <= 0
    ) {
      return null;
    }
    return Math.round((avg / resolvedBigBlind) * 10) / 10;
  }, [tournamentSnapshot?.averageStack, resolvedBigBlind]);

  const heroMRatio = useMemo(() => {
    if (!isTournament || !Number.isFinite(heroStack) || heroStack <= 0) return null;
    const activeCount = Math.max(2, Math.trunc(finiteOrZero(seatedCount)));
    const orbitCost = resolvedSmallBlind + resolvedBigBlind + resolvedAnte * activeCount;
    if (!Number.isFinite(orbitCost) || orbitCost <= 0) return null;
    return Math.round((heroStack / orbitCost) * 10) / 10;
  }, [isTournament, heroStack, seatedCount, resolvedSmallBlind, resolvedBigBlind, resolvedAnte]);

  if (!isOpen) return null;

  const net = finiteOrZero(effectiveSessionStats?.profitLoss);
  const netSign = net > 0 ? '+' : '';
  const netTone = net > 0 ? 'sc-ink--green' : net < 0 ? 'sc-ink--red' : 'sc-ink--muted';
  const bbWon = finiteOrZero(effectiveSessionStats?.bigBlindsWon);
  const bbSign = bbWon > 0 ? '+' : '';
  const safeAnte = finiteOrZero(resolvedAnte);
  const safeSeated = Math.max(0, Math.trunc(finiteOrZero(seatedCount)));
  const safeMaxPlayers = Math.max(0, Math.trunc(finiteOrZero(maxPlayers)));
  const safeHandNumber = Math.max(0, Math.trunc(finiteOrZero(handNumber)));

  const remainingSeconds =
    countdownTargetMs !== null ? Math.max(0, (countdownTargetMs - serverNow()) / 1000) : null;
  const countdownText =
    remainingSeconds !== null
      ? formatCountdown(remainingSeconds)
      : tournamentSnapshot?.isClockPaused
        ? 'Paused'
        : null;
  const countdownUrgent = remainingSeconds !== null && remainingSeconds <= 60;
  const tournamentPill = tournamentSnapshot?.isBreak
    ? 'Break'
    : tournamentSnapshot?.levelNumber
      ? `Level ${tournamentSnapshot.levelNumber}`
      : 'Live';

  return (
    <aside
      ref={dockRef}
      className={`desktop-left-dock${hasBbjBanner ? ' desktop-left-dock--below-bbj' : ''}`}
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
            ? tournamentPill
            : effectiveSessionStats
              ? `${Math.max(0, Math.trunc(finiteOrZero(effectiveSessionStats.handsPlayed)))} Hands`
              : 'Ready'
        }
        pillInk={isTournament ? 'blue' : net > 0 ? 'green' : net < 0 ? 'red' : 'blue'}
        foot="foot"
      >
        <div className="desktop-left-dock__body">
          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Blinds</span>
            <span className="desktop-left-dock__value">
              {tournamentSnapshot?.currentBlindsLabel || blindsLabel}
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

          {typeof effectiveStack === 'number' &&
            Number.isFinite(effectiveStack) &&
            effectiveStack > 0 && (
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Effective Stack</span>
                <span className="desktop-left-dock__value desktop-left-dock__value--blue">
                  {formatChips(effectiveStack)}
                  {effectiveBb !== null ? ` (${effectiveBb} BB)` : ''}
                </span>
              </div>
            )}

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Seats Filled</span>
            <span className="desktop-left-dock__value">
              {safeSeated} / {safeMaxPlayers}
            </span>
          </div>

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Current Pot</span>
            <span className="desktop-left-dock__value">
              {formatChips(pot)}
              {pot > 0 && resolvedBigBlind > 0
                ? ` (${formatBigBlinds(pot, resolvedBigBlind)})`
                : ''}
            </span>
          </div>

          {safeHandNumber > 0 && (
            <div className="desktop-left-dock__row">
              <span className="desktop-left-dock__label">Hand Number</span>
              <span className="desktop-left-dock__value">#{safeHandNumber}</span>
            </div>
          )}

          {isTournament && (tournamentSnapshot || heroMRatio !== null) && (
            <>
              <div className="desktop-left-dock__divider" />
              {tournamentSnapshot?.levelNumber !== null &&
                tournamentSnapshot?.levelNumber !== undefined && (
                  <div className="desktop-left-dock__row">
                    <span className="desktop-left-dock__label">Level</span>
                    <span className="desktop-left-dock__value">
                      {tournamentSnapshot.isBreak
                        ? 'Break'
                        : `Level ${tournamentSnapshot.levelNumber}`}
                    </span>
                  </div>
                )}
              {countdownText && (
                <div className="desktop-left-dock__row">
                  <span className="desktop-left-dock__label">Time Left</span>
                  <span
                    className={`desktop-left-dock__value${countdownUrgent ? ' desktop-left-dock__value--urgent' : ' desktop-left-dock__value--blue'}`}
                  >
                    {countdownText}
                  </span>
                </div>
              )}
              {tournamentSnapshot?.nextBlindsLabel && (
                <div className="desktop-left-dock__row">
                  <span className="desktop-left-dock__label">Next Level</span>
                  <span className="desktop-left-dock__value">
                    {tournamentSnapshot.nextBlindsLabel}
                  </span>
                </div>
              )}
              {tournamentSnapshot?.playersRemaining !== null &&
                tournamentSnapshot?.playersRemaining !== undefined && (
                  <div className="desktop-left-dock__row">
                    <span className="desktop-left-dock__label">Players Left</span>
                    <span className="desktop-left-dock__value">
                      {tournamentSnapshot.playersRemaining.toLocaleString('en-US')}
                      {tournamentSnapshot.heroRank !== null
                        ? ` (Rank #${tournamentSnapshot.heroRank})`
                        : ''}
                    </span>
                  </div>
                )}
              {tournamentSnapshot?.averageStack !== null &&
                tournamentSnapshot?.averageStack !== undefined &&
                tournamentSnapshot.averageStack > 0 && (
                  <div className="desktop-left-dock__row">
                    <span className="desktop-left-dock__label">Avg Stack</span>
                    <span className="desktop-left-dock__value">
                      {formatChips(tournamentSnapshot.averageStack)}
                      {avgStackBb !== null ? ` (${avgStackBb} BB)` : ''}
                    </span>
                  </div>
                )}
              {heroMRatio !== null && (
                <div className="desktop-left-dock__row">
                  <span className="desktop-left-dock__label">Hero M-Ratio</span>
                  <span className="desktop-left-dock__value">{heroMRatio.toFixed(1)}</span>
                </div>
              )}
            </>
          )}

          {!isTournament && effectiveSessionStats && (
            <>
              <div className="desktop-left-dock__divider" />
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Session Net</span>
                <span className={`desktop-left-dock__value ${netTone}`}>
                  {netSign}
                  {formatChips(net)} ({bbSign}
                  {cutFixed(bbWon, 1)} BB)
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Session Time</span>
                <span className="desktop-left-dock__value">
                  {formatDuration(effectiveSessionStats.sessionStartTime)}
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">VPIP / PFR</span>
                <span className="desktop-left-dock__value">
                  {Math.round(finiteOrZero(effectiveSessionStats.vpipPercent))}% /{' '}
                  {Math.round(finiteOrZero(effectiveSessionStats.pfrPercent))}%
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Pace</span>
                <span className="desktop-left-dock__value">
                  {Math.round(finiteOrZero(effectiveSessionStats.handsPerHour))} Hands/Hr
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

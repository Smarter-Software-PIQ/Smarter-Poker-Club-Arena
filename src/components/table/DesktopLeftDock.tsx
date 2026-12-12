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

import React, { useMemo } from 'react';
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
  const elapsedMin = Math.max(0, Math.floor((Date.now() - startedAtMs) / 60_000));
  const hrs = Math.floor(elapsedMin / 60);
  const mins = elapsedMin % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function formatChips(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2);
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
  const heroBb = useMemo(() => {
    if (!Number.isFinite(bigBlind) || bigBlind <= 0 || !Number.isFinite(heroStack)) return null;
    return Math.round((heroStack / bigBlind) * 10) / 10;
  }, [bigBlind, heroStack]);

  if (!isOpen) return null;

  const net = sessionStats?.profitLoss ?? 0;
  const netSign = net > 0 ? '+' : '';
  const netTone = net > 0 ? 'sc-ink--green' : net < 0 ? 'sc-ink--red' : 'sc-ink--muted';

  return (
    <aside
      className="desktop-left-dock"
      aria-label={isTournament ? 'Tournament Dock' : 'Session Dock'}
    >
      <SpadeConsole
        onClose={onClose}
        as="div"
        eyebrow={isTournament ? 'Tournament Wing' : 'Cash Session'}
        title={tableName || (isTournament ? 'Tournament' : 'Table Info')}
        crest="flat"
        pill={isTournament ? 'Live' : sessionStats ? `${sessionStats.handsPlayed} Hands` : 'Ready'}
        pillInk={isTournament ? 'blue' : net > 0 ? 'green' : net < 0 ? 'red' : 'blue'}
        foot="foot"
      >
        <div className="desktop-left-dock__body">
          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Blinds</span>
            <span className="desktop-left-dock__value">
              {blindsLabel}
              {ante > 0 ? ` Ante ${formatChips(ante)}` : ''}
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
              {seatedCount} / {maxPlayers}
            </span>
          </div>

          <div className="desktop-left-dock__row">
            <span className="desktop-left-dock__label">Current Pot</span>
            <span className="desktop-left-dock__value">{formatChips(pot)}</span>
          </div>

          {handNumber > 0 && (
            <div className="desktop-left-dock__row">
              <span className="desktop-left-dock__label">Hand Number</span>
              <span className="desktop-left-dock__value">#{handNumber}</span>
            </div>
          )}

          {!isTournament && sessionStats && (
            <>
              <div className="desktop-left-dock__divider" />
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Session Net</span>
                <span className={`desktop-left-dock__value ${netTone}`}>
                  {netSign}
                  {formatChips(net)} ({netSign}
                  {sessionStats.bigBlindsWon.toFixed(1)} BB)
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
                  {Math.round(sessionStats.vpipPercent)}% / {Math.round(sessionStats.pfrPercent)}%
                </span>
              </div>
              <div className="desktop-left-dock__row">
                <span className="desktop-left-dock__label">Pace</span>
                <span className="desktop-left-dock__value">
                  {Math.round(sessionStats.handsPerHour)} Hands/Hr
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

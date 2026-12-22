/**
 * WAVE 2 LIGHTNING IN-POOL SESSION HUD (2026-12-22).
 *
 * Mounts in TablePage hudUpperRight (empty in Lightning rooms) and provides:
 *  1. Live pool count, session hands, hands/hr pace.
 *  2. 1-tap seamless Auto-Top-Up toggle (wired to TablePage isAutoRebuyEnabled).
 *  3. 1-tap non-blocking Last Hand mini-replayer drawer (close X, never leaves pool).
 *  4. 1-tap cross-pool sibling quick-add (NLH <-> PLO4 within multi-table limit).
 *  5. One-time 4s Lightning onboarding tip (persisted via usePlayerPreference).
 *  6. Post-5-hand 5 PM Peak Alert opt-in prompt (persisted via usePlayerPreference).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import {
  fetchLightningPrimeTime,
  setLightningPrimeTimeEveningAlerts,
  type PrimeTimeGame,
} from '../../lightning/lightningPrimeTime';
import {
  fetchLightningRecentHands,
  type LightningRecentHand,
} from '../../lightning/lightningSessionApi';
import { titleCase } from '../../utils/titleCase';
import { useLightningPoolHealth, useLightningSessionStats } from './useLightningSessionData';
import './LightningInPoolHud.css';

export interface LightningInPoolHudProps {
  clusterId: string;
  poolSessionId: string;
  clubId: string | null | undefined;
  handCountRefreshKey: number;
  autoTopUpEnabled: boolean;
  onToggleAutoTopUp: () => void;
  onOpenSiblingPool: (gameId: string) => void;
  canAddAnotherTable?: boolean;
}

export function LightningInPoolHud({
  clusterId,
  poolSessionId,
  clubId,
  handCountRefreshKey,
  autoTopUpEnabled,
  onToggleAutoTopUp,
  onOpenSiblingPool,
  canAddAnotherTable = true,
}: LightningInPoolHudProps) {
  const { stats } = useLightningSessionStats(poolSessionId, String(handCountRefreshKey), true);
  const health = useLightningPoolHealth(clusterId, true);

  const [onboardingSeen, setOnboardingSeen] = usePlayerPreference<boolean>(
    'TablePage:lightningOnboardingSeen',
    false
  );
  const [eveningPromptSeen, setEveningPromptSeen] = usePlayerPreference<boolean>(
    'Lightning:eveningAlertPromptSeen',
    false
  );
  const [eveningAlertsEnabled, setEveningAlertsEnabled] = useState<boolean | null>(null);
  const [savingEveningAlert, setSavingEveningAlert] = useState(false);
  const [siblings, setSiblings] = useState<PrimeTimeGame[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recentHands, setRecentHands] = useState<LightningRecentHand[]>([]);
  const [loadingHands, setLoadingHands] = useState(false);
  const [tipVisible, setTipVisible] = useState(false);
  const mountedRef = useRef(true);
  const recentHandsReqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recentHandsReqRef.current += 1;
    };
  }, []);

  // Reset drawer & stale hands when switching pool sessions.
  useEffect(() => {
    recentHandsReqRef.current += 1;
    setDrawerOpen(false);
    setRecentHands([]);
    setLoadingHands(false);
  }, [poolSessionId]);

  // Fetch sibling live pools & current evening-alert state once per club/cluster.
  useEffect(() => {
    if (!clubId) {
      setEveningAlertsEnabled(null);
      setSiblings([]);
      return undefined;
    }
    let live = true;
    void fetchLightningPrimeTime(clubId).then((pt) => {
      if (!live) return;
      // Only treat eveningAlerts as authoritative when the server returned a
      // live/scheduled response for this union; never prompt on error fallback.
      const authoritative =
        pt.loaded !== false && (pt.inWindow || pt.nextStartsAtMs !== null || pt.games.length > 0);
      setEveningAlertsEnabled(authoritative ? pt.eveningAlerts : null);
      setSiblings(pt.games.filter((g) => g.gameId !== clusterId && g.liveTables > 0));
    });
    return () => {
      live = false;
    };
  }, [clubId, clusterId]);

  // Show one-time onboarding tip briefly on first Lightning session only, and
  // persist seen=true on auto-dismiss so it never re-shows on reload.
  useEffect(() => {
    if (onboardingSeen) {
      setTipVisible(false);
      return undefined;
    }
    setTipVisible(true);
    const t = setTimeout(() => {
      setTipVisible(false);
      setOnboardingSeen(true);
    }, 4500);
    return () => clearTimeout(t);
  }, [onboardingSeen, setOnboardingSeen]);

  const dismissOnboarding = useCallback(() => {
    setTipVisible(false);
    setOnboardingSeen(true);
  }, [setOnboardingSeen]);

  const toggleLastHandDrawer = useCallback(async () => {
    const next = !drawerOpen;
    setDrawerOpen(next);
    if (!next) {
      recentHandsReqRef.current += 1;
      setLoadingHands(false);
      return;
    }
    const reqId = ++recentHandsReqRef.current;
    setLoadingHands(true);
    const rows = await fetchLightningRecentHands({ limit: 5, poolSessionId }).catch(() => []);
    if (!mountedRef.current || recentHandsReqRef.current !== reqId) return;
    setRecentHands(rows);
    setLoadingHands(false);
  }, [drawerOpen, poolSessionId]);

  const acceptEveningAlert = useCallback(async () => {
    if (savingEveningAlert) return;
    setSavingEveningAlert(true);
    const saved = await setLightningPrimeTimeEveningAlerts(true);
    setSavingEveningAlert(false);
    if (saved === true) setEveningAlertsEnabled(true);
    setEveningPromptSeen(true);
  }, [savingEveningAlert, setEveningPromptSeen]);

  const handsPlayed = stats?.hands ?? 0;
  const handsPerHour = stats?.handsPerHour ?? null;
  const poolPlayers = health?.players ?? null;
  const primarySibling = useMemo(
    () => (canAddAnotherTable && siblings.length > 0 ? siblings[0] : null),
    [canAddAnotherTable, siblings]
  );

  const showEveningPrompt =
    handsPlayed >= 5 && eveningAlertsEnabled === false && !eveningPromptSeen;

  return (
    <div className="lightning-hud" data-testid="lightning-in-pool-hud">
      <div className="lightning-hud__bar">
        {poolPlayers !== null ? (
          <span className="lightning-hud__stat" data-testid="lightning-hud-players">
            {`${poolPlayers} Playing`}
          </span>
        ) : null}
        <span className="lightning-hud__stat" data-testid="lightning-hud-hands">
          {`${handsPlayed} ${handsPlayed === 1 ? 'Hand' : 'Hands'}`}
        </span>
        {handsPerHour !== null && handsPerHour >= 10 ? (
          <span className="lightning-hud__stat" data-testid="lightning-hud-pace">
            {`${Math.round(handsPerHour)}/Hr`}
          </span>
        ) : null}
        <button
          type="button"
          className={`lightning-hud__btn${autoTopUpEnabled ? ' lightning-hud__btn--on' : ''}`}
          aria-pressed={autoTopUpEnabled}
          data-testid="lightning-hud-auto-topup"
          onClick={onToggleAutoTopUp}
        >
          {autoTopUpEnabled ? 'Auto Top-Up: On' : 'Auto Top-Up: Off'}
        </button>
        <button
          type="button"
          className={`lightning-hud__btn${drawerOpen ? ' lightning-hud__btn--on' : ''}`}
          aria-expanded={drawerOpen}
          data-testid="lightning-hud-last-hand"
          onClick={() => void toggleLastHandDrawer()}
        >
          Last Hand
        </button>
        {primarySibling ? (
          <button
            type="button"
            className="lightning-hud__btn"
            data-testid="lightning-hud-sibling-add"
            onClick={() => onOpenSiblingPool(primarySibling.gameId)}
          >
            {`+ ${titleCase(primarySibling.label)}`}
          </button>
        ) : null}
      </div>

      {drawerOpen ? (
        <aside
          className="lightning-hud__drawer"
          role="dialog"
          aria-label="Recent Lightning Hands"
          data-testid="lightning-last-hand-drawer"
        >
          <div className="lightning-hud__drawer-head">
            <span>Recent Lightning Hands</span>
            <button
              type="button"
              className="lightning-hud__close"
              aria-label="Close Recent Hands"
              onClick={() => setDrawerOpen(false)}
            >
              &times;
            </button>
          </div>
          {loadingHands ? (
            <p>Loading Recent Hands...</p>
          ) : recentHands.length === 0 ? (
            <p>No Completed Hands Yet.</p>
          ) : (
            <ul className="lightning-hud__hand-list">
              {recentHands.map((h) => (
                <li key={h.handId} className="lightning-hud__hand-row">
                  <span>
                    {h.handNumber !== null && h.handNumber !== undefined
                      ? `Hand #${h.handNumber}`
                      : 'Recent Hand'}
                  </span>
                  <span>
                    {h.net !== null && h.net !== undefined
                      ? h.net > 0
                        ? `+${h.net.toFixed(2)} Chips`
                        : h.net < 0
                          ? `${h.net.toFixed(2)} Chips`
                          : '0.00 Chips'
                      : 'Settled'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </aside>
      ) : null}

      {tipVisible ? (
        <div className="lightning-hud__tip" role="status" data-testid="lightning-onboarding-tip">
          <span>Tap Fast Fold Anytime To Jump Straight To A New Hand. Zero Waiting.</span>
          <button
            type="button"
            className="lightning-hud__close"
            aria-label="Dismiss Onboarding Tip"
            onClick={dismissOnboarding}
          >
            &times;
          </button>
        </div>
      ) : null}

      {showEveningPrompt ? (
        <div
          className="lightning-hud__prompt"
          role="status"
          data-testid="lightning-evening-alert-prompt"
        >
          <span>Want A 5 PM Peak Alert When Lightning Pools Hit 24 Players?</span>
          <button
            type="button"
            className="lightning-hud__btn lightning-hud__btn--on"
            disabled={savingEveningAlert}
            data-testid="lightning-evening-alert-accept"
            onClick={() => void acceptEveningAlert()}
          >
            Turn On
          </button>
          <button
            type="button"
            className="lightning-hud__close"
            aria-label="Dismiss Peak Alert Prompt"
            onClick={() => setEveningPromptSeen(true)}
          >
            &times;
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default LightningInPoolHud;

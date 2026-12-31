/**
 * LIGHTNING TABLE CONTROLS.
 *
 * Mounts in TablePage hudUpperRight (empty in Lightning rooms) and holds only
 * the seated player's own controls:
 *  1. Auto Top-Up toggle (wired to TablePage isAutoRebuyEnabled).
 *  2. Last Hand mini-replayer drawer (close X, never leaves the table).
 *  3. One-time 4s Fast Fold tip (persisted via usePlayerPreference).
 *
 * OWNER RULING 2026-12-22/23: Lightning pools are INTERNAL. No pool count,
 * pace, other-pool offer or pool alert prompt is ever shown to a player.
 * tests/lightning/lightning-pools-are-never-shown-to-players.law.test.tsx
 */
import { cutFixed } from '../../utils/format';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import {
  fetchLightningRecentHands,
  type LightningRecentHand,
} from '../../lightning/lightningSessionApi';
import './LightningInPoolHud.css';

export interface LightningInPoolHudProps {
  poolSessionId: string;
  autoTopUpEnabled: boolean;
  onToggleAutoTopUp: () => void;
}

export function LightningInPoolHud({
  poolSessionId,
  autoTopUpEnabled,
  onToggleAutoTopUp,
}: LightningInPoolHudProps) {
  const [onboardingSeen, setOnboardingSeen] = usePlayerPreference<boolean>(
    'TablePage:lightningOnboardingSeen',
    false
  );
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

  return (
    <div className="lightning-hud" data-testid="lightning-in-pool-hud">
      <div className="lightning-hud__bar">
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
                        ? `+${cutFixed(h.net, 2)} Chips`
                        : h.net < 0
                          ? `${cutFixed(h.net, 2)} Chips`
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
    </div>
  );
}

export default LightningInPoolHud;

/**
 * ===========================================================================
 *  PER-PLAYER PROMO FORENSIC DRAWER (PHASE 2 TRACK B)
 * ===========================================================================
 *
 * Shared operator/agent forensic drawer displaying a player's exact cashable vs
 * promo locked balances, pending rakeback, effective min/max cash-out limits,
 * grant-by-grant 2x/4x play-through targets and expiry countdowns, and recent
 * cash-out history.
 */
import { useEffect, useState } from 'react';
import { formatWalletChips } from '../../utils/format';
import { sumChips } from '../../utils/cashierAmount';
import {
  readPlayerPromoForensicLedger,
  type PlayerPromoForensicLedger,
} from '../../services/PromoOperatorAnalyticsService';

function formatCountdown(expiresAt: string | null, closedAt: string | null): string {
  if (closedAt) return 'Closed';
  if (!expiresAt) return 'No Expiry';
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs)) return 'Unknown';
  if (diffMs <= 0) return 'Expired';
  const totalHours = Math.ceil(diffMs / 3_600_000);
  if (totalHours < 24) return `${totalHours}h Left`;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h Left` : `${days}d Left`;
}

export default function PlayerPromoForensicDrawer({
  clubId,
  userId,
  onClose,
}: {
  clubId: string;
  userId: string;
  onClose: () => void;
}) {
  const [ledger, setLedger] = useState<PlayerPromoForensicLedger | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLedger(null);
    void (async () => {
      const data = await readPlayerPromoForensicLedger(clubId, userId);
      if (!cancelled) {
        setLedger(data);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clubId, userId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Player Promo Forensic Ledger"
      data-testid="player-promo-forensic-drawer"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1100,
        background: 'rgba(0, 0, 0, 0.72)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(640px, 100vw)',
          height: '100%',
          overflowY: 'auto',
          background: '#11161f',
          color: '#e5ecf5',
          borderLeft: '1px solid rgba(255,255,255,0.12)',
          padding: '20px',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            marginBottom: '14px',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            paddingBottom: '10px',
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: '16px' }}>
              {ledger ? ledger.playerName : 'Player Promo Forensic Ledger'}
            </h3>
            {ledger && (
              <div style={{ fontSize: '12px', opacity: 0.72 }}>
                {ledger.playerUsername ? `@${ledger.playerUsername} - ` : ''}
                {ledger.clubName}
              </div>
            )}
          </div>
          <button
            type="button"
            data-testid="forensic-drawer-close"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: '1px solid rgba(255,255,255,0.2)',
              color: '#e5ecf5',
              padding: '4px 10px',
              cursor: 'pointer',
              fontSize: '12px',
            }}
          >
            Close
          </button>
        </div>

        {loading ? (
          <div style={{ fontSize: '13px', opacity: 0.8 }}>Loading Forensic Ledger...</div>
        ) : !ledger ? (
          <div style={{ fontSize: '13px', color: '#FA383E' }}>
            Forensic Ledger Unavailable For This Player.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: '8px',
              }}
            >
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Wallet Balance</div>
                <div style={{ fontSize: '15px', fontWeight: 700 }} data-testid="forensic-wallet">
                  {formatWalletChips(ledger.walletBalance)}
                </div>
              </div>
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Cashable Now</div>
                <div
                  style={{ fontSize: '15px', fontWeight: 700, color: '#31A24C' }}
                  data-testid="forensic-cashable"
                >
                  {formatWalletChips(ledger.cashableNow)}
                </div>
              </div>
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Locked Principal</div>
                <div style={{ fontSize: '15px', fontWeight: 700 }}>
                  {formatWalletChips(ledger.lockedPrincipal)}
                </div>
              </div>
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Locked Profit (2x)</div>
                <div style={{ fontSize: '15px', fontWeight: 700 }}>
                  {formatWalletChips(ledger.lockedProfit)}
                </div>
              </div>
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Total Promo Locked</div>
                <div style={{ fontSize: '15px', fontWeight: 700 }}>
                  {formatWalletChips(sumChips([ledger.lockedPrincipal, ledger.lockedProfit]))}
                </div>
              </div>
              <div style={{ padding: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '11px', opacity: 0.7 }}>Pending Rakeback</div>
                <div style={{ fontSize: '15px', fontWeight: 700 }} data-testid="forensic-rakeback">
                  {formatWalletChips(ledger.pendingRakeback)}
                </div>
              </div>
            </div>

            <div
              style={{
                fontSize: '12px',
                padding: '8px 10px',
                border: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <span>
                Min Cashout:{' '}
                <strong>
                  {ledger.effectiveMinCashout > 0
                    ? `${formatWalletChips(ledger.effectiveMinCashout)} Chips`
                    : 'None'}
                </strong>
              </span>
              <span>
                Max/Req:{' '}
                <strong>
                  {ledger.effectiveCaps && ledger.effectiveCaps.maxCashoutPerRequest > 0
                    ? `${formatWalletChips(ledger.effectiveCaps.maxCashoutPerRequest)} Chips`
                    : 'Unlimited'}
                </strong>
              </span>
              <span>
                Max Daily:{' '}
                <strong>
                  {ledger.effectiveCaps && ledger.effectiveCaps.maxDailyCashout > 0
                    ? `${formatWalletChips(ledger.effectiveCaps.maxDailyCashout)} Chips`
                    : 'Unlimited'}
                </strong>
              </span>
              <span>
                Cooldown:{' '}
                <strong>
                  {ledger.cashoutCooldownHours > 0 ? `${ledger.cashoutCooldownHours}h` : 'Off'}
                </strong>
              </span>
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px 0', fontSize: '13px' }}>
                Promo Grants ({ledger.grants.length})
              </h4>
              {ledger.grants.length === 0 ? (
                <div style={{ fontSize: '12px', opacity: 0.7 }}>No Promo Grants Recorded.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table
                    style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}
                    data-testid="forensic-grants-table"
                  >
                    <thead>
                      <tr
                        style={{
                          textAlign: 'left',
                          borderBottom: '1px solid rgba(255,255,255,0.12)',
                        }}
                      >
                        <th style={{ padding: '4px 6px' }}>Source</th>
                        <th style={{ padding: '4px 6px' }}>Granted</th>
                        <th style={{ padding: '4px 6px' }}>Remaining</th>
                        <th style={{ padding: '4px 6px' }}>Target</th>
                        <th style={{ padding: '4px 6px' }}>Expiry / Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.grants.map((g) => (
                        <tr key={g.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                          <td style={{ padding: '5px 6px' }}>
                            <div>{g.sourceKind}</div>
                            <div style={{ opacity: 0.65, fontSize: '10px' }}>{g.sourceRef}</div>
                          </td>
                          <td style={{ padding: '5px 6px' }}>{formatWalletChips(g.amount)}</td>
                          <td style={{ padding: '5px 6px' }}>{formatWalletChips(g.remaining)}</td>
                          <td style={{ padding: '5px 6px' }}>
                            {formatWalletChips(g.feeTarget)} ({g.multiplier}x)
                          </td>
                          <td style={{ padding: '5px 6px' }}>
                            {g.closedAt
                              ? `Closed (${g.closeReason ?? 'Done'})`
                              : formatCountdown(g.expiresAt, g.closedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px 0', fontSize: '13px' }}>
                Recent Cash-Outs ({ledger.recentCashouts.length})
              </h4>
              {ledger.recentCashouts.length === 0 ? (
                <div style={{ fontSize: '12px', opacity: 0.7 }}>No Recent Cash-Outs.</div>
              ) : (
                <div
                  style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}
                  data-testid="forensic-cashouts-list"
                >
                  {ledger.recentCashouts.map((c) => (
                    <div
                      key={c.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '12px',
                        padding: '6px 8px',
                        border: '1px solid rgba(255,255,255,0.08)',
                      }}
                    >
                      <span>
                        <strong>{formatWalletChips(c.amount)} Chips</strong> - {c.status}
                        {c.isEscalated ? ' (Club Bank Escalated)' : ''}
                      </span>
                      <span style={{ opacity: 0.7 }}>{new Date(c.createdAt).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * ===========================================================================
 *  UNION SETTINGS - STANDARD MINIMUM CASH OUT & CLUB OVERRIDE OVERVIEW
 * ===========================================================================
 *
 * Lets Union Owners and Admins configure the union-wide standard minimum
 * cashout (default 50 chips), see every union club's effective minimum and
 * override badge, and inspect recent audit changes.
 */
import { useCallback, useEffect, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import { formatWalletChips } from '../../utils/format';
import {
  fetchCashoutSettingsAudit,
  fetchUnionMinCashoutSetting,
  parseClubMinCashoutInput,
  saveUnionMinCashout,
  type CashoutSettingsAuditEntry,
  type UnionMinCashoutSetting,
} from '../../lib/clubMinCashout';

function formatAuditValue(entry: CashoutSettingsAuditEntry, val: number | null): string {
  if (val === null) return 'Default (50.00 Chips)';
  if (val === 0) return 'No Minimum (0)';
  return `${formatWalletChips(val)} Chips`;
}

export default function UnionMinCashoutPanel({
  unionId,
  onUpdated,
}: {
  unionId: string | null;
  onUpdated?: (setting: UnionMinCashoutSetting) => void;
}) {
  const [setting, setSetting] = useState<UnionMinCashoutSetting | null>(null);
  const [inputText, setInputText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntries, setAuditEntries] = useState<CashoutSettingsAuditEntry[]>([]);

  useEffect(() => {
    setSetting(null);
    setInputText('');
    setInputError(null);
    setStatusMessage(null);
    setAuditOpen(false);
    setAuditEntries([]);
    if (!unionId) return;
    let cancelled = false;
    void (async () => {
      const loaded = await fetchUnionMinCashoutSetting(unionId);
      if (cancelled) return;
      setSetting(loaded);
      if (loaded) {
        setInputText(String(loaded.minCashout));
        onUpdated?.(loaded);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [unionId, onUpdated]);

  const loadAudit = useCallback(async () => {
    if (!unionId) return;
    setAuditLoading(true);
    try {
      const rows = await fetchCashoutSettingsAudit('union', unionId, 15);
      setAuditEntries(rows);
    } finally {
      setAuditLoading(false);
    }
  }, [unionId]);

  const toggleAudit = () => {
    const next = !auditOpen;
    setAuditOpen(next);
    if (next) void loadAudit();
  };

  const applySetting = useCallback(
    async (nextAmount: number | null) => {
      if (!unionId || !setting || busy) return;
      setBusy(true);
      setInputError(null);
      setStatusMessage(null);
      try {
        const res = await saveUnionMinCashout(unionId, nextAmount);
        if (!res.ok) {
          setInputError(res.error);
          return;
        }
        setSetting(res.setting);
        setInputText(String(res.setting.minCashout));
        onUpdated?.(res.setting);
        masterBus.emit('UNION_UPDATED', { unionId });
        if (nextAmount === null) {
          setStatusMessage(
            `Union Standard Reset To Default (${formatWalletChips(res.setting.defaultMinCashout)} Chips).`
          );
        } else if (nextAmount === 0) {
          setStatusMessage('Union Standard Minimum Cash Out Disabled (0 Chips).');
        } else {
          setStatusMessage(
            `Union Standard Minimum Cash Out Set To ${formatWalletChips(nextAmount)} Chips.`
          );
        }
        if (auditOpen) {
          void loadAudit();
        }
      } finally {
        setBusy(false);
      }
    },
    [unionId, setting, busy, onUpdated, auditOpen, loadAudit]
  );

  const handleSave = () => {
    const parsed = parseClubMinCashoutInput(inputText);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    void applySetting(parsed.amount);
  };

  if (!unionId || !setting) return null;

  const canEdit = setting.canEdit && !busy;
  const customCount = setting.clubs.filter((c) => c.source === 'club').length;
  const standardCount = setting.clubs.length - customCount;

  return (
    <div
      className="admin-card"
      style={{ padding: '20px', marginBottom: '16px' }}
      data-testid="union-min-cashout-panel"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap',
          marginBottom: '8px',
        }}
      >
        <h3 className="admin-card-title" style={{ margin: 0 }}>
          Union Standard Minimum Cash Out
        </h3>
        <span className="admin-badge" data-testid="union-min-cashout-current">
          {setting.minCashout > 0
            ? `${formatWalletChips(setting.minCashout)} Chips (${setting.isCustom ? 'Union Standard' : 'Platform Default'})`
            : 'No Minimum (Union Standard)'}
        </span>
      </div>

      <p
        className="admin-text-secondary"
        style={{ fontSize: '12px', marginTop: 0, marginBottom: '12px' }}
      >
        Every Club In This Union Inherits This Minimum Unless That Club Sets Its Own Override. Enter
        0 For No Union Minimum.
      </p>

      {setting.canEdit && (
        <div
          style={{
            display: 'flex',
            gap: '8px',
            alignItems: 'center',
            flexWrap: 'wrap',
            marginBottom: '10px',
          }}
        >
          <input
            className="admin-input"
            data-testid="union-min-cashout-input"
            type="text"
            inputMode="decimal"
            value={inputText}
            disabled={!canEdit}
            onChange={(e) => {
              setInputText(e.target.value);
              if (inputError) setInputError(null);
            }}
            placeholder={String(setting.defaultMinCashout)}
            style={{ maxWidth: '160px' }}
            aria-label="Union Standard Minimum Cash Out (Chips)"
          />
          <button
            type="button"
            className="admin-btn admin-btn-primary admin-btn-sm"
            data-testid="union-min-cashout-save"
            disabled={!canEdit}
            onClick={handleSave}
          >
            {busy ? 'Saving...' : 'Save Standard'}
          </button>
          {setting.isCustom && (
            <button
              type="button"
              className="admin-btn admin-btn-ghost admin-btn-sm"
              data-testid="union-min-cashout-reset"
              disabled={!canEdit}
              onClick={() => void applySetting(null)}
            >
              Reset To Default ({formatWalletChips(setting.defaultMinCashout)} Chips)
            </button>
          )}
        </div>
      )}

      {inputError && (
        <div role="alert" style={{ color: '#FA383E', fontSize: '12px', marginBottom: '8px' }}>
          {inputError}
        </div>
      )}
      {statusMessage && (
        <div role="status" style={{ color: '#31A24C', fontSize: '12px', marginBottom: '8px' }}>
          {statusMessage}
        </div>
      )}

      {setting.clubs.length > 0 && (
        <div style={{ marginTop: '12px' }} data-testid="union-min-cashout-clubs">
          <div
            style={{
              fontSize: '12px',
              fontWeight: 600,
              marginBottom: '6px',
              color: 'var(--text-secondary)',
            }}
          >
            Club Cashout Policy ({standardCount} Union Standard, {customCount} Custom Override)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {setting.clubs.map((club) => (
              <div
                key={club.clubId}
                data-testid={`union-club-min-row-${club.clubId}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '12px',
                  padding: '6px 8px',
                  border: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <span style={{ fontWeight: 600 }}>{club.clubName}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>
                    {club.effectiveMinCashout > 0
                      ? `${formatWalletChips(club.effectiveMinCashout)} Chips`
                      : 'No Minimum'}
                  </span>
                  <span
                    className="admin-badge"
                    style={{
                      background:
                        club.source === 'club'
                          ? 'rgba(245, 158, 11, 0.2)'
                          : 'rgba(69, 153, 255, 0.16)',
                      color: club.source === 'club' ? '#FBBF24' : '#7DD3FC',
                    }}
                  >
                    {club.source === 'club' ? 'Custom Override' : 'Union Standard'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ marginTop: '12px' }}>
        <button
          type="button"
          className="admin-btn admin-btn-ghost admin-btn-sm"
          data-testid="union-cashout-audit-toggle"
          onClick={toggleAudit}
        >
          {auditOpen ? 'Hide Recent Changes' : 'Recent Changes'}
        </button>
        {auditOpen && (
          <div
            style={{ marginTop: '8px', fontSize: '12px' }}
            data-testid="union-cashout-audit-list"
          >
            {auditLoading ? (
              <div className="admin-text-secondary">Loading Audit History...</div>
            ) : auditEntries.length === 0 ? (
              <div className="admin-text-secondary">No Cashout Setting Changes Recorded Yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {auditEntries.map((entry) => (
                  <div
                    key={entry.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '8px',
                      flexWrap: 'wrap',
                      padding: '6px 8px',
                      border: '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <span>
                      <strong>{entry.actorName}</strong> Changed Minimum Cash Out from{' '}
                      {formatAuditValue(entry, entry.oldValue)} to{' '}
                      {formatAuditValue(entry, entry.newValue)}
                    </span>
                    <span className="admin-text-secondary">
                      {new Date(entry.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

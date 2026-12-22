/**
 * ===========================================================================
 *  UNION SETTINGS - STANDARD MINIMUM CASH OUT, RISK CONTROLS & PRESETS
 * ===========================================================================
 *
 * Lets Union Owners and Admins configure:
 *   - Union-wide standard minimum cashout (default 50 chips)
 *   - Union default Max Cash-Out Per Request, Max Daily Cash-Out, and Stale
 *     Auto-Return TTL (hours)
 *   - Per-Campaign Promo Multiplier & Expiry Presets
 *   - One-click Audit CSV Export + recent settings audit history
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
import {
  parseAutoExpireHoursInput,
  parseCashoutCapInput,
  readUnionCashoutRiskControls,
  setUnionCashoutRiskControls,
  type UnionCashoutRiskControls,
} from '../../services/CashoutSettingsService';
import {
  formatAuditExportCsv,
  PROMO_PRESET_KEYS,
  readPromoAuditExport,
  readPromoCampaignPresets,
  savePromoCampaignPreset,
  triggerCsvDownload,
  type PromoCampaignPresetsSnapshot,
} from '../../services/PromoOperatorAnalyticsService';

function formatAuditLabel(key: CashoutSettingsAuditEntry['settingKey']): string {
  switch (key) {
    case 'cashout_cooldown_hours':
      return 'Cash-Out Cooldown';
    case 'max_cashout_per_request':
      return 'Max Cash Out Per Request';
    case 'max_daily_cashout':
      return 'Max Daily Cash Out';
    case 'cashout_auto_expire_hours':
      return 'Stale Auto-Return TTL';
    case 'cashout_union_rescue_escalate':
      return 'Union Rescue Escalation';
    case 'promo_campaign_presets':
      return 'Promo Campaign Preset';
    default:
      return 'Minimum Cash Out';
  }
}

function formatAuditValue(
  entry: CashoutSettingsAuditEntry,
  val: number | null,
  raw?: unknown
): string {
  if (
    entry.settingKey === 'promo_campaign_presets' ||
    entry.settingKey === 'cashout_union_rescue_escalate'
  ) {
    if (raw === null || raw === undefined) return 'Unset';
    return typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
  }
  if (
    entry.settingKey === 'cashout_auto_expire_hours' ||
    entry.settingKey === 'cashout_cooldown_hours'
  ) {
    if (val === null || val === 0) return 'Disabled (0h)';
    return `${val}h`;
  }
  if (entry.settingKey === 'max_cashout_per_request' || entry.settingKey === 'max_daily_cashout') {
    if (val === null || val === 0) return 'Unlimited (0)';
    return `${formatWalletChips(val)} Chips`;
  }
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

  // Phase 2 Track B: Union Default Risk Controls
  const [riskControls, setRiskControls] = useState<UnionCashoutRiskControls | null>(null);
  const [maxPerReqText, setMaxPerReqText] = useState('0');
  const [maxDailyText, setMaxDailyText] = useState('0');
  const [autoExpireText, setAutoExpireText] = useState('0');
  const [riskBusy, setRiskBusy] = useState(false);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [riskStatus, setRiskStatus] = useState<string | null>(null);

  // Phase 2 Track B: Per-Campaign Promo Presets
  const [presetsSnapshot, setPresetsSnapshot] = useState<PromoCampaignPresetsSnapshot | null>(null);
  const [selectedPresetKey, setSelectedPresetKey] = useState<string>('freeroll');
  const [profitMultText, setProfitMultText] = useState('2');
  const [principalMultText, setPrincipalMultText] = useState('4');
  const [expiryDaysText, setExpiryDaysText] = useState('30');
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [presetStatus, setPresetStatus] = useState<string | null>(null);

  // Phase 2 Track B: CSV Export
  const [exportBusy, setExportBusy] = useState(false);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntries, setAuditEntries] = useState<CashoutSettingsAuditEntry[]>([]);

  useEffect(() => {
    setSetting(null);
    setInputText('');
    setInputError(null);
    setStatusMessage(null);
    setRiskControls(null);
    setMaxPerReqText('0');
    setMaxDailyText('0');
    setAutoExpireText('0');
    setRiskError(null);
    setRiskStatus(null);
    setPresetsSnapshot(null);
    setPresetError(null);
    setPresetStatus(null);
    setAuditOpen(false);
    setAuditEntries([]);
    if (!unionId) return;
    let cancelled = false;
    void (async () => {
      const [loaded, loadedRisk, loadedPresets] = await Promise.all([
        fetchUnionMinCashoutSetting(unionId),
        readUnionCashoutRiskControls(unionId),
        readPromoCampaignPresets('union', unionId),
      ]);
      if (cancelled) return;
      setSetting(loaded);
      if (loaded) {
        setInputText(String(loaded.minCashout));
        onUpdated?.(loaded);
      }
      if (loadedRisk) {
        setRiskControls(loadedRisk);
        setMaxPerReqText(String(loadedRisk.maxCashoutPerRequest));
        setMaxDailyText(String(loadedRisk.maxDailyCashout));
        setAutoExpireText(String(loadedRisk.cashoutAutoExpireHours));
      }
      if (loadedPresets) {
        setPresetsSnapshot(loadedPresets);
        const current = loadedPresets.presets.freeroll;
        if (current) {
          setProfitMultText(String(current.profitMultiplier));
          setPrincipalMultText(String(current.principalMultiplier));
          setExpiryDaysText(String(current.expiryDays));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [unionId, onUpdated]);

  const handleSelectPresetKey = (nextKey: string) => {
    setSelectedPresetKey(nextKey);
    setPresetError(null);
    setPresetStatus(null);
    const p = presetsSnapshot?.presets[nextKey];
    setProfitMultText(String(p?.profitMultiplier ?? 2));
    setPrincipalMultText(String(p?.principalMultiplier ?? 4));
    setExpiryDaysText(String(p?.expiryDays ?? 30));
  };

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

  const handleSaveRiskControls = async () => {
    if (!unionId || riskBusy) return;
    const pReq = parseCashoutCapInput(maxPerReqText);
    if (!pReq.ok) {
      setRiskError(pReq.error);
      return;
    }
    const pDaily = parseCashoutCapInput(maxDailyText);
    if (!pDaily.ok) {
      setRiskError(pDaily.error);
      return;
    }
    const pTtl = parseAutoExpireHoursInput(autoExpireText);
    if (!pTtl.ok) {
      setRiskError(pTtl.error);
      return;
    }
    setRiskBusy(true);
    setRiskError(null);
    setRiskStatus(null);
    try {
      const res = await setUnionCashoutRiskControls(unionId, {
        maxPerRequest: pReq.amount,
        maxDaily: pDaily.amount,
        autoExpireHours: pTtl.hours,
      });
      if (!res.ok) {
        setRiskError(res.error);
        return;
      }
      setRiskControls(res.controls);
      setMaxPerReqText(String(res.controls.maxCashoutPerRequest));
      setMaxDailyText(String(res.controls.maxDailyCashout));
      setAutoExpireText(String(res.controls.cashoutAutoExpireHours));
      setRiskStatus('Union Risk Controls Saved.');
      masterBus.emit('UNION_UPDATED', { unionId });
      if (auditOpen) void loadAudit();
    } finally {
      setRiskBusy(false);
    }
  };

  const handleSavePreset = async () => {
    if (!unionId || presetBusy) return;
    const profit = Number(profitMultText);
    const principal = Number(principalMultText);
    const expiry = Number(expiryDaysText);
    if (!Number.isFinite(profit) || profit < 1 || profit > 6) {
      setPresetError('Profit Multiplier Must Be Between 1x And 6x.');
      return;
    }
    if (!Number.isFinite(principal) || principal < 2 || principal > 8) {
      setPresetError('Principal Multiplier Must Be Between 2x And 8x.');
      return;
    }
    if (principal < profit) {
      setPresetError('Principal Multiplier Must Be Greater Than Or Equal To Profit Multiplier.');
      return;
    }
    if (!Number.isInteger(expiry) || expiry < 7 || expiry > 90) {
      setPresetError('Expiry Window Must Be Between 7 And 90 Days.');
      return;
    }
    setPresetBusy(true);
    setPresetError(null);
    setPresetStatus(null);
    try {
      const res = await savePromoCampaignPreset(
        'union',
        unionId,
        selectedPresetKey,
        profit,
        principal,
        expiry
      );
      if (!res.ok) {
        setPresetError(res.error);
        return;
      }
      setPresetsSnapshot(res.snapshot);
      setPresetStatus(`Saved ${selectedPresetKey} Campaign Preset.`);
      if (auditOpen) void loadAudit();
    } finally {
      setPresetBusy(false);
    }
  };

  const handleExportAuditCsv = async () => {
    if (!unionId || exportBusy) return;
    setExportBusy(true);
    try {
      const payload = await readPromoAuditExport('union', unionId, 30);
      if (!payload) {
        setInputError('Audit CSV Export Is Unavailable Right Now.');
        return;
      }
      const csv = formatAuditExportCsv(payload);
      triggerCsvDownload(csv, `union-promo-audit-${unionId.slice(0, 8)}.csv`);
      setStatusMessage('Audit CSV Exported.');
    } finally {
      setExportBusy(false);
    }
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span className="admin-badge" data-testid="union-min-cashout-current">
            {setting.minCashout > 0
              ? `${formatWalletChips(setting.minCashout)} Chips (${setting.isCustom ? 'Union Standard' : 'Platform Default'})`
              : 'No Minimum (Union Standard)'}
          </span>
          <button
            type="button"
            className="admin-btn admin-btn-ghost admin-btn-sm"
            data-testid="union-export-audit-csv"
            disabled={exportBusy}
            onClick={() => void handleExportAuditCsv()}
          >
            {exportBusy ? 'Exporting...' : 'Export Audit CSV'}
          </button>
        </div>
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

      {setting.canEdit && (
        <div
          style={{
            marginTop: '14px',
            paddingTop: '12px',
            borderTop: '1px solid rgba(255,255,255,0.08)',
          }}
          data-testid="union-risk-controls-section"
        >
          <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
            Union Default Cash-Out Risk Controls & Stale Auto-Return TTL
          </div>
          <div
            style={{
              display: 'flex',
              gap: '8px',
              alignItems: 'flex-end',
              flexWrap: 'wrap',
              marginBottom: '6px',
            }}
          >
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Max Per Request (0 = Unlimited)
              <input
                className="admin-input"
                data-testid="union-max-per-request-input"
                type="text"
                inputMode="decimal"
                value={maxPerReqText}
                disabled={riskBusy}
                onChange={(e) => {
                  setMaxPerReqText(e.target.value);
                  if (riskError) setRiskError(null);
                }}
                style={{ maxWidth: '140px' }}
              />
            </label>
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Max Daily 24h (0 = Unlimited)
              <input
                className="admin-input"
                data-testid="union-max-daily-input"
                type="text"
                inputMode="decimal"
                value={maxDailyText}
                disabled={riskBusy}
                onChange={(e) => {
                  setMaxDailyText(e.target.value);
                  if (riskError) setRiskError(null);
                }}
                style={{ maxWidth: '140px' }}
              />
            </label>
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Auto-Return TTL Hours (0 = Off)
              <input
                className="admin-input"
                data-testid="union-auto-expire-hours-input"
                type="text"
                inputMode="numeric"
                value={autoExpireText}
                disabled={riskBusy}
                onChange={(e) => {
                  setAutoExpireText(e.target.value);
                  if (riskError) setRiskError(null);
                }}
                style={{ maxWidth: '120px' }}
              />
            </label>
            <button
              type="button"
              className="admin-btn admin-btn-primary admin-btn-sm"
              data-testid="union-risk-controls-save"
              disabled={riskBusy}
              onClick={() => void handleSaveRiskControls()}
            >
              {riskBusy ? 'Saving...' : 'Save Risk Controls'}
            </button>
          </div>
          {riskControls && (
            <div className="admin-text-secondary" style={{ fontSize: '11px', marginBottom: '4px' }}>
              Active Defaults: Max/Req{' '}
              {riskControls.maxCashoutPerRequest > 0
                ? formatWalletChips(riskControls.maxCashoutPerRequest)
                : 'Unlimited'}{' '}
              | Max Daily{' '}
              {riskControls.maxDailyCashout > 0
                ? formatWalletChips(riskControls.maxDailyCashout)
                : 'Unlimited'}{' '}
              | Auto-Return{' '}
              {riskControls.cashoutAutoExpireHours > 0
                ? `${riskControls.cashoutAutoExpireHours}h`
                : 'Off'}
            </div>
          )}
          {riskError && (
            <div role="alert" style={{ color: '#FA383E', fontSize: '12px' }}>
              {riskError}
            </div>
          )}
          {riskStatus && (
            <div role="status" style={{ color: '#31A24C', fontSize: '12px' }}>
              {riskStatus}
            </div>
          )}
        </div>
      )}

      {setting.canEdit && (
        <div
          style={{
            marginTop: '14px',
            paddingTop: '12px',
            borderTop: '1px solid rgba(255,255,255,0.08)',
          }}
          data-testid="union-promo-presets-section"
        >
          <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
            Per-Campaign Promo Multiplier & Expiry Presets
          </div>
          <div
            style={{
              display: 'flex',
              gap: '8px',
              alignItems: 'flex-end',
              flexWrap: 'wrap',
              marginBottom: '6px',
            }}
          >
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Campaign
              <select
                className="admin-input"
                data-testid="union-preset-key-select"
                value={selectedPresetKey}
                disabled={presetBusy}
                onChange={(e) => handleSelectPresetKey(e.target.value)}
                style={{ maxWidth: '160px' }}
              >
                {PROMO_PRESET_KEYS.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Profit Mult (1-6x)
              <input
                className="admin-input"
                data-testid="union-preset-profit-input"
                type="text"
                inputMode="decimal"
                value={profitMultText}
                disabled={presetBusy}
                onChange={(e) => setProfitMultText(e.target.value)}
                style={{ maxWidth: '90px' }}
              />
            </label>
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Principal Mult (2-8x)
              <input
                className="admin-input"
                data-testid="union-preset-principal-input"
                type="text"
                inputMode="decimal"
                value={principalMultText}
                disabled={presetBusy}
                onChange={(e) => setPrincipalMultText(e.target.value)}
                style={{ maxWidth: '100px' }}
              />
            </label>
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}
            >
              Expiry Days (7-90)
              <input
                className="admin-input"
                data-testid="union-preset-expiry-input"
                type="text"
                inputMode="numeric"
                value={expiryDaysText}
                disabled={presetBusy}
                onChange={(e) => setExpiryDaysText(e.target.value)}
                style={{ maxWidth: '90px' }}
              />
            </label>
            <button
              type="button"
              className="admin-btn admin-btn-primary admin-btn-sm"
              data-testid="union-preset-save"
              disabled={presetBusy}
              onClick={() => void handleSavePreset()}
            >
              {presetBusy ? 'Saving...' : 'Save Preset'}
            </button>
          </div>
          {presetError && (
            <div role="alert" style={{ color: '#FA383E', fontSize: '12px' }}>
              {presetError}
            </div>
          )}
          {presetStatus && (
            <div role="status" style={{ color: '#31A24C', fontSize: '12px' }}>
              {presetStatus}
            </div>
          )}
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
                      <strong>{entry.actorName}</strong> Changed{' '}
                      {formatAuditLabel(entry.settingKey)} from{' '}
                      {formatAuditValue(entry, entry.oldValue, entry.oldRaw)} to{' '}
                      {formatAuditValue(entry, entry.newValue, entry.newRaw)}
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

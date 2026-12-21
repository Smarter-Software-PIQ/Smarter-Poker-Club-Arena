/**
 * ===========================================================================
 *  CLUB SETTINGS - MINIMUM CASH OUT, COOLDOWN, RISK CAPS, PRESETS & AUDIT
 * ===========================================================================
 *
 * The Midway Union standard minimum cashout is 50 chips, inherited by every
 * club in the union. A club's owner, co-owner or admin may set a custom
 * minimum cashout, cashout cooldown hours (0..168), club overrides for max
 * cashout per request / daily cap / stale auto-return TTL, per-campaign promo
 * presets, and inspect recent audit history. The database owns authority.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useToast } from '../common/Toast';
import { formatWalletChips } from '../../utils/format';
import {
  clubMinCashoutRefusalText,
  fetchCashoutSettingsAudit,
  parseClubCooldownInput,
  parseClubMinCashoutInput,
  parseClubMinCashoutSetting,
  saveClubCashoutCooldown,
  type CashoutSettingsAuditEntry,
  type ClubMinCashoutSetting,
} from '../../lib/clubMinCashout';
import {
  parseAutoExpireHoursInput,
  parseCashoutCapInput,
  readClubEffectiveCashoutCaps,
  setClubCashoutRiskControls,
  type ClubEffectiveCashoutCaps,
} from '../../services/CashoutSettingsService';
import {
  PROMO_PRESET_KEYS,
  readPromoCampaignPresets,
  savePromoCampaignPreset,
  type PromoCampaignPresetsSnapshot,
} from '../../services/PromoOperatorAnalyticsService';

function formatAuditChangeLabel(key: CashoutSettingsAuditEntry['settingKey']): string {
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

function formatAuditChangeValue(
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
  if (entry.settingKey === 'cashout_cooldown_hours') {
    if (val === null || val === 0) return 'No Cooldown (0h)';
    return `${val}h`;
  }
  if (entry.settingKey === 'cashout_auto_expire_hours') {
    if (val === null || val === 0) return 'Disabled (0h)';
    return `${val}h`;
  }
  if (entry.settingKey === 'max_cashout_per_request' || entry.settingKey === 'max_daily_cashout') {
    if (val === null || val === 0) return 'Unlimited (0)';
    return `${formatWalletChips(val)} Chips`;
  }
  if (val === null) return 'Standard';
  if (val === 0) return 'No Minimum (0)';
  return `${formatWalletChips(val)} Chips`;
}

export default function ClubMinCashoutPanel({ clubId }: { clubId: string | null }) {
  const toast = useToast();
  const [setting, setSetting] = useState<ClubMinCashoutSetting | null>(null);
  const [inputText, setInputText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [cooldownText, setCooldownText] = useState('0');
  const [cooldownError, setCooldownError] = useState<string | null>(null);
  const [cooldownBusy, setCooldownBusy] = useState(false);

  // Phase 2 Track B: Club Cash-Out Risk Controls Overrides
  const [caps, setCaps] = useState<ClubEffectiveCashoutCaps | null>(null);
  const [maxPerReqText, setMaxPerReqText] = useState('');
  const [maxDailyText, setMaxDailyText] = useState('');
  const [autoExpireText, setAutoExpireText] = useState('');
  const [capsBusy, setCapsBusy] = useState(false);
  const [capsError, setCapsError] = useState<string | null>(null);

  // Phase 2 Track B: Club Per-Campaign Promo Presets
  const [presetsSnapshot, setPresetsSnapshot] = useState<PromoCampaignPresetsSnapshot | null>(null);
  const [selectedPresetKey, setSelectedPresetKey] = useState<string>('freeroll');
  const [profitMultText, setProfitMultText] = useState('2');
  const [principalMultText, setPrincipalMultText] = useState('4');
  const [expiryDaysText, setExpiryDaysText] = useState('30');
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntries, setAuditEntries] = useState<CashoutSettingsAuditEntry[]>([]);

  useEffect(() => {
    setSetting(null);
    setInputText('');
    setInputError(null);
    setCooldownText('0');
    setCooldownError(null);
    setCaps(null);
    setMaxPerReqText('');
    setMaxDailyText('');
    setAutoExpireText('');
    setCapsError(null);
    setPresetsSnapshot(null);
    setPresetError(null);
    setAuditOpen(false);
    setAuditEntries([]);
    if (!clubId) return;
    let cancelled = false;
    void (async () => {
      try {
        const [{ data, error }, loadedCaps, loadedPresets] = await Promise.all([
          supabase.rpc('fn_club_min_cashout_setting', { p_club_id: clubId }),
          readClubEffectiveCashoutCaps(clubId),
          readPromoCampaignPresets('club', clubId),
        ]);
        if (cancelled) return;
        const parsed = error ? null : parseClubMinCashoutSetting(data);
        setSetting(parsed);
        if (parsed) {
          setInputText(String(parsed.minCashout));
          setCooldownText(String(parsed.cashoutCooldownHours ?? 0));
        }
        if (loadedCaps) {
          setCaps(loadedCaps);
          setMaxPerReqText(
            loadedCaps.clubMaxCashoutPerRequest !== null
              ? String(loadedCaps.clubMaxCashoutPerRequest)
              : String(loadedCaps.maxCashoutPerRequest)
          );
          setMaxDailyText(
            loadedCaps.clubMaxDailyCashout !== null
              ? String(loadedCaps.clubMaxDailyCashout)
              : String(loadedCaps.maxDailyCashout)
          );
          setAutoExpireText(
            loadedCaps.clubCashoutAutoExpireHours !== null
              ? String(loadedCaps.clubCashoutAutoExpireHours)
              : String(loadedCaps.cashoutAutoExpireHours)
          );
        }
        if (loadedPresets) {
          setPresetsSnapshot(loadedPresets);
          const p = loadedPresets.presets.freeroll;
          if (p) {
            setProfitMultText(String(p.profitMultiplier));
            setPrincipalMultText(String(p.principalMultiplier));
            setExpiryDaysText(String(p.expiryDays));
          }
        }
      } catch {
        if (!cancelled) setSetting(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clubId]);

  const handleSelectPresetKey = (nextKey: string) => {
    setSelectedPresetKey(nextKey);
    setPresetError(null);
    const p = presetsSnapshot?.presets[nextKey];
    setProfitMultText(String(p?.profitMultiplier ?? 2));
    setPrincipalMultText(String(p?.principalMultiplier ?? 4));
    setExpiryDaysText(String(p?.expiryDays ?? 30));
  };

  const loadAudit = useCallback(async () => {
    if (!clubId) return;
    setAuditLoading(true);
    try {
      const rows = await fetchCashoutSettingsAudit('club', clubId, 15);
      setAuditEntries(rows);
    } finally {
      setAuditLoading(false);
    }
  }, [clubId]);

  const toggleAudit = () => {
    const next = !auditOpen;
    setAuditOpen(next);
    if (next) void loadAudit();
  };

  const applySetting = useCallback(
    async (nextAmount: number | null) => {
      if (!clubId || !setting || busy) return;
      setBusy(true);
      setInputError(null);
      try {
        const { data, error } = await supabase.rpc('fn_set_club_min_cashout', {
          p_club_id: clubId,
          p_min_cashout: nextAmount,
        });
        const res = (data ?? {}) as Record<string, unknown>;
        if (error || res.ok !== true) {
          const message = clubMinCashoutRefusalText(error ? '' : String(res.reason ?? ''));
          setInputError(message);
          toast.error(message);
          return;
        }
        const parsed = parseClubMinCashoutSetting({
          ...res,
          can_edit: setting.canEdit,
          cashout_cooldown_hours: res.cashout_cooldown_hours ?? setting.cashoutCooldownHours,
        });
        if (parsed) {
          setSetting(parsed);
          setInputText(String(parsed.minCashout));
        }
        masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId });
        if (nextAmount === null) {
          const standard = parsed?.defaultMinCashout ?? setting.defaultMinCashout;
          toast.success(
            `Minimum Cash Out Reset To Standard (${formatWalletChips(standard)} Chips)`
          );
        } else if (nextAmount === 0) {
          toast.success('Minimum Cash Out Removed For This Club');
        } else {
          toast.success(`Minimum Cash Out Set To ${formatWalletChips(nextAmount)} Chips`);
        }
        if (auditOpen) {
          void loadAudit();
        }
      } catch {
        const message = clubMinCashoutRefusalText('');
        setInputError(message);
        toast.error(message);
      } finally {
        setBusy(false);
      }
    },
    [clubId, setting, busy, toast, auditOpen, loadAudit]
  );

  const applyCooldown = useCallback(
    async (nextHours: number | null) => {
      if (!clubId || !setting || cooldownBusy) return;
      setCooldownBusy(true);
      setCooldownError(null);
      try {
        const res = await saveClubCashoutCooldown(clubId, nextHours);
        if (!res.ok) {
          setCooldownError(res.error);
          toast.error(res.error);
          return;
        }
        setSetting({ ...res.setting, canEdit: setting.canEdit });
        const hours = res.setting.cashoutCooldownHours ?? 0;
        setCooldownText(String(hours));
        masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId });
        if (hours === 0) {
          toast.success('Cash Out Cooldown Disabled For This Club');
        } else {
          toast.success(`Cash Out Cooldown Set To ${hours} ${hours === 1 ? 'Hour' : 'Hours'}`);
        }
        if (auditOpen) {
          void loadAudit();
        }
      } finally {
        setCooldownBusy(false);
      }
    },
    [clubId, setting, cooldownBusy, toast, auditOpen, loadAudit]
  );

  const handleSave = () => {
    const parsed = parseClubMinCashoutInput(inputText);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    void applySetting(parsed.amount);
  };

  const handleSaveCooldown = () => {
    const parsed = parseClubCooldownInput(cooldownText);
    if (!parsed.ok) {
      setCooldownError(parsed.error);
      return;
    }
    void applyCooldown(parsed.hours);
  };

  const applyRiskControls = async (resetToStandard = false) => {
    if (!clubId || capsBusy) return;
    let payload: {
      maxPerRequest: number | null;
      maxDaily: number | null;
      autoExpireHours: number | null;
    };
    if (resetToStandard) {
      payload = { maxPerRequest: null, maxDaily: null, autoExpireHours: null };
    } else {
      const pReq = parseCashoutCapInput(maxPerReqText);
      if (!pReq.ok) {
        setCapsError(pReq.error);
        return;
      }
      const pDaily = parseCashoutCapInput(maxDailyText);
      if (!pDaily.ok) {
        setCapsError(pDaily.error);
        return;
      }
      const pTtl = parseAutoExpireHoursInput(autoExpireText);
      if (!pTtl.ok) {
        setCapsError(pTtl.error);
        return;
      }
      payload = {
        maxPerRequest: pReq.amount,
        maxDaily: pDaily.amount,
        autoExpireHours: pTtl.hours,
      };
    }
    setCapsBusy(true);
    setCapsError(null);
    try {
      const res = await setClubCashoutRiskControls(clubId, payload);
      if (!res.ok) {
        setCapsError(res.error);
        toast.error(res.error);
        return;
      }
      setCaps(res.caps);
      setMaxPerReqText(String(res.caps.maxCashoutPerRequest));
      setMaxDailyText(String(res.caps.maxDailyCashout));
      setAutoExpireText(String(res.caps.cashoutAutoExpireHours));
      masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId });
      toast.success(
        resetToStandard
          ? 'Club Risk Controls Reset To Union Standard'
          : 'Club Cash-Out Risk Controls Saved'
      );
      if (auditOpen) void loadAudit();
    } finally {
      setCapsBusy(false);
    }
  };

  const handleSavePreset = async () => {
    if (!clubId || presetBusy) return;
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
    try {
      const res = await savePromoCampaignPreset(
        'club',
        clubId,
        selectedPresetKey,
        profit,
        principal,
        expiry
      );
      if (!res.ok) {
        setPresetError(res.error);
        toast.error(res.error);
        return;
      }
      setPresetsSnapshot(res.snapshot);
      toast.success(`Saved Club ${selectedPresetKey} Promo Preset`);
      if (auditOpen) void loadAudit();
    } finally {
      setPresetBusy(false);
    }
  };

  if (!clubId || !setting) return null;
  const canEdit = setting.canEdit && !busy;
  const canEditCooldown = setting.canEdit && !cooldownBusy;
  const currentCooldown = setting.cashoutCooldownHours ?? 0;
  const sourceLabel =
    setting.source === 'club'
      ? 'Club Setting'
      : setting.source === 'union_default'
        ? 'Union Standard'
        : 'Platform Standard';

  return (
    <section
      className="settings-section arena-case arena-ops-case"
      data-testid="club-min-cashout-panel"
    >
      <h3 id="settings-min-cashout" className="arena-section-title">
        Minimum Cash Out
      </h3>
      <small className="form-hint" style={{ display: 'block', marginBottom: 10 }}>
        {setting.inUnion
          ? `Standard Minimum Cash Out For This Union Is ${formatWalletChips(setting.defaultMinCashout)} Chips. You Can Set A Custom Amount For This Club Or Enter 0 For No Minimum.`
          : `Default Minimum Cash Out Is ${formatWalletChips(setting.defaultMinCashout)} Chips. You Can Set A Custom Amount For This Club Or Enter 0 For No Minimum.`}
      </small>
      <div className="toggle-row">
        <div className="toggle-info">
          <span className="toggle-label">Current Minimum</span>
          <span className="toggle-desc" data-testid="club-min-cashout-current">
            {setting.minCashout > 0
              ? `${formatWalletChips(setting.minCashout)} Chips (${sourceLabel})`
              : `No Minimum (${sourceLabel})`}
          </span>
        </div>
      </div>
      {setting.canEdit ? (
        <div className="form-group" style={{ marginTop: 10 }}>
          <label htmlFor="club-min-cashout-input">Minimum Cash Out Amount (Chips)</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              id="club-min-cashout-input"
              data-testid="club-min-cashout-input"
              type="text"
              inputMode="decimal"
              value={inputText}
              disabled={!canEdit}
              onChange={(e) => {
                setInputText(e.target.value);
                if (inputError) setInputError(null);
              }}
              placeholder={String(setting.defaultMinCashout)}
              style={{ maxWidth: 160 }}
            />
            <button
              type="button"
              className="btn-save-settings"
              data-testid="club-min-cashout-save"
              disabled={!canEdit}
              onClick={handleSave}
            >
              {busy ? 'Saving...' : 'Save Minimum'}
            </button>
            {setting.source === 'club' && (
              <button
                type="button"
                className="btn-discard-settings"
                data-testid="club-min-cashout-reset"
                disabled={!canEdit}
                onClick={() => void applySetting(null)}
              >
                Use Standard ({formatWalletChips(setting.defaultMinCashout)} Chips)
              </button>
            )}
          </div>
          {inputError && (
            <small className="form-hint form-hint--error" role="alert">
              {inputError}
            </small>
          )}
        </div>
      ) : (
        <small className="form-hint">{clubMinCashoutRefusalText('not_a_club_admin')}</small>
      )}

      <div
        className="toggle-row"
        style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}
      >
        <div className="toggle-info">
          <span className="toggle-label">Cash-Out Cooldown (Hours)</span>
          <span className="toggle-desc" data-testid="club-cashout-cooldown-current">
            {currentCooldown > 0
              ? `${currentCooldown} ${currentCooldown === 1 ? 'Hour' : 'Hours'} Between Approved Cash Outs`
              : 'No Cooldown'}
          </span>
        </div>
      </div>

      {setting.canEdit && (
        <div className="form-group" style={{ marginTop: 8 }}>
          <label htmlFor="club-cashout-cooldown-input">
            Cooldown Window (0 For No Cooldown, Max 168 Hours)
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              id="club-cashout-cooldown-input"
              data-testid="club-cashout-cooldown-input"
              type="text"
              inputMode="numeric"
              value={cooldownText}
              disabled={!canEditCooldown}
              onChange={(e) => {
                setCooldownText(e.target.value);
                if (cooldownError) setCooldownError(null);
              }}
              placeholder="0"
              style={{ maxWidth: 120 }}
            />
            <button
              type="button"
              className="btn-save-settings"
              data-testid="club-cashout-cooldown-save"
              disabled={!canEditCooldown}
              onClick={handleSaveCooldown}
            >
              {cooldownBusy ? 'Saving...' : 'Save Cooldown'}
            </button>
            {currentCooldown > 0 && (
              <button
                type="button"
                className="btn-discard-settings"
                data-testid="club-cashout-cooldown-clear"
                disabled={!canEditCooldown}
                onClick={() => void applyCooldown(null)}
              >
                Disable Cooldown
              </button>
            )}
          </div>
          {cooldownError && (
            <small className="form-hint form-hint--error" role="alert">
              {cooldownError}
            </small>
          )}
        </div>
      )}

      {setting.canEdit && (
        <div
          style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="club-risk-controls-section"
        >
          <div className="toggle-row">
            <div className="toggle-info">
              <span className="toggle-label">Max Cash-Out Caps & Stale Auto-Return TTL</span>
              <span className="toggle-desc" data-testid="club-risk-controls-current">
                {caps
                  ? `Max/Req ${caps.maxCashoutPerRequest > 0 ? formatWalletChips(caps.maxCashoutPerRequest) : 'Unlimited'} | Daily ${caps.maxDailyCashout > 0 ? formatWalletChips(caps.maxDailyCashout) : 'Unlimited'} | Auto-Return ${caps.cashoutAutoExpireHours > 0 ? `${caps.cashoutAutoExpireHours}h` : 'Off'} (${caps.source === 'club' ? 'Club Override' : caps.source === 'union_default' ? 'Union Standard' : 'Default'})`
                  : 'Unlimited Caps | Auto-Return Off'}
              </span>
            </div>
          </div>
          <div className="form-group" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Max Per Request
                <input
                  data-testid="club-max-per-request-input"
                  type="text"
                  inputMode="decimal"
                  value={maxPerReqText}
                  disabled={capsBusy}
                  onChange={(e) => {
                    setMaxPerReqText(e.target.value);
                    if (capsError) setCapsError(null);
                  }}
                  placeholder="0"
                  style={{ maxWidth: 120 }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Max Daily (24h)
                <input
                  data-testid="club-max-daily-input"
                  type="text"
                  inputMode="decimal"
                  value={maxDailyText}
                  disabled={capsBusy}
                  onChange={(e) => {
                    setMaxDailyText(e.target.value);
                    if (capsError) setCapsError(null);
                  }}
                  placeholder="0"
                  style={{ maxWidth: 120 }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Auto-Return TTL (Hours)
                <input
                  data-testid="club-auto-expire-hours-input"
                  type="text"
                  inputMode="numeric"
                  value={autoExpireText}
                  disabled={capsBusy}
                  onChange={(e) => {
                    setAutoExpireText(e.target.value);
                    if (capsError) setCapsError(null);
                  }}
                  placeholder="0"
                  style={{ maxWidth: 100 }}
                />
              </label>
              <button
                type="button"
                className="btn-save-settings"
                data-testid="club-risk-controls-save"
                disabled={capsBusy}
                onClick={() => void applyRiskControls(false)}
              >
                {capsBusy ? 'Saving...' : 'Save Caps & TTL'}
              </button>
              {caps?.source === 'club' && (
                <button
                  type="button"
                  className="btn-discard-settings"
                  data-testid="club-risk-controls-reset"
                  disabled={capsBusy}
                  onClick={() => void applyRiskControls(true)}
                >
                  Use Union Standard
                </button>
              )}
            </div>
            {capsError && (
              <small className="form-hint form-hint--error" role="alert">
                {capsError}
              </small>
            )}
          </div>
        </div>
      )}

      {setting.canEdit && (
        <div
          style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="club-promo-presets-section"
        >
          <div className="toggle-row">
            <div className="toggle-info">
              <span className="toggle-label">Per-Campaign Promo Multiplier & Expiry Presets</span>
              <span className="toggle-desc">
                Override Play-Through Multipliers (1-6x Profit, 2-8x Principal) And Expiry Days
                (7-90d).
              </span>
            </div>
          </div>
          <div className="form-group" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Campaign
                <select
                  data-testid="club-preset-key-select"
                  value={selectedPresetKey}
                  disabled={presetBusy}
                  onChange={(e) => handleSelectPresetKey(e.target.value)}
                  style={{ maxWidth: 150 }}
                >
                  {PROMO_PRESET_KEYS.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Profit (1-6x)
                <input
                  data-testid="club-preset-profit-input"
                  type="text"
                  inputMode="decimal"
                  value={profitMultText}
                  disabled={presetBusy}
                  onChange={(e) => setProfitMultText(e.target.value)}
                  style={{ maxWidth: 80 }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Principal (2-8x)
                <input
                  data-testid="club-preset-principal-input"
                  type="text"
                  inputMode="decimal"
                  value={principalMultText}
                  disabled={presetBusy}
                  onChange={(e) => setPrincipalMultText(e.target.value)}
                  style={{ maxWidth: 90 }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                Expiry (7-90d)
                <input
                  data-testid="club-preset-expiry-input"
                  type="text"
                  inputMode="numeric"
                  value={expiryDaysText}
                  disabled={presetBusy}
                  onChange={(e) => setExpiryDaysText(e.target.value)}
                  style={{ maxWidth: 80 }}
                />
              </label>
              <button
                type="button"
                className="btn-save-settings"
                data-testid="club-preset-save"
                disabled={presetBusy}
                onClick={() => void handleSavePreset()}
              >
                {presetBusy ? 'Saving...' : 'Save Preset'}
              </button>
            </div>
            {presetError && (
              <small className="form-hint form-hint--error" role="alert">
                {presetError}
              </small>
            )}
          </div>
        </div>
      )}

      {setting.canEdit && (
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn-discard-settings"
            data-testid="club-cashout-audit-toggle"
            onClick={toggleAudit}
          >
            {auditOpen ? 'Hide Recent Changes' : 'Recent Changes'}
          </button>
          {auditOpen && (
            <div style={{ marginTop: 8, fontSize: 12 }} data-testid="club-cashout-audit-list">
              {auditLoading ? (
                <small className="form-hint">Loading Audit History...</small>
              ) : auditEntries.length === 0 ? (
                <small className="form-hint">No Cashout Setting Changes Recorded Yet.</small>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {auditEntries.map((entry) => (
                    <div
                      key={entry.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                        padding: '6px 8px',
                        border: '1px solid rgba(255,255,255,0.08)',
                      }}
                    >
                      <span>
                        <strong>{entry.actorName}</strong> changed{' '}
                        {formatAuditChangeLabel(entry.settingKey)} From{' '}
                        {formatAuditChangeValue(entry, entry.oldValue, entry.oldRaw)} to{' '}
                        {formatAuditChangeValue(entry, entry.newValue, entry.newRaw)}
                      </span>
                      <span style={{ opacity: 0.7 }}>
                        {new Date(entry.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

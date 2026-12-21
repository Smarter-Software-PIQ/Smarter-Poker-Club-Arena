/**
 * ===========================================================================
 *  CLUB SETTINGS - MINIMUM CASH OUT, COOLDOWN & AUDIT TRAIL
 * ===========================================================================
 *
 * The Midway Union standard minimum cashout is 50 chips, inherited by every
 * club in the union. A club's owner, co-owner or admin may set a custom
 * minimum cashout for their club (or 0 for no minimum), reset back to the
 * union/platform standard, configure a cashout cooldown in hours (0..168),
 * and inspect recent audit history. The database owns authority and enforcement.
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

function formatAuditChangeValue(entry: CashoutSettingsAuditEntry, val: number | null): string {
  if (entry.settingKey === 'cashout_cooldown_hours') {
    if (val === null || val === 0) return 'No Cooldown (0h)';
    return `${val}h`;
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

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntries, setAuditEntries] = useState<CashoutSettingsAuditEntry[]>([]);

  useEffect(() => {
    setSetting(null);
    setInputText('');
    setInputError(null);
    setCooldownText('0');
    setCooldownError(null);
    setAuditOpen(false);
    setAuditEntries([]);
    if (!clubId) return;
    let cancelled = false;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_club_min_cashout_setting', {
          p_club_id: clubId,
        });
        if (cancelled) return;
        const parsed = error ? null : parseClubMinCashoutSetting(data);
        setSetting(parsed);
        if (parsed) {
          setInputText(String(parsed.minCashout));
          setCooldownText(String(parsed.cashoutCooldownHours ?? 0));
        }
      } catch {
        if (!cancelled) setSetting(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clubId]);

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
                        {entry.settingKey === 'cashout_cooldown_hours'
                          ? 'Cash-Out Cooldown'
                          : 'Minimum Cash Out'}{' '}
                        from {formatAuditChangeValue(entry, entry.oldValue)} to{' '}
                        {formatAuditChangeValue(entry, entry.newValue)}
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

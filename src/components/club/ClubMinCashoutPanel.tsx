/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CLUB SETTINGS - MINIMUM CASH OUT (owner 2026-12-19)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The Midway Union standard minimum cashout is 50 chips, inherited by every
 * club in the union. A club's owner, co-owner or admin may set a custom
 * minimum cashout for their club (or 0 for no minimum), or reset back to the
 * union/platform standard. The database owns both authority and enforcement.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useToast } from '../common/Toast';
import { formatWalletChips } from '../../utils/format';
import {
  clubMinCashoutRefusalText,
  parseClubMinCashoutInput,
  parseClubMinCashoutSetting,
  type ClubMinCashoutSetting,
} from '../../lib/clubMinCashout';

export default function ClubMinCashoutPanel({ clubId }: { clubId: string | null }) {
  const toast = useToast();
  const [setting, setSetting] = useState<ClubMinCashoutSetting | null>(null);
  const [inputText, setInputText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSetting(null);
    setInputText('');
    setInputError(null);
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
        if (parsed) setInputText(String(parsed.minCashout));
      } catch {
        if (!cancelled) setSetting(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clubId]);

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
        const parsed = parseClubMinCashoutSetting({ ...res, can_edit: setting.canEdit });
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
      } catch {
        const message = clubMinCashoutRefusalText('');
        setInputError(message);
        toast.error(message);
      } finally {
        setBusy(false);
      }
    },
    [clubId, setting, busy, toast]
  );

  const handleSave = () => {
    const parsed = parseClubMinCashoutInput(inputText);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    void applySetting(parsed.amount);
  };

  if (!clubId || !setting) return null;
  const canEdit = setting.canEdit && !busy;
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
    </section>
  );
}

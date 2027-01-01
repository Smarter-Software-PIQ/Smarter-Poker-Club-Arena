import { useEffect, useRef, useState } from 'react';
import { useToast } from '../common/Toast';
import {
  ATTENTION_ALERTS_LABEL,
  STUCK_THRESHOLD_CHOICES,
  STUCK_THRESHOLD_LABEL,
  readClubAttentionAlerts,
  saveClubAttentionAlerts,
  type AttentionAlertSetting,
} from '../../lib/clubAttentionAlerts';

/**
 * Club Settings, owner only: whether the owner is told, away from Player
 * Management, that a member is stuck or at the cashier with an empty wallet,
 * and how far down "stuck" is. Off until the owner turns it on. Each tap saves
 * through its own door, like the Member Locations switch beside it, and a save
 * the database refuses puts the control back and says so.
 */
export default function ClubAttentionAlertsSwitch({ clubId }: { clubId: string }) {
  const toast = useToast();
  const [setting, setSetting] = useState<AttentionAlertSetting | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let live = true;
    setSetting(null);
    setUnreadable(false);
    void readClubAttentionAlerts(clubId).then((answer) => {
      if (!live) return;
      setSetting(answer);
      setUnreadable(answer === null);
    });
    return () => {
      live = false;
    };
  }, [clubId]);

  const save = async (next: AttentionAlertSetting, said: string) => {
    if (savingRef.current || setting === null) return;
    const previous = setting;
    savingRef.current = true;
    setSaving(true);
    setSetting(next);
    const answer = await saveClubAttentionAlerts(clubId, next.enabled, next.stuckThreshold);
    savingRef.current = false;
    setSaving(false);
    if (answer.ok) {
      setSetting(answer.setting);
      toast.success(said);
    } else {
      setSetting(previous);
      toast.error(answer.message);
    }
  };

  const on = setting?.enabled === true;

  return (
    <section className="settings-section arena-case arena-ops-case">
      <h3 id="settings-attention-alerts" className="arena-section-title">
        Member Alerts
      </h3>
      <div className="toggle-row">
        <div className="toggle-info">
          <span className="toggle-label">{ATTENTION_ALERTS_LABEL}</span>
          <span className="toggle-desc">
            {unreadable
              ? 'The Current Setting Could Not Be Read. Reload To Try Again.'
              : setting === null
                ? 'Checking Current Setting'
                : on
                  ? 'You Are Told When A Member Is Stuck Or At The Cashier With An Empty Wallet'
                  : 'No Alert Is Sent About Any Member Of This Club'}
          </span>
        </div>
        <div className="arena-switch settings-toggle">
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={ATTENTION_ALERTS_LABEL}
            className={on ? 'toggle-btn active' : 'toggle-btn'}
            onClick={() =>
              setting &&
              void save(
                { ...setting, enabled: !setting.enabled },
                setting.enabled
                  ? 'Member Attention Alerts Are Now Off'
                  : 'Member Attention Alerts Are Now On'
              )
            }
            disabled={setting === null || saving}
          >
            {setting === null ? '...' : on ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
      {setting !== null && (
        <div className="form-group">
          <label id="settings-stuck-threshold">{STUCK_THRESHOLD_LABEL}</label>
          <div
            className="arena-switch settings-inline-keys"
            role="group"
            aria-labelledby="settings-stuck-threshold"
          >
            {STUCK_THRESHOLD_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={setting.stuckThreshold === choice}
                aria-label={`${choice} Big Blinds`}
                onClick={() =>
                  setting.stuckThreshold !== choice &&
                  void save(
                    { ...setting, stuckThreshold: choice },
                    `Stuck Alert Threshold Is Now ${choice} Big Blinds`
                  )
                }
                disabled={saving}
              >
                {choice} BB
              </button>
            ))}
          </div>
          <small className="form-hint">
            Big Blinds A Member Must Be Down In One Cash Session Before You Are Told
          </small>
        </div>
      )}
    </section>
  );
}

/**
 * THE CLUB'S "MEMBER ATTENTION ALERTS" SWITCH (2027-01-01)
 *
 * Off for every club until its owner turns it on. Read with
 * `fn_ca_club_attention_alerts(p_club_id)` and saved with
 * `fn_ca_set_club_attention_alerts(p_club_id, p_enabled, p_threshold)`, which
 * only the club's owner of record may call. Both answer
 * `{ok, enabled, stuck_threshold}` or `{ok: false, reason}`. Three outcomes on
 * a read, never two: the setting, or could not tell (null). A refused or
 * failed save is never reported as saved.
 *
 * The threshold is how far down a member must be in one cash session, in big
 * blinds, before the owner is told. Player Management's own Stuck tag is 100.
 */
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';

export const ATTENTION_ALERTS_LABEL = 'Member Attention Alerts';
export const STUCK_THRESHOLD_LABEL = 'Stuck Alert Threshold';
/** The choices the control offers, in big blinds. The database accepts 20 to 2000. */
export const STUCK_THRESHOLD_CHOICES: readonly number[] = [50, 100, 200, 300];
export const DEFAULT_STUCK_THRESHOLD = 100;

export const ATTENTION_ALERTS_REFUSAL: Record<string, string> = {
  not_owner: 'Only The Club Owner Can Change This Setting',
  not_signed_in: 'Sign In Again To Change This Setting',
  bad_threshold: 'Choose A Threshold Between 20 And 2000 Big Blinds',
};
export const ATTENTION_ALERTS_SAVE_FAILED = 'Could Not Save The Member Attention Alert Setting';

export interface AttentionAlertSetting {
  enabled: boolean;
  stuckThreshold: number;
}

function settingFrom(data: unknown): AttentionAlertSetting | null {
  const answer = (data ?? {}) as { ok?: unknown; enabled?: unknown; stuck_threshold?: unknown };
  const threshold = Number(answer.stuck_threshold);
  if (answer.ok !== true || typeof answer.enabled !== 'boolean') return null;
  if (!Number.isFinite(threshold) || threshold <= 0) return null;
  return { enabled: answer.enabled, stuckThreshold: threshold };
}

/** The setting as the database holds it; null when it could not be read. */
export async function readClubAttentionAlerts(
  clubId: string
): Promise<AttentionAlertSetting | null> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_club_attention_alerts', {
      p_club_id: clubId,
    });
    if (error) throw error;
    return settingFrom(data);
  } catch (error) {
    reportError(error, 'clubAttentionAlerts.read');
    return null;
  }
}

export type AttentionAlertSave =
  | { ok: true; setting: AttentionAlertSetting }
  | { ok: false; message: string };

export async function saveClubAttentionAlerts(
  clubId: string,
  enabled: boolean,
  stuckThreshold: number
): Promise<AttentionAlertSave> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_set_club_attention_alerts', {
      p_club_id: clubId,
      p_enabled: enabled,
      p_threshold: stuckThreshold,
    });
    if (error) throw error;
    const setting = settingFrom(data);
    if (setting) return { ok: true, setting };
    const reason = (data as { reason?: unknown } | null)?.reason;
    return {
      ok: false,
      message:
        (typeof reason === 'string' && ATTENTION_ALERTS_REFUSAL[reason]) ||
        ATTENTION_ALERTS_SAVE_FAILED,
    };
  } catch (error) {
    reportError(error, 'clubAttentionAlerts.save');
    return { ok: false, message: ATTENTION_ALERTS_SAVE_FAILED };
  }
}

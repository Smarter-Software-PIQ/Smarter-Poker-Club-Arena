/**
 * STAFF TWO-FACTOR READINESS AND THE CLUB RULE, IN CLUB SETTINGS (OWNER ONLY)
 * (2026-12-11, security wave 2).
 *
 * "Staff With Two-Factor: N Of M" for this club, from
 * fn_ca_club_staff_second_factor_readiness (migration 20261211234043), which
 * answers the club owner only and returns counts, never names. Beside it the
 * owner's switch, "Require Two-Factor For Staff": the database refuses to turn
 * it on until every owner, co-owner and admin of the club is enrolled (the
 * refusal carries the count), and changing it needs this sign-in confirmed
 * with the authenticator, which the shared step-up dialog asks for on its own
 * (src/lib/secondFactor/stepUpFetch.ts answers the P0428 refusal). Once on,
 * the staff doors guarded by fn_ca_require_second_factor() ask this club's
 * staff for their code, in addition to the global policy rows.
 *
 * #SmarterDesign section: an arena-case with an arena-section-title, chrome
 * readouts and one lit key. Renders nothing for anyone but the owner.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ArenaReadings, ArenaState } from '../ops/ArenaOps';

export interface StaffTwoFactorReadiness {
  staff_total: number;
  staff_enrolled: number;
  ready: boolean;
  enforce: boolean;
}

export interface RuleApi {
  read(clubId: string): Promise<StaffTwoFactorReadiness>;
  set(clubId: string, enforce: boolean): Promise<StaffTwoFactorReadiness>;
}

type RpcError = { message?: string; code?: string } | null;

function failure(error: RpcError): Error & { code?: string } {
  const e = new Error(error?.message || 'Request Failed') as Error & { code?: string };
  e.code = error?.code;
  return e;
}

export const supabaseRuleApi: RuleApi = {
  async read(clubId) {
    const { data, error } = await supabase.rpc('fn_ca_club_staff_second_factor_readiness', {
      p_club_id: clubId,
    });
    if (error) throw failure(error);
    return data as StaffTwoFactorReadiness;
  },
  async set(clubId, enforce) {
    const { data, error } = await supabase.rpc('fn_ca_set_club_staff_second_factor_rule', {
      p_club_id: clubId,
      p_enforce: enforce,
    });
    if (error) throw failure(error);
    return data as StaffTwoFactorReadiness;
  },
};

/** What the owner is told when the switch is refused. Never a raw SQL message. */
export function refusalText(err: { message?: string; code?: string } | null | undefined): string {
  const msg = String(err?.message || '');
  const counted = msg.match(/STAFF_NOT_ALL_ENROLLED:\s*(\d+) Of (\d+)/);
  if (counted) {
    return `Only ${counted[1]} Of ${counted[2]} Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First.`;
  }
  if (err?.code === 'P0428' || msg.startsWith('SECOND_FACTOR_REQUIRED')) {
    return 'Confirm Your Authenticator Code To Change This Rule.';
  }
  if (err?.code === '42501' || msg.startsWith('NOT_CLUB_OWNER')) {
    return 'Only The Club Owner Can Change This Rule.';
  }
  return 'The Staff Two-Factor Rule Could Not Be Changed. Try Again.';
}

export interface ClubStaffTwoFactorRuleProps {
  clubId: string | null | undefined;
  isOwner: boolean;
  api?: RuleApi;
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; value: StaffTwoFactorReadiness }
  | { kind: 'failed' };

export function ClubStaffTwoFactorRule({
  clubId,
  isOwner,
  api = supabaseRuleApi,
}: ClubStaffTwoFactorRuleProps) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'live' | 'error'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!clubId || !isOwner) return;
    try {
      setLoad({ kind: 'ready', value: await api.read(clubId) });
    } catch {
      setLoad({ kind: 'failed' });
    }
  }, [api, clubId, isOwner]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!isOwner || !clubId) return null;

  const value = load.kind === 'ready' ? load.value : null;

  const change = async (enforce: boolean) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const next = await api.set(clubId, enforce);
      setLoad({ kind: 'ready', value: next });
      setNote({
        tone: 'live',
        text: enforce
          ? 'Two-Factor Is Now Required For This Club’s Staff'
          : 'Two-Factor Is No Longer Required For This Club’s Staff',
      });
    } catch (err) {
      setNote({ tone: 'error', text: refusalText(err as { message?: string; code?: string }) });
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="settings-section arena-case arena-ops-case"
      data-testid="club-staff-two-factor-rule"
    >
      <h3 id="settings-staff-two-factor" className="arena-section-title">
        Staff Two-Factor
        <small>Owner Only</small>
      </h3>
      <p className="setting-description">
        When Every Owner, CO-Owner And Admin Has Two-Factor On, You Can Require It: Chip Removals,
        Bank Sends, Claim Backs, Role Changes And Agent Terms Then Ask Them For Their Code.
      </p>
      {load.kind === 'loading' && <ArenaState tone="loading" title="Checking Staff Two-Factor" />}
      {load.kind === 'failed' && (
        <ArenaState
          tone="error"
          title="Staff Two-Factor Could Not Load"
          actions={
            <button type="button" onClick={() => void refresh()}>
              Try Again
            </button>
          }
        />
      )}
      {value && (
        <>
          <ArenaReadings
            label="Staff Two-Factor Readiness"
            readings={[
              {
                id: 'staff-enrolled',
                label: 'Staff With Two-Factor',
                value: `${value.staff_enrolled} Of ${value.staff_total}`,
                ...(value.ready ? { tone: 'live' as const } : {}),
              },
              {
                id: 'club-staff-rule',
                label: 'Require Two-Factor For Staff',
                value: value.enforce ? 'On' : 'Off',
                ...(value.enforce ? { tone: 'live' as const } : {}),
              },
            ]}
          />
          <div className="arena-switch arena-ops-primary">
            {value.enforce ? (
              <button type="button" disabled={busy} onClick={() => void change(false)}>
                {busy ? 'Saving' : 'Turn Off Staff Two-Factor'}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || !value.ready}
                aria-describedby={value.ready ? undefined : 'staff-two-factor-not-ready'}
                onClick={() => void change(true)}
              >
                {busy ? 'Saving' : 'Require Two-Factor For Staff'}
              </button>
            )}
          </div>
          {!value.enforce && !value.ready && (
            <small id="staff-two-factor-not-ready" className="form-hint">
              {value.staff_total - value.staff_enrolled === 1
                ? '1 Staff Member Still Needs To Turn On Two-Factor.'
                : `${value.staff_total - value.staff_enrolled} Staff Members Still Need To Turn On Two-Factor.`}
            </small>
          )}
          {note && (
            <small
              className="form-hint"
              role={note.tone === 'error' ? 'alert' : 'status'}
              data-tone={note.tone}
            >
              {note.text}
            </small>
          )}
        </>
      )}
    </section>
  );
}

export default ClubStaffTwoFactorRule;

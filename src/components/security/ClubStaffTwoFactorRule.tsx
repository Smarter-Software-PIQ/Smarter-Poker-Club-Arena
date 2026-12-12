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
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArenaReadings, ArenaState } from '../ops/ArenaOps';
import {
  refusalText,
  supabaseRuleApi,
  type RuleApi,
  type StaffTwoFactorReadiness,
} from '../../lib/secondFactor/clubStaffRule';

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
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const reqSeqRef = useRef(0);
  const changeSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      changeSeqRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!clubId || !isOwner) return;
    const seq = ++reqSeqRef.current;
    try {
      const value = await api.read(clubId);
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setLoad({ kind: 'ready', value });
    } catch {
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setLoad({ kind: 'failed' });
    }
  }, [api, clubId, isOwner]);

  useEffect(() => {
    reqSeqRef.current += 1;
    changeSeqRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setNote(null);
    if (!clubId || !isOwner) {
      setLoad({ kind: 'loading' });
      return undefined;
    }
    setLoad({ kind: 'loading' });
    void refresh();
    return () => {
      reqSeqRef.current += 1;
      changeSeqRef.current += 1;
    };
  }, [clubId, isOwner, refresh]);

  if (!isOwner || !clubId) return null;

  const value = load.kind === 'ready' ? load.value : null;

  const retry = () => {
    setLoad({ kind: 'loading' });
    setNote(null);
    void refresh();
  };

  const change = async (enforce: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const seq = ++reqSeqRef.current;
    const changeSeq = ++changeSeqRef.current;
    setBusy(true);
    setNote(null);
    try {
      const next = await api.set(clubId, enforce);
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setLoad({ kind: 'ready', value: next });
      setNote({
        tone: 'live',
        text: enforce
          ? 'Two-Factor Is Now Required For This Club’s Staff'
          : 'Two-Factor Is No Longer Required For This Club’s Staff',
      });
    } catch (err) {
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setNote({ tone: 'error', text: refusalText(err as { message?: string; code?: string }) });
      void refresh();
    } finally {
      if (changeSeqRef.current === changeSeq) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };

  const remind = async () => {
    if (busyRef.current || !api.remind) return;
    busyRef.current = true;
    const changeSeq = ++changeSeqRef.current;
    setBusy(true);
    setNote(null);
    try {
      const res = await api.remind(clubId);
      if (!mountedRef.current || changeSeqRef.current !== changeSeq) return;
      if (res.reminded_count === 0) {
        setNote({
          tone: 'live',
          text: 'All Other Club Staff Already Have Two-Factor On. Turn Yours On Above.',
        });
        void refresh();
      } else {
        setNote({
          tone: 'live',
          text:
            res.reminded_count === 1
              ? 'Reminder Sent To 1 Unenrolled Staff Member.'
              : `Reminder Sent To ${res.reminded_count} Unenrolled Staff Members.`,
        });
      }
    } catch (err) {
      if (!mountedRef.current || changeSeqRef.current !== changeSeq) return;
      setNote({
        tone: 'error',
        text: refusalText(err as { message?: string; code?: string }, 'remind'),
      });
    } finally {
      if (changeSeqRef.current === changeSeq) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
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
            <button type="button" onClick={retry}>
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
              <>
                <button
                  type="button"
                  disabled={busy || !value.ready}
                  aria-describedby={value.ready ? undefined : 'staff-two-factor-not-ready'}
                  onClick={() => void change(true)}
                >
                  {busy ? 'Saving' : 'Require Two-Factor For Staff'}
                </button>
                {!value.ready && api.remind && (
                  <button type="button" disabled={busy} onClick={() => void remind()}>
                    {busy ? 'Sending' : 'Remind Unenrolled Staff'}
                  </button>
                )}
              </>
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

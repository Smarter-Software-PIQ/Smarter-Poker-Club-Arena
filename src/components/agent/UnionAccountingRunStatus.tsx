import { useAuthUser } from '../../hooks/useAuthUser';
import { useAccountingRunObservation } from '../../hooks/useAccountingRunObservation';
import {
  accountingWeekEndingOn,
  accountingWeekEndDate,
  type AccountingObservationInput,
  type AccountingScopeKind,
} from '../../services/AccountingObservationService';
import styles from './UnionAccountingRunStatus.module.css';
import '../lobby/ArenaWorkspace.css';
import '../ops/ArenaOps.css';
import '../accounting/WeeklyAccountingArena.css';

export function AccountingRunStatus({
  scopeKind,
  scopeId,
  periodStart,
  periodEnd,
}: {
  scopeKind: AccountingScopeKind;
  scopeId: string;
  periodStart?: string;
  periodEnd: string;
}) {
  const { user } = useAuthUser();
  let input: AccountingObservationInput | null = null;
  try {
    const week = accountingWeekEndingOn(
      /^\d{4}-\d{2}-\d{2}$/.test(periodEnd)
        ? periodEnd
        : accountingWeekEndDate({ periodStart: periodEnd, periodEnd })
    );
    if (user?.id)
      input = {
        actorId: user.id,
        scopeKind,
        scopeId,
        periodStart: periodStart ?? week.periodStart,
        periodEnd: /^\d{4}-\d{2}-\d{2}$/.test(periodEnd) ? week.periodEnd : periodEnd,
      };
  } catch {
    /* An invalid selected week is unavailable; never choose a different one. */
  }
  const { observation, loading, refresh } = useAccountingRunObservation(input);
  const state = observation?.state;
  /* A CLUB WEEK WITHOUT A RUN OF ITS OWN IS NOT A FAILURE (2026-12-31). A week
     nobody played has none, and a union's week is closed by the union. The
     server cannot tell which it was, so it answers `unavailable` with no record
     found, and the page told a new club's owner that its accounting could not be
     established. */
  const noClubRun = scopeKind === 'club' && observation?.record_found === false;
  const message = loading
    ? 'Checking Automatic Weekly Accounting…'
    : state === 'posted'
      ? 'Automatic Weekly Accounting Posted'
      : state === 'incomplete'
        ? 'Automatic Weekly Accounting Incomplete'
        : state === 'running'
          ? 'Weekly Accounting Recorded As Running'
          : state === 'no_recorded_run'
            ? `No Accounting Run Recorded For This ${scopeKind === 'club' ? 'Club' : 'Union'} Week`
            : noClubRun
              ? 'No Accounting Run Recorded For This Club Week'
              : 'Automatic Accounting Status Unavailable';
  return (
    <section
      aria-label="Automatic Weekly Accounting"
      role={
        !loading &&
        (!observation || state === 'incomplete' || (state === 'unavailable' && !noClubRun))
          ? 'alert'
          : 'status'
      }
      className={`${styles.status} accounting-run-status arena-ledger-row`}
    >
      <strong
        className={
          state === 'posted'
            ? 'sc-ink--green'
            : state === 'incomplete'
              ? 'sc-ink--red'
              : 'sc-ink--silver'
        }
      >
        {message}
      </strong>
      {state === 'incomplete' && (
        <p>Accounting Review Is Required Before This Week Can Be Treated As Complete.</p>
      )}
      {noClubRun && (
        <p>
          A Week With No Play Has No Run, And A Union Closes The Weeks Of Its Own Clubs. Any
          Statements For This Week Are Below.
        </p>
      )}
      <p>
        Accounting Weeks End At Midnight Pacific. The Automatic Run Rule Is Monday At 4:00 AM
        Chicago Time.
      </p>
      {observation && (
        <p>
          Rule Time For This Week:{' '}
          {new Date(observation.expected_run_at).toLocaleString(undefined, {
            timeZone: 'America/Chicago',
            timeZoneName: 'short',
          })}
          . Chicago Time. This Is A Schedule Rule, Not Confirmation That A Job Ran.
        </p>
      )}
      {observation?.finished_at && (
        <p>Recorded Attempt Finished: {new Date(observation.finished_at).toLocaleString()}</p>
      )}
      {state === 'posted' && (
        <p>
          The Canonical Weekly Run Is Recorded As Posted. Recipient Device Delivery Is Tracked
          Separately.
        </p>
      )}
      <div className="arena-switch arena-ops-keys arena-ops-primary">
        <button type="button" className={styles.word} disabled={loading} onClick={refresh}>
          Refresh Status
        </button>
      </div>
    </section>
  );
}

/** Date-only statement-board boundaries are interpreted in the accounting zone. */
export default function UnionAccountingRunStatus({
  unionId,
  periodEnd,
}: {
  unionId: string;
  periodEnd: string;
}) {
  return <AccountingRunStatus scopeKind="union" scopeId={unionId} periodEnd={periodEnd} />;
}

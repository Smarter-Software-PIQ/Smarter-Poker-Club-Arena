/**
 * MONEY FREEZE DESK (2026-12-24): what stopped every chip, and the owner's Unfreeze.
 *
 * On 2026-12-23 the money alarm froze the platform for 43 minutes over a Horse top-up. The clear
 * took a moment; finding out that it was safe took the rest. This desk answers that first: how much
 * left the house, over what line, from where, to how many accounts, and whether it is a routine the
 * alarm already knows.
 *
 * Nothing here clears a freeze on its own. Unfreeze needs a written reason and a confirm, the freeze
 * is read again first so the owner never clears one they have not seen, and the database checks the
 * owner, the session and the second factor and keeps the audit. #SmarterDesign, no gold.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaRow, ArenaState } from '../../components/ops/ArenaOps';
import { confirmDialog } from '../../components/common/confirmDialog';
import { useOptionalToast } from '../../components/common/Toast';
import '../../components/lobby/ArenaWorkspace.css';
import '../../components/ops/ArenaOps.css';
import './MoneyFreezePage.css';
import {
  clearMoneyFreeze,
  fetchMoneyFreeze,
  FREEZE_REASON_MIN_CHARS,
  ledgerName,
  type FreezeEvidence,
  type FreezeRoute,
  type MoneyFreeze,
} from '../../services/moneyFreezeService';

type Load =
  | { phase: 'loading' }
  | { phase: 'ready'; value: MoneyFreeze }
  | { phase: 'failed'; message: string; notOwner?: boolean };

const RESTARTS = 'Buy-Ins, Payouts And Cashiers Start Again At Once.';

const chips = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "660 Horses", "12 People", or "660 Recipients" on evidence that does not say. */
const paidTo = (r: FreezeRoute) =>
  r.toHorses === null
    ? count(r.recipients, 'Recipient', 'Recipients')
    : r.toHorses
      ? count(r.recipients, 'Horse', 'Horses')
      : count(r.recipients, 'Person', 'People');
const when = (iso: string | null) => {
  const at = new Date(iso ?? '');
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
};
const lasted = (from: string, to: string | null) => {
  const minutes = Math.round((Date.parse(to ?? '') - Date.parse(from)) / 60_000);
  return Number.isFinite(minutes) ? count(Math.max(minutes, 1), 'Minute', 'Minutes') : '';
};

function Evidence({ evidence }: { evidence: FreezeEvidence }) {
  const routine = evidence.knownRoutine;
  return (
    <>
      <div
        className="arena-ledger-row money-freeze__verdict"
        data-known={routine.matches}
        role="note"
      >
        <strong>{routine.matches ? 'Matches A Known Routine' : 'Not A Known Routine'}</strong>
        <span>
          {routine.matches
            ? `${routine.sharePercent}% Of These Chips Are ${routine.categories.map(ledgerName).join(', ')} From The Club Bank.`
            : routine.sharePercent > 0
              ? `Only ${routine.sharePercent}% Of These Chips Belong To One. Find Out Who Sent The Rest Before Unfreezing.`
              : 'Find Out Who Sent These Chips Before Unfreezing.'}
        </span>
      </div>
      <ArenaReadings
        label="What Tripped The Alarm"
        readings={[
          {
            id: 'amount',
            label: 'Chips Out',
            value: chips(evidence.amount),
            tone: 'danger',
            sub: evidence.trippedAt ? `As Of ${when(evidence.trippedAt)}` : undefined,
          },
          { id: 'line', label: 'Freeze Line', value: chips(evidence.threshold) },
          { id: 'recipients', label: 'Recipients', value: chips(evidence.recipients) },
          {
            id: 'moves',
            label: 'Movements',
            value: chips(evidence.movements),
            sub: evidence.windowMinutes ? `In ${evidence.windowMinutes} Minutes` : undefined,
          },
        ]}
      />
      <h3 className="arena-section-title">Top Categories</h3>
      {evidence.topCategories.map((c) => (
        <ArenaRow key={c.category} title={ledgerName(c.category)} signal={chips(c.total)} />
      ))}
      <h3 className="arena-section-title">Routes</h3>
      {evidence.routes.map((r) => (
        <ArenaRow
          key={`${r.fromType}:${r.toType}:${r.category}:${r.toHorses}`}
          title={`${ledgerName(r.fromType)} To ${ledgerName(r.toType)}`}
          line={`${ledgerName(r.category)} · ${paidTo(r)}`}
          signal={chips(r.total)}
        />
      ))}
    </>
  );
}

export default function MoneyFreezePage() {
  const toast = useOptionalToast();
  const mountedRef = useIsMounted();
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const busyRef = useRef(false);

  const read = useCallback(async (): Promise<MoneyFreeze | null> => {
    const answer = await fetchMoneyFreeze();
    if (!mountedRef.current) return null;
    setLoad(
      answer.ok
        ? { phase: 'ready', value: answer.value }
        : { phase: 'failed', message: answer.message, notOwner: answer.notOwner }
    );
    return answer.ok ? answer.value : null;
  }, [mountedRef]);

  useEffect(() => {
    void read();
  }, [read]);

  const say = (text: string, error: boolean) => {
    setStatus({ text, error });
    if (error) toast?.error(text);
    else toast?.success(text);
  };

  const freeze = load.phase === 'ready' ? load.value.freeze : null;
  const evidence = load.phase === 'ready' ? load.value.evidence : null;
  const open = load.phase === 'ready' && load.value.open;
  const reasonReady = reason.trim().length >= FREEZE_REASON_MIN_CHARS;

  const unfreeze = async () => {
    if (busyRef.current || !freeze || !reasonReady) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const now = await read();
      if (!mountedRef.current) return;
      if (!now) return say('Could Not Read The Freeze. Nothing Was Changed', true);
      if (!now.open) return say('Nothing Is Frozen. The Freeze Was Already Cleared', false);
      if (now.freeze?.id !== freeze.id) {
        return say('A New Freeze Opened. Read Its Evidence First', true);
      }
      const sure = await confirmDialog({
        title: 'Unfreeze Chip Moves?',
        message: now.evidence
          ? `${chips(now.evidence.amount)} Chips Went To ${count(now.evidence.recipients, 'Account', 'Accounts')}. ${
              now.evidence.knownRoutine.matches
                ? 'This Matches A Known Routine.'
                : 'This Is Not A Known Routine.'
            } ${RESTARTS} These Chips Are Not Counted Again. New Ones Are.`
          : RESTARTS,
        confirmText: 'Unfreeze',
        cancelText: 'Keep Frozen',
        variant: 'danger',
      });
      if (!sure || !mountedRef.current) return;
      const answer = await clearMoneyFreeze(freeze.id, reason);
      if (!mountedRef.current) return;
      if (answer.ok) setReason('');
      say(
        answer.ok ? 'Unfrozen. Chips Can Move Again. Recorded Under Your Name' : answer.message,
        !answer.ok
      );
      await read();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div className="arena-workspace money-freeze">
      <ArenaWorkspaceHeader
        area="finance"
        title="Money Freeze"
        context="Owner Account Only"
        subtitle={
          load.phase !== 'ready'
            ? 'What Stopped Chip Moves, And Unfreeze'
            : open
              ? `Chip Moves Are Stopped Since ${when(freeze?.openedAt ?? null)}. Hands In Progress Continue`
              : 'Nothing Is Frozen. Chips Are Moving'
        }
        summary="A Freeze Stops Buy-Ins, Payouts, Transfers And Cashier Moves By Players, Clubs And Agents. Hands In Progress And The Game Engine's Own Settlement Continue. Read What Tripped It, Then Unfreeze With A Written Reason. Nothing Unfreezes On Its Own."
      />

      {status && (
        <p
          className="money-freeze__status"
          data-error={status.error}
          role={status.error ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}

      {load.phase === 'loading' && <ArenaState tone="loading" title="Reading The Freeze" />}
      {load.phase === 'failed' && (
        <ArenaState
          tone="error"
          title={load.notOwner ? 'Owner Account Needed' : 'Could Not Read The Freeze'}
          message={load.message}
          actions={
            <button type="button" onClick={() => void read()}>
              Try Again
            </button>
          }
        />
      )}

      {load.phase === 'ready' && (
        <section className="arena-case arena-ops-case" aria-labelledby="money-freeze-now">
          <h2 id="money-freeze-now" className="arena-section-title">
            {open ? 'What Tripped It' : freeze ? 'The Last Freeze' : 'No Freeze Yet'}
            {freeze && <small>{freeze.automatic ? 'Opened By The Alarm' : 'Opened By Hand'}</small>}
          </h2>
          {freeze ? (
            <>
              {evidence && <Evidence evidence={evidence} />}
              <h3 className="arena-section-title">Recorded Reason</h3>
              <p className="money-freeze__reason">{freeze.reason}</p>
              {!evidence && (
                <p className="money-freeze__reason">
                  The Alarm Did Not Open This One, So There Are No Readings To Show.
                </p>
              )}
            </>
          ) : (
            <ArenaState tone="empty" title="The Alarm Has Never Frozen The Arena" />
          )}
        </section>
      )}

      {open && (
        <section className="arena-case arena-ops-case" aria-labelledby="money-freeze-clear">
          <h2 id="money-freeze-clear" className="arena-section-title">
            Unfreeze
            <small>Recorded Under Your Name</small>
          </h2>
          <label className="money-freeze__label">
            Why It Is Safe (Kept In The Audit)
            <textarea
              className="arena-ops-well money-freeze__field"
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="What You Checked"
            />
          </label>
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <button type="button" disabled={busy || !reasonReady} onClick={() => void unfreeze()}>
              {busy ? 'Checking' : 'Unfreeze'}
            </button>
          </div>
        </section>
      )}

      {load.phase === 'ready' && load.value.history.length > 0 && (
        <section className="arena-case arena-ops-case" aria-labelledby="money-freeze-history">
          <h2 id="money-freeze-history" className="arena-section-title">
            Past Freezes
            <small>Latest 10</small>
          </h2>
          {load.value.history.map((h) => (
            <ArenaRow
              key={h.id}
              title={when(h.openedAt)}
              line={h.clearReason ?? h.reason}
              signal={h.clearedAt ? lasted(h.openedAt, h.clearedAt) : 'Frozen Now'}
              signalTone={h.clearedAt ? undefined : 'danger'}
            />
          ))}
        </section>
      )}
    </div>
  );
}

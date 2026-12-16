import { useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import type { BrandingScope } from '../../services/mttBranding';

type Rule = {
  id: string;
  version: string;
  name: string;
  copyLabel: string;
  canActivate: boolean;
  days: number[];
  times: string[];
  zone: string;
  interval: number | null;
  type: string;
  buyIn: number | null;
  guarantee: number | null;
  active: boolean;
};
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const number = (amount: number | null) =>
  typeof amount === 'number' && Number.isFinite(amount) ? amount.toLocaleString() : 'Unspecified';

export function MttScheduleCopy({ scope }: { scope: BrandingScope }) {
  return <ScheduleReview key={JSON.stringify([scope.clubId, scope.unionId])} scope={scope} />;
}

function ScheduleReview({ scope }: { scope: BrandingScope }) {
  const [reviewed, setReviewed] = useState<Rule | null>(null);
  const [times, setTimes] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [rows, setRows] = useState<Rule[]>([]);
  const [prefix, setPrefix] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  const active = rows.filter((r) => r.active);
  const marked = active.filter((r) => selected.includes(r.id));
  const label = prefix.trim();
  const conflicts = marked.some(
    (r) =>
      (label + ' ' + r.copyLabel).length > 44 ||
      rows.some((other) => other.name.toLowerCase() === (label + ' ' + r.copyLabel).toLowerCase())
  );
  const invalidTimes =
    !times.length ||
    new Set(times).size !== times.length ||
    times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  async function execute(copy: boolean, activate = false) {
    if (activate && (!reviewed?.canActivate || !confirmed || invalidTimes)) return;
    if (lock.current || (copy && (!label || conflicts || !marked.length || marked.length > 100)))
      return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    const review =
      activate && reviewed
        ? { action: 'activate', confirmed, id: reviewed.id, version: reviewed.version, times }
        : copy
          ? {
              prefix: label,
              sources: marked.map(({ id, version, copyLabel }) => ({ id, version, copyLabel })),
            }
          : null;
    try {
      const { data, error } = await runWithRequestDeadline((signal) =>
        supabase
          .rpc('copy_mtt_week', {
            p_club: scope.clubId,
            p_union: scope.unionId ?? null,
            p_review: review,
          })
          .abortSignal(signal)
      );
      if (error?.code === '55000' && error.message === 'schedule_changed') {
        setReviewed(null);
        setConfirmed(false);
        setSelected([]);
        setRows([]);
        setMessage('Schedule Changed. Reload And Review The Current Schedule.');
        return;
      }
      if (activate && error?.message === 'schedule_start_conflict') {
        setConfirmed(false);
        setMessage('An Active Schedule Or Event Uses This Start. Choose Another Time.');
        return;
      }
      if (activate && error?.message === 'schedule_activation_refused') {
        setConfirmed(false);
        setMessage('Activation Refused. Check Schedule Rules And Chicago Start Hours.');
        return;
      }
      if (
        error ||
        !Array.isArray(data?.rules) ||
        !data.rules.every(
          (item: Rule) =>
            typeof item.id === 'string' &&
            typeof item.active === 'boolean' &&
            typeof item.copyLabel === 'string' &&
            typeof item.canActivate === 'boolean' &&
            typeof item.name === 'string' &&
            Array.isArray(item.days) &&
            Array.isArray(item.times) &&
            typeof item.version === 'string'
        )
      )
        throw Error();
      if (
        copy &&
        (!Array.isArray(data.copies) ||
          data.copies.length !== marked.length ||
          new Set(data.copies).size !== marked.length ||
          !marked.every((source) =>
            data.rules.some(
              (row: Rule) =>
                data.copies.includes(row.id) &&
                !rows.some((prior) => prior.id === row.id) &&
                row.name === label + ' ' + source.copyLabel &&
                row.active === false &&
                row.canActivate &&
                row.type === source.type &&
                row.zone === source.zone &&
                row.buyIn === source.buyIn &&
                row.guarantee === source.guarantee &&
                JSON.stringify(row.days) === JSON.stringify(source.days) &&
                JSON.stringify(row.times) === JSON.stringify(source.times)
            )
          ))
      )
        throw Error();
      if (
        activate &&
        (!reviewed ||
          data.activated !== reviewed.id ||
          !data.rules.some(
            (r: Rule) =>
              r.id === reviewed.id &&
              r.active === true &&
              !r.canActivate &&
              r.version !== reviewed.version &&
              r.name === reviewed.name &&
              r.zone === reviewed.zone &&
              JSON.stringify(r.days) === JSON.stringify(reviewed.days) &&
              JSON.stringify(r.times) === JSON.stringify(times) &&
              r.buyIn === reviewed.buyIn &&
              r.guarantee === reviewed.guarantee
          ))
      )
        throw Error();
      setReviewed(null);
      setConfirmed(false);
      setRows(data.rules);
      setSelected([]);
      setMessage(
        activate
          ? 'Activation Verified. The Recurring Schedule Is Active.'
          : copy
            ? marked.length + ' Paused Copies Verified. Review Each Copy Below Before Activation.'
            : data.rules.length
              ? 'Review Days And Times In Each Schedule’s Time Zone.'
              : 'No Eligible Schedules.'
      );
    } catch {
      setReviewed(null);
      setConfirmed(false);
      setSelected([]);
      setRows([]);
      setMessage(
        activate
          ? 'Activation Not Verified. Reload Schedules Before Trying Again.'
          : copy
            ? 'Copy Not Verified. Reload And Check For The Prefix Before Submitting Again.'
            : 'Could Not Load Schedules. Check Access And Try Again.'
      );
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.currentTarget.open && !rows.length)
          void execute(false);
      }}
    >
      <summary>Duplicate Weekly Schedule</summary>
      <p>
        New Copies Start Paused. Original Schedules, Entries And Balances Stay Unchanged. Fixed
        Boards, Private Events, Linked Satellites And Interval Rules Are Excluded. Only Timed Weekly
        And Daily Rules Are Listed.
      </p>
      <button type="button" disabled={busy} onClick={() => void execute(false)}>
        Reload Schedules
      </button>
      <p role="status">{busy ? 'Checking Schedules…' : message}</p>
      {active.length > 0 && (
        <>
          <label>
            Copy Name Prefix
            <input
              type="text"
              maxLength={14}
              disabled={busy}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => setSelected(active.map((r) => r.id))}
          >
            Select All Active Schedules
          </button>
          <button type="button" disabled={busy} onClick={() => setSelected([])}>
            Clear Schedule Selection
          </button>
        </>
      )}
      <div style={{ maxHeight: '42dvh', overflow: 'auto' }}>
        {rows.map((r) => (
          <div key={r.id}>
            <label>
              {r.active ? (
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.includes(r.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, r.id] : selected.filter((id) => id !== r.id)
                    )
                  }
                />
              ) : (
                'Paused · '
              )}
              {r.active && selected.includes(r.id) && label ? label + ' ' : ''}
              {r.active ? r.copyLabel : r.name}
            </label>
            <p>
              {r.days.map((i) => days[i]).join(' ')} ·{' '}
              {r.interval ? r.interval + ' Min' : r.times.join(', ')} · {r.zone}
            </p>
            <p>
              {r.type} · Buy-In {number(r.buyIn)} · Guarantee {number(r.guarantee)}
            </p>
            {r.canActivate &&
              !r.active &&
              (reviewed?.id === r.id ? (
                <fieldset disabled={busy} style={{ minWidth: 0 }}>
                  <legend>Review Weekly Starts In {r.zone}</legend>
                  {times.map((time, index) => (
                    <label key={index}>
                      Start {index + 1}
                      <input
                        type="time"
                        value={time}
                        onChange={(e) => {
                          setConfirmed(false);
                          setTimes(times.map((value, i) => (i === index ? e.target.value : value)));
                        }}
                      />
                    </label>
                  ))}
                  <p>
                    Activation Can Open Registration Immediately. Choose Times That Do Not Overlap
                    Active Events.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={invalidTimes}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />{' '}
                    I Confirm The Days, Times, Buy-In And Guarantee
                  </label>
                  <button
                    type="button"
                    disabled={!confirmed || invalidTimes}
                    onClick={() => void execute(false, true)}
                  >
                    Activate {r.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewed(null);
                      setConfirmed(false);
                    }}
                  >
                    Keep Paused
                  </button>
                </fieldset>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReviewed(r);
                    setTimes(r.times);
                    setConfirmed(false);
                    setMessage('');
                  }}
                >
                  Review Activation Of {r.name}
                </button>
              ))}
          </div>
        ))}
      </div>
      {conflicts && <p role="alert">Choose A Unique Prefix And Keep Names Within 44 Characters.</p>}
      {marked.length > 100 && <p>Select Up To 100 Schedules.</p>}
      {active.length > 0 && (
        <button
          type="button"
          disabled={busy || !label || conflicts || !marked.length || marked.length > 100}
          onClick={() => void execute(true)}
        >
          Create {marked.length} Paused Copies
        </button>
      )}
    </details>
  );
}

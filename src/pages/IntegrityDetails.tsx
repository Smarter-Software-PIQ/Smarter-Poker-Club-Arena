import type { GatePanelData } from '../services/DriftIncidentService';

const fees = {
  I1_drop_under_3_dealt: 'Jackpot charged below minimum players',
  I2_drop_on_ineligible_variant: 'Jackpot charged on excluded games',
  I3_deductions_exceed_pot: 'Deductions above pot',
  I4_eligible_flop_no_drop: 'Missing jackpot collections',
  I5_drop_not_banked_to_pool: 'Jackpot deposit differences',
  I6_ledger_not_reconciled: 'Player allocations and rounding',
  I7_raked_hand_never_banked: 'Rake receipts and duplicate deposits',
  I9_rake_owed_by_a_pending_envelope: 'Overdue rake obligations',
};
const checks: Record<string, [string, string]> = {
  no_new_criticals_in_window: ['Critical incidents in window', 'value'],
  no_open_critical_incidents: ['Open critical incidents at run', 'value'],
  no_unresolved_unknowns: ['Unclassified incidents', 'value'],
  zero_ledger_write_failures: ['Ledger write failures', 'value'],
  zero_blocked_tournament_mints: ['Blocked tournament mints', 'value'],
  no_unregistered_money_rpcs: ['Unregistered money operations', 'value'],
  play_chip_conservation_clean: ['Tournament chip creation or loss alerts', 'alerts_in_window'],
  all_structural_guards_present: ['Missing safeguards', 'missing'],
  ledger_chain_clean: ['Ledger chain breaks', 'breaks'],
  zero_suspense_flow: ['Net suspense chips', 'chips'],
  last_supply_snapshot_explained: ['Unexplained chips at run', 'unexplained'],
  no_failed_or_stuck_settlements: ['Failed or stuck settlements', 'failed'],
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function recent(value: unknown, asOf: number) {
  if (typeof value !== 'string') return false;
  const age = asOf - Date.parse(value);
  return age >= 0 && age <= 120 * 60_000;
}
type Status = 'Fail' | 'Unverified' | 'Pending' | 'Pass';
type Row = { label: string; status: Status; value: number | null; capped?: boolean };
function row(label: string, value: unknown, valid: boolean, pending = false): Row {
  if (!valid || typeof value !== 'number' || !Number.isFinite(value))
    return { label, status: pending ? 'Pending' : 'Unverified', value: null };
  return { label, value, status: value === 0 ? 'Pass' : 'Fail' };
}

export function integrityRows(panel: GatePanelData): Row[] {
  const { gate } = panel;
  const now = Date.parse(panel.generated_at);
  const result = record(gate?.result);
  const evidence = record(result.checks);
  const current = recent(panel.generated_at, Date.now()) && recent(gate?.run_at, now);
  const rows = Object.entries(checks).map(([key, [label, field]]) => {
    const item = record(evidence[key]);
    let value = item[field];
    let valid = current && typeof item.pass === 'boolean' && count(value);
    if (field === 'failed') {
      if (count(value) && count(item.stuck)) value += item.stuck;
      else valid = false;
    }
    if (field === 'breaks') valid &&= count(item.checked) && item.checked > 0;
    if (field === 'chips' || field === 'unexplained') {
      valid =
        current &&
        typeof item.pass === 'boolean' &&
        (field === 'chips'
          ? count(item.rows)
          : recent(item.taken_at, Date.parse(gate?.run_at ?? '')));
    }
    const reading = row(label, value, valid, gate === null);
    if (valid && item.pass === false) reading.status = 'Fail';
    return reading;
  });
  if (
    gate &&
    (result.pass !== gate.pass ||
      result.window_hours !== gate.window_hours ||
      gate.window_hours !== 24 ||
      Object.keys(evidence).length !== rows.length)
  )
    rows.push(row('Gate evidence inconsistent', null, false));

  const audit = record(panel.fee_audit);
  const counts = record(audit.counts);
  // I8 reports latency with zero violations by design, never count it as a verified check.
  const fresh =
    recent(audit.checked_at, now) &&
    counts.I8_rake_banked_late === 0 &&
    Object.keys(counts).length === Object.keys(fees).length + 1;
  for (const [key, label] of Object.entries(fees)) {
    // The invariant query bounds each violation sample at twenty.
    rows.push({
      ...row(label, counts[key], fresh && count(counts[key]), panel.fee_audit === null),
      capped: counts[key] === 20,
    });
  }
  rows.push(
    row('Overdue critical incidents', panel.overdue_criticals, count(panel.overdue_criticals))
  );
  for (const [label, series] of [
    ['Chips', panel.supply_series],
    ['Diamonds', panel.diamond_series],
  ] as const) {
    const latest = series[series.length - 1];
    rows.push(row(label + ' unexplained now', latest?.unexplained, recent(latest?.taken_at, now)));
  }
  return rows;
}

export function IntegrityDetails({ rows, checkedAt }: { rows: Row[]; checkedAt: unknown }) {
  const order: Status[] = ['Fail', 'Unverified', 'Pending', 'Pass'];
  const groups = order.map((status) => rows.filter((r) => r.status === status));
  return (
    <details className="dgp-coverage">
      <summary className="sc-copy sc-ink--silver">
        {groups
          .map((group, index) => (group.length ? group.length + ' ' + order[index] : ''))
          .filter(Boolean)
          .join(' · ')}
      </summary>
      <p className="sc-copy sc-ink--muted">
        Gate checks cover the run window. Fee checks cover two hours. Fee audit{' '}
        {typeof checkedAt === 'string' && Number.isFinite(Date.parse(checkedAt))
          ? new Date(checkedAt).toLocaleString()
          : 'unavailable'}
        . Positive supply differences show a surplus. Negative differences show a shortfall.
      </p>
      <ul className="sc-copy">
        {groups.flat().map(({ label, status, value, capped }) => (
          <li key={label}>
            <span>{label}</span>
            <strong
              className={
                'sc-ink--' + (status === 'Fail' ? 'red' : status === 'Pass' ? 'green' : 'gold')
              }
            >
              {value === null
                ? ''
                : value.toLocaleString(undefined, { maximumFractionDigits: 2 }) +
                  (capped ? '+' : '') +
                  ' · '}
              {status}
            </strong>
          </li>
        ))}
      </ul>
    </details>
  );
}

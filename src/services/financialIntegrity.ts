import type { GatePanelData } from './DriftIncidentService';

const fees = {
  I1_drop_under_3_dealt: 'Jackpot Charged Below Minimum Players',
  I2_drop_on_ineligible_variant: 'Jackpot Charged On Excluded Games',
  I3_deductions_exceed_pot: 'Deductions Above Pot',
  I4_eligible_flop_no_drop: 'Missing Jackpot Collections',
  I5_drop_not_banked_to_pool: 'Jackpot Deposit Differences',
  I6_ledger_not_reconciled: 'Player Allocations And Rounding',
  I7_raked_hand_never_banked: 'Rake Receipts And Duplicate Deposits',
  I9_rake_owed_by_a_pending_envelope: 'Overdue Rake Obligations',
};
const checks: Record<string, [string, string]> = {
  no_new_criticals_in_window: ['Critical Incidents In Window', 'value'],
  no_open_critical_incidents: ['Open Critical Incidents At Run', 'value'],
  no_unresolved_unknowns: ['Unclassified Incidents', 'value'],
  zero_ledger_write_failures: ['Ledger Write Failures', 'value'],
  zero_blocked_tournament_mints: ['Blocked Tournament Mints', 'value'],
  no_unregistered_money_rpcs: ['Unregistered Money Operations', 'value'],
  play_chip_conservation_clean: ['Tournament Chip Creation Or Loss Alerts', 'alerts_in_window'],
  all_structural_guards_present: ['Missing Safeguards', 'missing'],
  ledger_chain_clean: ['Ledger Chain Breaks', 'breaks'],
  zero_suspense_flow: ['Net Suspense Chips', 'chips'],
  last_supply_snapshot_explained: ['Unexplained Chips At Run', 'unexplained'],
  no_failed_or_stuck_settlements: ['Failed Or Stuck Settlements', 'failed'],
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
export type Status = 'Fail' | 'Unverified' | 'Pending' | 'Pass';
export type Row = {
  label: string;
  status: Status;
  value: number | null;
  capped?: boolean;
  provenFalse?: number;
};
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
    // The database proves these from its own records. They are named, never subtracted.
    if (
      key === 'no_new_criticals_in_window' &&
      reading.value &&
      count(item.proven_false) &&
      item.proven_false > 0 &&
      item.proven_false <= reading.value
    )
      reading.provenFalse = item.proven_false;
    return reading;
  });
  if (
    gate &&
    (result.pass !== gate.pass ||
      result.window_hours !== gate.window_hours ||
      gate.window_hours !== 24 ||
      Object.keys(evidence).length !== rows.length)
  )
    rows.push(row('Gate Evidence Inconsistent', null, false));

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
    row('Overdue Critical Incidents', panel.overdue_criticals, count(panel.overdue_criticals))
  );
  for (const [label, series] of [
    ['Chips', panel.supply_series],
    ['Diamonds', panel.diamond_series],
  ] as const) {
    const latest = series[series.length - 1];
    rows.push(row(label + ' Unexplained Now', latest?.unexplained, recent(latest?.taken_at, now)));
  }
  return rows;
}

import type { Row, Status } from '../services/financialIntegrity';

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
        Gate Checks Cover The Run Window. Fee Checks Cover Two Hours. Fee Audit{' '}
        {typeof checkedAt === 'string' && Number.isFinite(Date.parse(checkedAt))
          ? new Date(checkedAt).toLocaleString()
          : 'Unavailable'}
        . Positive Supply Differences Show A Surplus. Negative Differences Show A Shortfall.
      </p>
      <ul className="sc-copy">
        {groups.flat().map(({ label, status, value, capped, provenFalse }) => (
          <li key={label}>
            <span>
              {label}
              {provenFalse
                ? ` (${provenFalse} Proven False ${provenFalse === 1 ? 'Alarm' : 'Alarms'})`
                : ''}
            </span>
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

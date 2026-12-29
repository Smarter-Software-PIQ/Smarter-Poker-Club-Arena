import { useRequestedPromoRead } from '../../hooks/useRequestedPromoRead';
import {
  metrics,
  readPromoDirectory,
  summarizePromoDirectory,
} from '../../services/PromoDirectoryService';
import { formatWalletChips } from '../../utils/format';
import './PromoOperations.css';

function Readings({ summary }: { summary: ReturnType<typeof summarizePromoDirectory>['club'] }) {
  return (
    <dl>
      <dt>Recipients</dt>
      <dd>{summary.count}</dd>
      {Object.entries(summary.amounts).map(([key, amount]) => (
        <div key={key} style={{ display: 'contents' }}>
          <dt>{metrics[key as keyof typeof metrics]}</dt>
          <dd>{formatWalletChips(amount)}</dd>
        </div>
      ))}
      <dt>Within 10% Of Fee Target</dt>
      <dd>{summary.near}</dd>
      <dt>Eligible To Cash Out</dt>
      <dd>{summary.eligible}</dd>
    </dl>
  );
}

export function ClubPromoDashboard({ clubId }: { clubId: string }) {
  const { result, request } = useRequestedPromoRead(
    clubId,
    async (id: string, signal) => {
      const { recipients, computedAt } = await readPromoDirectory(id, null, signal);
      return { ...summarizePromoDirectory(recipients), computedAt };
    },
    'ClubPromoDashboard.read'
  );
  const report = result?.loading ? null : result?.value;
  return (
    <div className="promo-operations">
      <button type="button" disabled={result?.loading} onClick={() => void request(clubId)}>
        {result?.loading
          ? 'Checking Club Promos…'
          : report
            ? 'Refresh Club Promo Overview'
            : 'Club Promo Overview'}
      </button>
      {result?.error && (
        <small role="alert">Could Not Verify All Recipients. Refresh To Try Again.</small>
      )}
      {report && (
        <>
          <small role="status">
            Current Members Since Their First Promo · Checked{' '}
            {new Date(report.computedAt).toLocaleString()}
          </small>
          <div>
            <strong>Club Total</strong>
            <Readings summary={report.club} />
          </div>
          {report.agents.length > 0 && (
            <small>By Current Agent · Select A Downline To View Totals</small>
          )}
          {report.agents.map((agent) => (
            <details key={agent.id ?? 'unassigned'}>
              <summary>
                {agent.name} · {agent.count} Recipients · {formatWalletChips(agent.amounts.locked)}{' '}
                Pending
              </summary>
              <Readings summary={agent} />
            </details>
          ))}
        </>
      )}
    </div>
  );
}

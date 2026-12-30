import { useState } from 'react';
import { useRequestedPromoRead } from '../../hooks/useRequestedPromoRead';
import { readPromoStatus } from '../../services/PromoStatusService';
import { chipCents, sumChips } from '../../utils/cashierAmount';
import { formatWalletChips } from '../../utils/format';
import './PromoOperations.css';

type Grant = { userId: string; name?: string; amount: number };

export function PromoGrantImpact({
  clubId,
  viewerId,
  recipients,
}: {
  clubId: string;
  viewerId: string;
  recipients: Grant[];
}) {
  const [selected, setSelected] = useState('');
  const valid = recipients.filter((row) => Number.isFinite(row.amount) && row.amount > 0);
  const grant = valid.find((row) => row.userId === selected) ?? valid[0];
  const { result, request } = useRequestedPromoRead(
    JSON.stringify([clubId, viewerId, grant?.userId]),
    (id: string, signal) => readPromoStatus(clubId, id, signal),
    'PromoGrantImpact.preview'
  );
  if (!grant || !viewerId || !clubId) return null;
  const status = result?.value;
  // Credit earned beyond the old target still applies. Fee progress alone
  // is capped and would overstate what the recipient has left to pay.
  const target = status
    ? sumChips([status.fee_target, chipCents(grant.amount * status.fee_times)])
    : 0;
  return (
    <div className="promo-operations">
      {valid.length > 1 && (
        <select
          aria-label="Promo Recipient To Preview"
          value={grant.userId}
          onChange={(e) => setSelected(e.target.value)}
        >
          {valid.map((row) => (
            <option key={row.userId} value={row.userId}>
              {row.name || row.userId} · {formatWalletChips(row.amount)}
            </option>
          ))}
        </select>
      )}
      <button type="button" disabled={result?.loading} onClick={() => void request(grant.userId)}>
        {result?.loading
          ? 'Checking Promo Impact…'
          : result
            ? 'Refresh Promo Impact'
            : 'Preview Promo Impact'}
      </button>
      {(result?.error || (status && !status.verified)) && (
        <small role="alert">Promo Estimate Unavailable. Verify The Recipient Before Sending.</small>
      )}
      {status?.verified && !result?.loading && (
        <div role="status">
          <strong>Estimated Impact · {formatWalletChips(grant.amount)} Promo Chips</strong>
          <dl>
            <dt>Total Received</dt>
            <dd>
              {formatWalletChips(status.promo_received)} →{' '}
              {formatWalletChips(sumChips([status.promo_received, grant.amount]))}
            </dd>
            <dt>Promo Fee Target</dt>
            <dd>
              {formatWalletChips(status.fee_target)} → {formatWalletChips(target)}
            </dd>
            <dt>Promo Fees Remaining</dt>
            <dd>
              {formatWalletChips(status.fee_remaining)} →{' '}
              {formatWalletChips(Math.max(0, sumChips([target, -status.principal_fee_credit])))}
            </dd>
          </dl>
          <small>Winnings Fees And Cash-Out Limits Apply Separately.</small>
        </div>
      )}
    </div>
  );
}

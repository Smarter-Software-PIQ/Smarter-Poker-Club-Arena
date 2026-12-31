/**
 * Each fee the signed-in player paid, newest first: one line per raked cash
 * hand and one per tournament charge. The figures are the accounting records
 * the weekly rakeback is paid on, not a second calculation.
 */
import { cutNumberFormat } from '../../utils/format';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FeeReceiptService,
  type FeeReceipt,
  type FeeReceiptPage,
} from '../../services/FeeReceiptService';
import type { StatsClubId, StatsScope } from '../../services/statsScope';
import './FeeReceiptsPanel.css';

const money = cutNumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const when = (at: string) =>
  new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const STATUS: Record<FeeReceipt['status'], string> = {
  collected: '',
  held: 'Event Not Finished',
  refunded: 'Refunded',
};

function detail(r: FeeReceipt): string {
  const what =
    r.kind === 'tournament'
      ? 'Tournament Fee'
      : r.hand_number
        ? `Hand #${r.hand_number}`
        : 'Cash Hand';
  return [what, r.club_name, when(r.at), STATUS[r.status]].filter(Boolean).join(' · ');
}

export default function FeeReceiptsPanel({
  scope,
  clubId,
}: {
  scope: StatsScope;
  clubId: StatsClubId;
}) {
  const [page, setPage] = useState<FeeReceiptPage>({ receipts: [], more: false });
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  /** Only the newest request may answer: a club switch must not show the last club's fees. */
  const request = useRef(0);

  const load = useCallback(
    async (after: FeeReceipt | null) => {
      const mine = ++request.current;
      setState('loading');
      const read = await FeeReceiptService.getMine(scope, clubId, after);
      if (mine !== request.current) return;
      if (!read) {
        setState('failed');
        return;
      }
      setPage((was) => ({
        receipts: after ? [...was.receipts, ...read.receipts] : read.receipts,
        more: read.more,
      }));
      setState('ready');
    },
    [scope, clubId]
  );

  useEffect(() => {
    setPage({ receipts: [], more: false });
    void load(null);
    return () => {
      request.current += 1;
    };
  }, [load]);

  const last = page.receipts[page.receipts.length - 1] ?? null;
  // The tab already says when nothing was raked.
  if (state === 'ready' && page.receipts.length === 0) return null;
  return (
    <section className="stats-workbench-surface fee-receipts" aria-label="Fee Receipts">
      <h3>Fee Receipts</h3>
      {page.receipts.length > 0 && (
        <ul className="fee-receipts__list">
          {page.receipts.map((r) => (
            <li key={`${r.kind}:${r.id}`}>
              <span className="fee-receipts__game">{r.game_name || 'Closed Table'}</span>
              <span className="fee-receipts__amount">{money.format(r.amount)}</span>
              <span className="fee-receipts__detail">{detail(r)}</span>
            </li>
          ))}
        </ul>
      )}
      {state === 'loading' && (
        <div className="stats-section-loading" role="status">
          Loading Fees...
        </div>
      )}
      {state === 'failed' && (
        <div className="fee-receipts__failed" role="alert">
          <span>Couldn't Load Your Fees</span>
          <button type="button" className="empty-cta" onClick={() => void load(last)}>
            Try Again
          </button>
        </div>
      )}
      {state === 'ready' && page.more && (
        <button
          type="button"
          className="empty-cta fee-receipts__more"
          onClick={() => void load(last)}
        >
          Show More
        </button>
      )}
    </section>
  );
}

import { useEffect, useState } from 'react';
import { readPromoResults, readRecentPayouts } from '../../lib/clubPromoReady';
import {
  isDepositKind,
  promoChips,
  type DepositorCount,
  type PromoResult,
  type RecentPayout,
} from '../../lib/promoCampaigns';
import './ClubPromotions.css';

interface PanelProps {
  clubId: string;
  round: number;
  onRead: (unread: boolean) => void;
}

/** Reads one door each round. A failed read keeps the last answer and says so. */
function usePanel<T>(read: (clubId: string) => Promise<T>, { clubId, round, onRead }: PanelProps) {
  const [view, setView] = useState<T | null>(null);
  useEffect(() => {
    let current = true;
    read(clubId).then(
      (answer) => {
        if (!current) return;
        onRead(false);
        setView(answer);
      },
      () => current && onRead(true)
    );
    return () => {
      current = false;
    };
  }, [clubId, onRead, read, round]);
  return [view, setView] as const;
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export { DepositRequestsPanel } from './DepositRequestsPanel';

const share = (c: DepositorCount) =>
  c.players > 0 ? `${Math.round((c.depositors / c.players) * 100)}%` : '0%';

/** WHAT EACH PROMO DID, not how often it was tapped. */
export function PromoResultsPanel(props: PanelProps) {
  const [view] = usePanel<PromoResult[] | null>(readPromoResults, props);
  if (!view) return null;
  return (
    <section className="arena-case arena-ops-case club-offers-owner" aria-label="Promo Results">
      <h2 className="arena-section-title">
        Promo Results <small>Owner Only</small>
      </h2>
      {view.length === 0 && <p>Launch A Promo And Its Results Show Here.</p>}
      {view.map((r) => (
        <article key={r.id} className="promo-result">
          <h3>{r.title}</h3>
          <dl>
            {(
              [
                ['Shown', r.shown.players],
                ['Opened', r.opened],
                ...(r.kind === 'spotlight'
                  ? []
                  : [
                      [isDepositKind(r.kind) ? 'Asked' : 'Tried', r.started],
                      ['Players Paid', r.claimed],
                      ['Chips Paid', r.chipsPaid],
                      ['Chips Deposited After', r.shown.chipsDeposited],
                    ]),
              ] as [string, number][]
            ).map(([label, value]) => (
              <div className="arena-meter" key={label}>
                <dt>{label}</dt>
                <dd>{promoChips(value)}</dd>
              </div>
            ))}
          </dl>
          {r.heldOut.players > 0 && (
            <p>
              {share(r.shown)} Of The {promoChips(r.shown.players)} Shown It Deposited.{' '}
              {share(r.heldOut)} Of The {promoChips(r.heldOut.players)} Held Out Deposited Anyway.
            </p>
          )}
        </article>
      ))}
    </section>
  );
}

const nothing = () => undefined;
/** What the club's promos paid lately. The server never names a player, and
 *  answers nothing until three have been paid. */
export function RecentPayouts({ clubId, round }: { clubId: string; round: number }) {
  const [view] = usePanel<RecentPayout[]>(readRecentPayouts, { clubId, round, onRead: nothing });
  if (!view?.length) return null;
  return (
    <section
      className="arena-case arena-ops-case club-offers-owner promo-engine"
      aria-label="Recently Paid By Promos"
    >
      <h2 className="arena-section-title">Recently Paid</h2>
      <ul className="promo-engine__list">
        {view.map((p) => (
          <li key={p.paidAt + p.title}>
            <span>
              <b className="promo-card__live">{promoChips(p.amount)} Promo Chips</b>
              <small>
                {p.title} · {day(p.paidAt)}
              </small>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

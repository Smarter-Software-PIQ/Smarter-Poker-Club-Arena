/**
 * Who deposits (Dan 2026-12-25). One fee figure for everybody hid that 46
 * depositors paid nearly all of it, so they stand apart from free players here.
 */
import type {
  PromoRoiBucketKey,
  PromoWhoDeposits,
} from '../../services/PromoOperatorAnalyticsService';
import { formatWalletChips } from '../../utils/format';
import './OperatorPromoHealthCard.css';

const players = (n: number) => `${n} ${n === 1 ? 'Player' : 'Players'}`;

export default function PromoWhoDepositsPanel({
  figures,
  labels,
  onInspect,
}: {
  figures: PromoWhoDeposits;
  labels: Readonly<Record<PromoRoiBucketKey, string>>;
  onInspect: (clubId: string, userId: string) => void;
}) {
  const { depositors, freePlayers, firstPromos, sharedBrowsers } = figures;
  return (
    <div data-testid="promo-who-deposits">
      <h4>Depositors And Free Players</h4>
      <div className="promo-health__meters">
        <div className="arena-meter" data-testid="promo-who-depositors">
          <span className="promo-health__label">Depositors</span>
          <strong data-tone="live">{formatWalletChips(depositors.fees)} In Fees</strong>
          <small>
            {players(depositors.players)}, Given {formatWalletChips(depositors.given)}
          </small>
        </div>
        <div className="arena-meter" data-testid="promo-who-free">
          <span className="promo-health__label">Free Players</span>
          <strong>{formatWalletChips(freePlayers.fees)} In Fees</strong>
          <small>
            {players(freePlayers.players)}, Given {formatWalletChips(freePlayers.given)}
          </small>
          {freePlayers.neverPlayed > 0 && (
            <small>{freePlayers.neverPlayed} Never Played A Hand</small>
          )}
        </div>
      </div>
      {firstPromos.length > 0 && (
        <>
          <h4>Which Promo Brings Depositors</h4>
          <p>By The First Promo Each New Player Got.</p>
          {firstPromos.map((row) => (
            <div
              key={row.bucket}
              className="arena-ledger-row promo-health__row"
              data-testid={`promo-first-${row.bucket}`}
            >
              <span>
                <strong>{labels[row.bucket]}</strong>
                <small>{players(row.players)}</small>
              </span>
              <span className="promo-health__figure">
                <strong>
                  {row.depositors} {row.depositors === 1 ? 'Depositor' : 'Depositors'}
                </strong>
                {row.players > 0 && (
                  <small>{Math.round((row.depositors / row.players) * 100)}% Of Them</small>
                )}
              </span>
            </div>
          ))}
        </>
      )}
      {sharedBrowsers.length > 0 && (
        <>
          <h4>Accounts That Share A Browser</h4>
          <p>Worth A Look, Not Proof. People In One Home Can Share A Phone Or Computer.</p>
          {sharedBrowsers.map((group) => (
            <div
              key={group.players.map((p) => p.userId).join()}
              className="arena-ledger-row promo-health__row"
              data-testid="promo-shared-browser"
            >
              <span className="promo-health__names">
                {group.players.map((p) =>
                  p.clubId ? (
                    <button
                      key={p.userId}
                      type="button"
                      onClick={() => onInspect(p.clubId as string, p.userId)}
                    >
                      {p.name}
                    </button>
                  ) : (
                    <strong key={p.userId}>{p.name}</strong>
                  )
                )}
              </span>
              <span className="promo-health__figure">
                <strong>{formatWalletChips(group.given)} Chips</strong>
                <small>Promo Chips Given To Them</small>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

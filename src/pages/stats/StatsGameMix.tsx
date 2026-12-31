import { compactChips, cutFixed } from '../../utils/format';
import { enumToTitleCase } from '../../utils/titleCase';
import { NOT_YET_MEASURED } from './format';
import type { FullStats, HandEvidenceFilter } from './types';

export default function StatsGameMix({
  full,
  printing,
  openHandEvidence,
  onMoreFigures,
}: {
  full: FullStats;
  printing: boolean;
  openHandEvidence: (filter?: HandEvidenceFilter) => void;
  onMoreFigures?: () => void;
}) {
  const total = full.variants.reduce((sum, v) => sum + v.hands, 0);
  return (
    <>
      {full.variants.length > 0 && (
        <section className="stats-mix" aria-label="Performance By Game">
          <h2>
            Game Mix<small>BB/100 Hands</small>
          </h2>
          {full.variants.map((v) => {
            const key = v.variant.toUpperCase();
            const style = key.includes('PLO5')
              ? 'fountains'
              : key.includes('PLO')
                ? 'lounge'
                : 'strip';
            return (
              <button
                type="button"
                key={v.variant}
                data-scene={style}
                onClick={() => openHandEvidence({ variant: v.variant })}
                aria-label={`Review ${enumToTitleCase(v.variant)} Hands`}
              >
                <strong>{enumToTitleCase(v.variant)}</strong>
                <span>
                  <i aria-hidden="true" />
                  <span>
                    {v.hands.toLocaleString()} Hands
                    {total > 0 ? ' · ' + Number(cutFixed((100 * v.hands) / total, 1)) + '%' : ''}
                  </span>
                  <b data-loss={v.bb100 < 0}>
                    {v.hands ? (v.bb100 > 0 ? '+' : '') + cutFixed(v.bb100, 1) : NOT_YET_MEASURED}
                  </b>
                </span>
              </button>
            );
          })}
          <div className="arena-switch stats-quick">
            {full.stakes.length > 1 && (
              <button
                type="button"
                onClick={() => document.getElementById('stats-stakes')?.focus()}
              >
                Stake Ledger
              </button>
            )}
            {onMoreFigures && (
              <button type="button" onClick={onMoreFigures}>
                More Figures
              </button>
            )}
          </div>
          <details open={printing}>
            <summary>Game Results</summary>
            {full.variants.map((v) => (
              <div className="arena-ledger-row" key={v.variant}>
                <b>{enumToTitleCase(v.variant)}</b> · {v.hands_won.toLocaleString()} Won · Profit{' '}
                {compactChips(v.profit)}
              </div>
            ))}
          </details>
        </section>
      )}
      <div className="stats-ledger-grid">
        {/* Per-stake breakdown: which game size is actually carrying (or
            bleeding) the results, instead of one blended number. */}
        {full.stakes.length > 1 && (
          <div
            className="variant-table stats-workbench-surface"
            role="region"
            aria-label="Performance By Stake"
          >
            <h3 id="stats-stakes" tabIndex={-1} className="variant-title">
              Stake Ledger
            </h3>
            <div className="variant-row variant-head">
              <span>Stake</span>
              <span>Hands</span>
              <span>Won</span>
              <span>Profit</span>
              <span>BB/100 Hands</span>
            </div>
            {full.stakes.map((st) => (
              <button
                type="button"
                className="variant-row stats-evidence-row"
                key={`stake-${st.big_blind}`}
                onClick={() => openHandEvidence({ bigBlind: st.big_blind })}
                aria-label={`Review Hands At ${compactChips(st.big_blind)} Big Blind`}
              >
                <span className="variant-name">{compactChips(st.big_blind)} BB</span>
                <span>{st.hands.toLocaleString()}</span>
                <span>{st.hands_won.toLocaleString()}</span>
                <span className={st.profit >= 0 ? 'positive' : 'negative'}>
                  {st.profit >= 0 ? '+' : ''}
                  {compactChips(st.profit)}
                </span>
                <span className={st.bb100 >= 0 ? 'positive' : 'negative'}>
                  {cutFixed(st.bb100, 1)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

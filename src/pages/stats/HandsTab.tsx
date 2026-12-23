/**
 * The Hands tab of the Player Stats page (Stats Page Programme phase 2).
 *
 * One lazy chunk per tab. The page keeps the data, the range, the realtime
 * subscription and the header; this file is the markup that used to sit
 * inline in PlayerStatsPage.tsx under `showTab('hands')`, moved verbatim so
 * that a visitor to the default tab downloads only the default tab. The
 * conditions that gate the tab (`showTab`, `hasData`, `isOwnProfile`) stay in
 * the page, where `printing` can override them for the dossier.
 */
import './StatsReadouts.css';
import PanelBoundary from '../../components/stats/PanelBoundary';
import { CHIP_STATS, type StatsClubId, type StatsScope } from '../../services/statsScope';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const HoleCardHeatmap = lazyWithRetry(() => import('../../components/stats/HoleCardHeatmap'));

export interface HandsTabProps {
  /** The asset the page reads: chips, or Diamonds in the Diamond Arena. */
  onReviewHands?: () => void;
  scope?: StatsScope;
  clubId?: StatsClubId;
  panelResetKey: string;
  targetUserId: string | undefined;
  windowDays: number | null;
}

export default function HandsTab({
  onReviewHands,
  scope = CHIP_STATS,
  clubId = null,
  panelResetKey,
  targetUserId,
  windowDays,
}: HandsTabProps) {
  return (
    <div className="stats-workbench stats-readouts">
      {onReviewHands && (
        <section className="arena-case stats-history">
          <h2>Hand History</h2>
          <div className="arena-switch">
            <button type="button" onClick={() => onReviewHands()}>
              Review Hands
            </button>
          </div>
        </section>
      )}
      <PanelBoundary name="Starting Hands" resetKey={panelResetKey}>
        <HoleCardHeatmap userId={targetUserId} days={windowDays} scope={scope} clubId={clubId} />
      </PanelBoundary>
    </div>
  );
}

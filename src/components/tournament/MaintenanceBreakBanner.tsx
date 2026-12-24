/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  MaintenanceBreakBanner — proactive top-of-page entry freeze countdown strip
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Mounted at the top of tournament and Lightning entry doors so a player sees
 * immediately that a maintenance break is active and watches the live M:SS
 * countdown before clicking Enter.
 *
 * Copy rules (CLAUDE.md 5.7 / 10.7): Title Case, no em dashes, no clock times.
 */

import { useEntryFreeze } from '../../hooks/useEntryFreeze';
import { formatClock } from '../../utils/entryFreeze';
import './MaintenanceBreakBanner.css';

export function MaintenanceBreakBanner() {
  const { freeze, secondsLeft } = useEntryFreeze();

  if (!freeze.frozen) return null;

  const countdown = secondsLeft !== null ? formatClock(secondsLeft) : null;

  return (
    <div
      className="entry-maint-banner"
      role="status"
      aria-live="polite"
      data-testid="tournament-maintenance-break-banner"
    >
      <span className="entry-maint-banner__dot" aria-hidden="true" />
      <span className="entry-maint-banner__title">Maintenance Break Active</span>
      <span
        className="entry-maint-banner__timer"
        data-testid="tournament-maintenance-break-banner-timer"
      >
        {countdown ? `Opens In ${countdown}` : 'Opening Shortly'}
      </span>
    </div>
  );
}

export default MaintenanceBreakBanner;

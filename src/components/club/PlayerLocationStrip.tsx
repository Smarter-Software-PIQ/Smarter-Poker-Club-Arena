import type { MemberLocation } from '../../lib/memberLocation';
import {
  PAGE_NOT_REPORTED,
  idleLabel,
  isIdle,
  locationLine,
  watchedTable,
} from '../../lib/rosterLiveView';

/**
 * Where an online member is (Dan, 2026-12-31): the table strip's own glass
 * with a live lamp, on Player Management and the Agent Desk alike. A member
 * watching a table the database named gets a button that opens that table to
 * watch; everyone else gets a plain strip. An idle member's lamp goes steel
 * and the small label says for how long. With no location at all (an online
 * member whose client has never said a page, src/lib/rosterLiveView.ts
 * pageNotReported) the same strip says so under a steel lamp.
 */
export function PlayerLocationStrip({
  location,
  onWatch,
}: {
  /** Absent for an online member with no page on record. */
  location?: MemberLocation;
  /** Opens the watched table; without it a watcher's strip stays plain. */
  onWatch?: () => void;
}) {
  if (!location) {
    return (
      <span
        className="member-location"
        data-idle
        data-unreported=""
        aria-label={`Currently Viewing ${PAGE_NOT_REPORTED}`}
      >
        <small>Currently Viewing</small>
        <strong>{PAGE_NOT_REPORTED}</strong>
      </span>
    );
  }
  const line = locationLine(location);
  const idle = isIdle(location);
  const eyebrow = idle ? idleLabel(location.idleSeconds) : 'Currently Viewing';
  const body = (
    <>
      <small>{eyebrow}</small>
      <strong>{line}</strong>
    </>
  );
  if (onWatch && watchedTable(location)) {
    return (
      <button
        type="button"
        className="member-location member-location--watch"
        data-idle={idle || undefined}
        aria-label={`Watch Table, ${line}`}
        title="Watch Table"
        onClick={(event) => {
          event.stopPropagation();
          onWatch();
        }}
      >
        {body}
      </button>
    );
  }
  return (
    <span
      className="member-location"
      data-idle={idle || undefined}
      aria-label={`${eyebrow} ${line}`}
    >
      {body}
    </span>
  );
}

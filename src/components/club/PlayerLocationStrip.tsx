import type { MemberLocation } from '../../lib/memberLocation';
import { idleLabel, isIdle, locationLine, watchedTable } from '../../lib/rosterLiveView';

/**
 * Where an online member is (Dan, 2026-12-31): the table strip's own glass
 * with a live lamp, on Player Management and the Agent Desk alike. A member
 * watching a table the database named gets a button that opens that table to
 * watch; everyone else gets a plain strip. An idle member's lamp goes steel
 * and the small label says for how long.
 */
export function PlayerLocationStrip({
  location,
  onWatch,
}: {
  location: MemberLocation;
  /** Opens the watched table; without it a watcher's strip stays plain. */
  onWatch?: () => void;
}) {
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

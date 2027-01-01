import { ATTENTION_LABEL, ATTENTION_TONE, type AttentionFlag } from '../../lib/rosterAttention';
import {
  LIVE_FILTERS,
  LIVE_FILTER_LABEL,
  type CashRollup,
  type LiveFilter,
  resultTone,
} from '../../lib/rosterLiveView';

/**
 * The live extras a player card carries above its table strips, and the four
 * live keys above a player list (2026-12-31). One set of markup for Player
 * Management and the Agent Desk (2027-01-01): both pages print these, so a
 * tag, a roll-up or a key reads and looks the same on each. Dress:
 * PlayerCards.css. Nothing here reads, writes or notifies.
 */

const chipFigure = (value: number): string =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signedChipFigure = (value: number): string =>
  (value > 0 ? '+' : value < 0 ? '-' : '') + chipFigure(Math.abs(value));

/** The card's Needs Attention tags (src/lib/rosterAttention.ts). */
export function PlayerAttentionTags({ flags }: { flags: readonly AttentionFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <span className="member-flags">
      {flags.map((flag) => (
        <i key={flag} className="player-tag" data-tone={ATTENTION_TONE[flag]}>
          {ATTENTION_LABEL[flag]}
        </i>
      ))}
    </span>
  );
}

/** One line for a member on two or more cash tables. */
export function PlayerCashRollup({ rollup }: { rollup: CashRollup }) {
  return (
    <span
      className="member-rollup"
      aria-label={`${rollup.tables.toLocaleString()} Cash Tables, Total Stack ${chipFigure(rollup.stack)}, Total In For ${chipFigure(rollup.inFor)}, Total Result ${signedChipFigure(rollup.result)}`}
    >
      <span>
        <small>Tables</small>
        {rollup.tables.toLocaleString()}
      </span>
      <span>
        <small>Total Stack</small>
        {chipFigure(rollup.stack)}
      </span>
      <span>
        <small>Total In For</small>
        {chipFigure(rollup.inFor)}
      </span>
      <span data-tone={resultTone(rollup.result)}>
        <small>Total Result</small>
        {signedChipFigure(rollup.result)}
      </span>
    </span>
  );
}

/**
 * The four live keys with their counts: At Cash, In Tournaments, Browsing,
 * Needs Attention. A key with nobody behind it is off unless it is the one
 * pressed; a second tap on the pressed key clears it.
 */
export function PlayerLiveKeys({
  counts,
  active,
  onToggle,
  disabled = false,
}: {
  counts: Record<LiveFilter, number>;
  active: LiveFilter | null;
  onToggle: (next: LiveFilter | null) => void;
  disabled?: boolean;
}) {
  return (
    <div className="arena-switch members-live-keys" role="group" aria-label="Live Views">
      {LIVE_FILTERS.map((value) => (
        <button
          key={value}
          type="button"
          data-live-key={value}
          data-flagged={value === 'attention' && counts.attention > 0 ? '' : undefined}
          disabled={disabled || (counts[value] === 0 && active !== value)}
          aria-pressed={active === value}
          aria-label={`${LIVE_FILTER_LABEL[value]}, ${counts[value].toLocaleString()}`}
          onClick={() => onToggle(active === value ? null : value)}
        >
          <b>{counts[value].toLocaleString()}</b>
          <span>{LIVE_FILTER_LABEL[value]}</span>
        </button>
      ))}
    </div>
  );
}

/** Whose Activity Trail a Trail key opens. */
export interface TrailSubject {
  userId: string;
  name: string;
  /** Online now: the newest row of the trail reads Here Now. */
  online: boolean;
}

/**
 * The Trail key (2027-01-01): opens where a member has been in the last 24
 * hours. It sits beside a location strip, or (`inline`) after a Seen line
 * that names a last page. Never printed for a club that hides locations.
 */
export function PlayerTrailKey({
  name,
  onOpen,
  inline = false,
}: {
  name: string;
  onOpen: () => void;
  inline?: boolean;
}) {
  return (
    <button
      type="button"
      className={`member-trail-key${inline ? ' member-trail-key--inline' : ''}`}
      aria-label={`Activity Trail, ${name}`}
      aria-haspopup="dialog"
      title="Activity Trail"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      Trail
    </button>
  );
}

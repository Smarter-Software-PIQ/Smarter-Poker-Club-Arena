import { tournamentEntryWindowOpen, type TournamentEntryWindowRow } from './tournamentEntryWindow';

export interface FreerollRow extends TournamentEntryWindowRow {
  id: string;
  name: string;
  buy_in_amount: number;
  buy_in_fee: number;
  current_players: number;
  max_players: number | null;
  is_private?: boolean | null;
  is_vip_only?: boolean | null;
  start_time?: string | null;
  prize_pool?: number | null;
  guaranteed_prize?: number | null;
}

const chips = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Under way by its own status: a clock that passed has started nothing. */
const PLAYING = new Set(['RUNNING', 'LATE_REG', 'LATE_REGISTRATION']);

/** When it starts, what it pays and how many are in. */
export function freerollLine(t: FreerollRow, now = Date.now()): string {
  const start = t.start_time ? new Date(t.start_time) : null;
  const prize = Math.max(Number(t.prize_pool) || 0, Number(t.guaranteed_prize) || 0);
  const entered = Number(t.current_players) || 0;
  return [
    t.is_vip_only ? 'VIP Only' : null,
    PLAYING.has(String(t.status).toUpperCase())
      ? 'Running Now, Entry Open'
      : start && Number.isFinite(start.getTime())
        ? start.getTime() <= now
          ? 'Starting Soon'
          : `Starts ${start.toLocaleString('en-US', {
              weekday: 'short',
              ...(start.getTime() - now > 6 * 86_400_000 && { month: 'short', day: 'numeric' }),
              hour: 'numeric',
              minute: '2-digit',
            })}`
        : 'Start Time To Be Announced',
    prize > 0 ? `${chips(prize)} Chip Prize Pool` : null,
    `${chips(entered)} ${entered === 1 ? 'Player' : 'Players'} Entered`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function openFreeroll(t: FreerollRow) {
  return (
    !t.is_private &&
    t.buy_in_amount === 0 &&
    t.buy_in_fee === 0 &&
    (!t.max_players || t.current_players < t.max_players) &&
    (['ANNOUNCED', 'REGISTERING', 'STARTING_SOON'].includes(String(t.status).toUpperCase()) ||
      tournamentEntryWindowOpen(t, Date.now()))
  );
}

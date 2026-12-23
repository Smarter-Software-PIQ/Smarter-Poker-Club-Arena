/**
 * A MOVED SEAT CHANGES TABLES ONCE (2026-12-22).
 *
 * TheRake: "When it moves me to a new table the table flashes four or five
 * times before it shows up on my screen and there is a delay." The tab was
 * re-pointed the instant a move was heard, so the old felt was thrown away
 * before the new one had anything to draw, and the player watched it load:
 * six empty chairs, nine players, nine empty chairs, nine players again, then
 * the masthead.
 *
 * The felt being left now stays on screen while its replacement is prepared
 * (MultiTablePage `leavingFelt`), and the two are exchanged in one commit.
 * Prepared means everything the first paint shows is in memory: the engine's
 * state on the socket the new page adopts, the roster, the table's row and the
 * portraits. Nothing here seats, moves or acts for anybody.
 */
import { supabase } from '../lib/supabase';
import { carryTableScene } from '../lib/tableSceneMemory';
import { rememberTableIsTournament, rememberTableTournamentId } from '../lib/tableKindMemory';
import { formatGameTitle } from '../utils/formatGameTitle';
import { getAvatarWithFallback } from '../utils/avatarGenerator';
import { SEAT_AVATAR_PX, SEAT_AVATAR_PX_HERO } from '../components/table/seatAvatarSize';
import { cachedAuthUserId } from '../lib/cachedIdentity';
import { reportError } from '../utils/errorReporter';
import {
  peekWarmSeats,
  peekWarmTableState,
  waitForWarmTableState,
  warmSeatsPromise,
  warmTable,
} from './tableWarmup';

/**
 * The longest the old felt is held. Past it the new table is shown with
 * whatever has arrived: a player is never kept from a table that is dealing.
 */
export const SEAT_MOVE_HOLD_MAX_MS = 2_000;
/** Portraits may use what is left of the hold, up to this. */
const PORTRAIT_WAIT_MS = 400;

const figure = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : String(v ?? '?');
};

async function readScene(fromId: string, toId: string): Promise<void> {
  const { data, error } = await supabase
    .from('tables')
    .select(
      'id, name, game_variant, game_type, max_players, small_blind, big_blind, stakes, tournament_id, cluster_id'
    )
    .eq('id', toId)
    .maybeSingle();
  if (error) {
    // The new page reads the row itself; only its first paint is poorer.
    reportError(error, 'seatMoveHandover.tableRow', { toId });
    return;
  }
  if (!data) return;
  const isTournament = data.game_type === 'tournament' || !!data.tournament_id;
  rememberTableIsTournament(toId, isTournament);
  if (data.tournament_id) rememberTableTournamentId(toId, data.tournament_id);
  const pair =
    data.small_blind != null && data.big_blind != null
      ? `${figure(data.small_blind)}/${figure(data.big_blind)}`
      : undefined;
  carryTableScene(fromId, toId, {
    tournamentId: data.tournament_id ?? undefined,
    clusterId: data.cluster_id ?? undefined,
    tableName: formatGameTitle(data.name) || undefined,
    gameType: data.game_variant || data.game_type || undefined,
    maxPlayers: data.max_players ?? undefined,
    // A tournament's `stakes` is frozen at level one; its blinds are not.
    blinds: isTournament || !data.stakes?.includes('/') ? pair : data.stakes,
  });
}

/** Fetch and decode the portraits the new felt draws, so none blinks in. */
async function readyPortraits(tableId: string): Promise<void> {
  if (typeof Image === 'undefined') return;
  const urls = new Set<string>();
  const heroId = cachedAuthUserId();
  const add = (id: string, avatar?: string | null, name?: string) =>
    urls.add(
      getAvatarWithFallback(
        avatar || null,
        id,
        name ?? '',
        id === heroId ? SEAT_AVATAR_PX_HERO : SEAT_AVATAR_PX
      )
    );
  const live = peekWarmTableState(tableId)?.players as
    | { user_id?: string; username?: string; avatar_url?: string }[]
    | undefined;
  for (const p of live ?? []) if (p.user_id) add(p.user_id, p.avatar_url, p.username);
  if (!live)
    for (const s of peekWarmSeats(tableId) ?? []) {
      const profile = (s as { profiles?: { avatar_url?: string; username?: string } }).profiles;
      add(s.user_id, profile?.avatar_url, profile?.username);
    }
  await Promise.race([
    Promise.allSettled(
      [...urls].map((src) => {
        const img = new Image();
        img.src = src;
        return img.decode();
      })
    ),
    new Promise((done) => setTimeout(done, PORTRAIT_WAIT_MS)),
  ]);
}

/**
 * Resolve when the destination can be drawn whole, or at the deadline. Never
 * rejects: a failed read is the new page's own to report and retry.
 */
export async function prepareSeatMove(
  fromId: string,
  toId: string,
  signal: AbortSignal,
  maxMs = SEAT_MOVE_HOLD_MAX_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((done) => {
    timer = setTimeout(done, maxMs);
    signal.addEventListener('abort', () => done(), { once: true });
  });
  // First, and with the slot it replaces: four open tables hold all four.
  warmTable(toId, { replacingTableId: fromId });
  // The engine's state seats everybody. Only without it (a refused or silent
  // socket) is the roster read worth waiting for.
  const players = waitForWarmTableState(toId, signal).catch(() => warmSeatsPromise(toId));
  const ready = Promise.allSettled([players, readScene(fromId, toId)])
    .then(() => readyPortraits(toId))
    .catch(() => undefined);
  try {
    await Promise.race([ready, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

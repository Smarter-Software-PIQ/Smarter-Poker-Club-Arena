/**
 * THE FIRST GUESS ABOUT A STRANGER IS HOW PEOPLE PLAY (PLO lead-26 worker pooled42, 2026-12-25). Three options, each default
 * OFF, no decision in two:
 *   holdemCashOpponentAveragesComeFromPeople        No Limit Hold'em cash, Lightning included, AFTER THE FLOP ONLY
 *   holdemTournamentOpponentAveragesComeFromPeople  No Limit Hold'em tournaments
 *   omahaOpponentAveragesComeFromPeople             PLO4 and PLO5
 * Hold'em cash before the flop is the owner's: with the first option on, a preflop decision reads what it reads today.
 * Root cause: docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md.
 *
 * OWNER, 2026-11-26: "the stats need to be used against human players, not horses". The averages a decision reads about a
 * player it does not know (OPPONENT_EXPLOIT_ENVELOPE) were measured on 1,000 Horses and no person.
 *
 * ON, for the length of one decision, exploitEnvelopeFor returns the same cell with its eight MEANS replaced by people's:
 * per game (NLH, PLO4, PLO5), cash or tournament, and table size. Every reader of the envelope takes them, so a price, a
 * shrunken rate and an above-or-below-average test all start from the same people. Every opponent alike: nothing here
 * knows, or can ask, who a player is.
 *
 * WHAT DOES NOT MOVE. The cell's edges (lo, hi) STAY MEASURED ON HORSES (ruling of lead-26, 2026-12-25): they are not
 * averages but the fixed lines past which a read acts, and people's own spread is so wide that almost nobody could be read
 * as a maniac against it. Neither does the presumed-aggressor rule: the owner defined it against the average Horse, and it reads
 * presumptionEnvelopeFor. PLO6 and every other game have no people cells here and are unchanged.
 *
 * THE CELLS (scripts/opponent-people-averages-fit.ts): people only, no person above a fifth of a cell, a fold the clock
 * made counted for nobody. A thin cell carries a broader people cell, never a Horse's. Omaha tournaments have no cells
 * of their own and read their game's.
 *
 * Pure: no clock, no random draw, no I/O after load.
 */
import holdem from './HorseOpponentPeopleAveragesHoldem.json' with { type: 'json' };
import omaha from './HorseOpponentPeopleAveragesOmaha.json' with { type: 'json' };

export type PeopleAveragesGame = 'nlh' | 'plo4' | 'plo5';
export type PeopleAveragesFormat = 'cash' | 'tournament';
export interface PeopleAveragesMode {
  readonly on: boolean;
  readonly format: PeopleAveragesFormat;
  /** Whose option is on: the receipts are named by it. Empty when none is. */
  readonly game: '' | 'holdem_cash' | 'holdem_tournament' | 'omaha';
}
const mode = (format: PeopleAveragesFormat, game: PeopleAveragesMode['game']): PeopleAveragesMode =>
  Object.freeze({ on: game !== '', format, game });
export const PEOPLE_AVERAGES_OFF: PeopleAveragesMode = mode('cash', '');
const HOLDEM_CASH = mode('cash', 'holdem_cash');
const HOLDEM_TOURNAMENT = mode('tournament', 'holdem_tournament');
const OMAHA = mode('cash', 'omaha');
export const PEOPLE_AVERAGES_VERSION = `${holdem.version}+edges-kept` as const;

const CELLS: Readonly<Record<string, { readonly mean: number }>> = {
  ...holdem.cells,
  ...omaha.cells,
};
let current: PeopleAveragesMode = PEOPLE_AVERAGES_OFF;
let onRead: (() => void) | null = null;

/** The three options as a decision holds them. */
export interface PeopleAveragesWanted {
  readonly holdemCashOpponentAveragesComeFromPeople?: unknown;
  readonly holdemTournamentOpponentAveragesComeFromPeople?: unknown;
  readonly omahaOpponentAveragesComeFromPeople?: unknown;
}
/** The mode of a decision: off unless the option of its game is exactly true, and in Hold'em cash before the flop. */
export function peopleAveragesModeOf(
  opts: PeopleAveragesWanted,
  gs: {
    gameVariant?: unknown;
    gameMode?: unknown;
    tournament?: unknown;
    stage?: unknown;
  } | null
): PeopleAveragesMode {
  const game = String(gs?.gameVariant ?? '').toLowerCase();
  if (game === 'plo4' || game === 'plo5')
    return opts.omahaOpponentAveragesComeFromPeople === true ? OMAHA : PEOPLE_AVERAGES_OFF;
  if (game !== 'nlh') return PEOPLE_AVERAGES_OFF;
  if (gs?.gameMode === 'tournament' || gs?.tournament)
    return opts.holdemTournamentOpponentAveragesComeFromPeople === true
      ? HOLDEM_TOURNAMENT
      : PEOPLE_AVERAGES_OFF;
  const afterTheFlop = gs?.stage === 'flop' || gs?.stage === 'turn' || gs?.stage === 'river';
  return afterTheFlop && opts.holdemCashOpponentAveragesComeFromPeople === true
    ? HOLDEM_CASH
    : PEOPLE_AVERAGES_OFF;
}
/** Runs one decision in `now`; `read` is called when the decision first reads a people average. */
export function withPeopleAverages<T>(
  now: PeopleAveragesMode,
  fn: () => T,
  read: (() => void) | null = null
): T {
  const before = current;
  const readBefore = onRead;
  current = now;
  onRead = now.on ? read : null;
  try {
    return fn();
  } finally {
    current = before;
    onRead = readBefore;
  }
}
export function peopleAveragesNow(): PeopleAveragesMode {
  return current;
}

/** People's average of one statistic, or null where the game has no people cells. */
export function peopleAverageOf(
  game: string,
  format: PeopleAveragesFormat,
  size: string,
  stat: string
): number | null {
  const own = game === 'nlh' ? format : 'cash';
  return CELLS[`${game}:${own}:${size}:${stat}`]?.mean ?? null;
}

const made = new Map<string, unknown>();
/**
 * `today`'s cell with people's means, for the decision in flight; `today` itself when the option is off or the game has
 * no people cells. A game's cells are all there or none is: a cell with a hole keeps `today` whole.
 */
export function withPeopleMeans<C extends { mean: number }, E extends Record<string, C>>(
  today: E,
  game: string,
  size: string
): E {
  if (!current.on) return today;
  const key = `${game}:${current.format}:${size}`;
  let out = made.get(key) as E | undefined;
  if (out === undefined) {
    const means = Object.keys(today).map((s) => peopleAverageOf(game, current.format, size, s));
    out = means.some((m) => m === null)
      ? today
      : (Object.freeze(
          Object.fromEntries(
            Object.entries(today).map(([s, c], i) => [s, Object.freeze({ ...c, mean: means[i]! })])
          )
        ) as E);
    made.set(key, out);
  }
  if (out !== today && onRead) {
    const note = onRead;
    onRead = null;
    note();
  }
  return out;
}

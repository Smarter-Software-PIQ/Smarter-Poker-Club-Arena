import { deadButtonPositions, type LastBlindSeats } from './deadButton.js';
import { reportError } from '../services/errorReporter.js';

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TABLE BALANCER — MTT Table Balancing Optimizer
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Optimizes player distribution across tournament tables:
 * - Minimize max-min player count gap across tables
 * - Generate optimal move list with minimum total moves
 * - Respect seat-availability constraints
 * - Called by TournamentEngine after each elimination
 *
 * Ported from client: src/engine/TableBalancer.ts (239 lines)
 * Server adaptation: No masterBus — uses optional onEvent callback. Class export, not singleton.
 */

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface BalancerTable {
  tableId: string;
  playerCount: number;
  maxSeats: number;
  players: BalancerPlayer[];
  /**
   * B6: the current button (dealer) seat, when known. Lets the balancer move
   * the player who is big blind due next (standard tournament rule) instead of
   * the smallest stack. Omit / 0 to fall back to the stack-based heuristic.
   */
  buttonSeat?: number;
  /**
   * 2026-09-12: chairs this table's tournament roster still holds that have no
   * live seat row. An unrecorded bust keeps its `tournament_players` chair
   * until the elimination sweep records it, and `fn_move_tournament_player`
   * refuses a destination whose roster row is still `registered`/`playing`
   * there ('tournament move destination roster is occupied'). Measured on
   * event 05e104c7: 294 of 378 planned chairs were refused for exactly this
   * reason, and only 42 of 378 were genuinely free.
   *
   * Treated as occupied when a destination chair is chosen. The blind-cycle
   * arithmetic still runs off the live `players` ring alone, so a reserved
   * chair removes a candidate without distorting anybody's hops-to-big-blind.
   */
  reservedSeats?: number[];
  /**
   * 2026-12-22: the small and big blind seats of the last hand this table
   * dealt. The table deals by the dead-button rule (deadButton.ts), so a chair
   * is judged by the same function the deal uses, not by walking the button.
   */
  blindAnchors?: LastBlindSeats | null;
  /**
   * 2026-12-22: how long the hand in progress has run, null between hands,
   * undefined when unknown. Breaks a tie between equally full destinations:
   * the table whose next deal comes soonest takes the player.
   */
  handAgeMs?: number | null;
}

export interface BalancerPlayer {
  userId: string;
  stack: number;
  seat: number;
  /** 2026-12-22: moved here and not dealt a hand yet; moved again only last. */
  notDealtYet?: boolean;
}

export interface CalculateMovesOptions {
  /**
   * Source tables already parked between hands waiting for a tournament move.
   * When multiple tables tie on playerCount, preferring already-parked sources
   * avoids fencing a fresh mid-hand table while leaving an idle parked table
   * waiting (incident 1e532243).
   */
  parkedSourceIds?: ReadonlySet<string>;
  /**
   * Source tables already fenced to park at their next hand boundary.
   * Preferred over unfenced tables of identical playerCount, after parked ones.
   */
  fencedSourceIds?: ReadonlySet<string>;
}

export interface MoveInstruction {
  playerId: string;
  fromTableId: string;
  fromSeat: number;
  toTableId: string;
  toSeat: number;
  reason: string;
  /**
   * 2026-11-25: where the player sat in the source table's blind cycle when
   * the move was planned (see hopsToBigBlind), or null when that order was
   * unknown. Carried so that a chair taken by someone else between the plan
   * and the move can be re-chosen at the move by the same blind-position rule
   * (chooseOpenSeat) instead of by seat number.
   */
  sourceHops?: number | null;
}

/**
 * B2 2026-08-27: where a seat sits in the blind cycle.
 *
 * `hops` is the number of hands until the seat posts the big blind, counted
 * clockwise from the seat that is the big blind RIGHT NOW. hops = 1 means "big
 * blind on the very next hand" (no free hands); hops = n means "just posted it"
 * (a full orbit of free hands ahead). Smaller is sooner.
 */
export interface SeatChoice {
  seat: number;
  /** Hops-to-big-blind of the chosen seat, or null when the blind order is unknown. */
  hops: number | null;
  /** 2026-12-22: every free chair here would sit the next hand out. */
  waits?: boolean;
}

export interface BalanceScore {
  score: number; // 0 = perfect, higher = worse
  maxPlayers: number;
  minPlayers: number;
  gap: number;
  avgPlayers: number;
}

export type TableBalancerEventType = 'TABLE_BALANCE_EXECUTED';

export interface TableBalancerEvent {
  type: TableBalancerEventType;
  [key: string]: unknown;
}

// ═══════════════════════════════════════════════════════════════════════════════
// B6 — BIG-BLIND-DUE-NEXT MOVE ORDERING (pure, unit-tested)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Order a table's players by who should be moved FIRST under the standard
 * tournament rule: move the player who is big blind due next. Blinds progress
 * clockwise, so after the current hand the button advances to the current small
 * blind, and the big blind advances one occupied seat. The player who would
 * post the NEXT big blind (the occupied seat immediately clockwise after the
 * current big blind) has "waited longest" and is moved first; the player who
 * just posted the big blind is moved last (they'd otherwise pay twice).
 *
 * Returns null when the button seat is unknown/invalid or the table has fewer
 * than 3 players (no meaningful blind order — e.g. heads-up), signalling the
 * caller to fall back to its stack-based heuristic.
 */
export function orderPlayersForMove(
  players: BalancerPlayer[],
  buttonSeat: number | undefined
): BalancerPlayer[] | null {
  if (!buttonSeat || buttonSeat <= 0) return null;
  if (players.length < 3) return null;

  const bySeat = new Map(players.map((p) => [p.seat, p]));
  const occupied = players.map((p) => p.seat).sort((a, b) => a - b);
  if (!bySeat.has(buttonSeat)) return null; // button seat not occupied — bail

  // Clockwise occupied seats starting STRICTLY after `startSeat`, wrapping,
  // length === occupied.length (ends back at startSeat).
  const clockwiseAfter = (startSeat: number): number[] => {
    const idx = occupied.indexOf(startSeat);
    const n = occupied.length;
    const out: number[] = [];
    for (let i = 1; i <= n; i++) out.push(occupied[(idx + i) % n]);
    return out;
  };

  // Current SB = first occupied after button; current BB = the one after that.
  const afterButton = clockwiseAfter(buttonSeat); // [SB, BB, ...]
  const bbSeat = afterButton[1];

  // Move order = clockwise starting at the seat after the current BB. That seat
  // is "big blind due next"; the current BB lands last.
  const moveOrderSeats = clockwiseAfter(bbSeat);
  return moveOrderSeats.map((seat) => bySeat.get(seat)!).filter(Boolean);
}

// ═══════════════════════════════════════════════════════════════════════════════
// B2 — BLIND GEOMETRY (pure, unit-tested)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The seat that is the big blind on the hand just dealt, given the button.
 *
 * Blinds run clockwise over OCCUPIED seats: button -> small blind -> big blind.
 * Returns null when the order is not meaningful (button unknown, fewer than 3
 * occupied seats — heads-up inverts the button/blind relationship and a table
 * that small is the final table, not a balancing problem).
 *
 * A button seat that is no longer occupied is tolerated — the player on the
 * button busting is the single most common reason a rebalance is running at
 * all — by taking the next occupied seat clockwise as the effective button,
 * which is what the engine's own rotation does.
 */
export function currentBigBlindSeat(
  occupiedSeats: readonly number[],
  buttonSeat: number | undefined
): number | null {
  if (!buttonSeat || buttonSeat <= 0) return null;
  const seats = Array.from(new Set(occupiedSeats)).sort((a, b) => a - b);
  if (seats.length < 3) return null;

  let btnIdx = seats.indexOf(buttonSeat);
  if (btnIdx < 0) {
    // Button seat vacated: effective button is the next occupied seat clockwise.
    const next = seats.findIndex((s) => s > buttonSeat);
    btnIdx = next >= 0 ? next : 0;
    // That seat is the button for the NEXT hand, so it is one step ahead of the
    // button the blinds were posted against; step back one to keep the answer
    // "the big blind of the hand just dealt".
    btnIdx = (btnIdx - 1 + seats.length) % seats.length;
  }
  return seats[(btnIdx + 2) % seats.length];
}

/**
 * How many hands until `seat` posts the big blind, counting clockwise from
 * `bbSeat` (the current big blind) over `ringSeats` PLUS `seat` itself — a seat
 * that is about to be filled joins the rotation, so it has to be in the ring
 * for the count to be right.
 *
 * 1 = big blind on the next hand (no free hands). n = a full orbit away, which
 * is what an arrival gets when it drops into the seat the blinds have only just
 * passed. That is the "free orbit" this whole exercise exists to prevent.
 */
export function hopsToBigBlind(ringSeats: readonly number[], bbSeat: number, seat: number): number {
  const seats = Array.from(new Set([...ringSeats, seat])).sort((a, b) => a - b);
  const n = seats.length;
  const b = seats.indexOf(bbSeat);
  const s = seats.indexOf(seat);
  if (b < 0 || s < 0 || n === 0) return n;
  const d = (s - b + n) % n;
  // d === 0 means the candidate IS taking the current big blind's seat (it went
  // empty when that player busted). The blinds have already moved past it, so
  // that is the longest possible wait, not the shortest.
  return d === 0 ? n : d;
}

// ═══════════════════════════════════════════════════════════════════════════════
// TABLE BALANCER CLASS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * A table this short is broken as soon as its players physically fit
 * elsewhere (shouldBreakTable), and its players fill the fullest table with a
 * free chair rather than spreading (breakTable).
 */
export const SHORT_TABLE_PLAYERS = 3;

/**
 * WHEN A TABLE BREAKS (2026-12-10).
 *
 * 'fill' is the tournament room standard: a table breaks as soon as the whole
 * field fits on one fewer table, counting every chair. Production, December 9
 * Chicago day: paid 9-max MTT tables dealt 7.78 players a hand while more than
 * one table ran, against 8.33 had every overdue table broken, and 45% of the
 * hands dealt three or more seats short came while the field already fitted on
 * one fewer table. All of that slack was the one-spare-chair-per-survivor
 * reserve below, which held a 9-max field on N tables until it fitted on N - 1
 * tables of EIGHT.
 *
 * 'reserve_spare_seat' is that reserve (B1, 2026-08-27), kept exactly for the
 * events the owner has ruled are not to change: Free Buys, the Nightly 20K
 * schedule, the Sunday 200 Deep Stack and the satellites into it (see
 * server/src/tournament/tableBreakPolicy.ts). It is also the default, so a
 * caller that has not resolved the event never changes a protected event.
 */
export type TableBreakPolicy = 'fill' | 'reserve_spare_seat';

/** Every held registration consumes a chair, even after its live seat left. */
export function freeBreakSeats(table: BalancerTable): number {
  return Math.max(0, table.maxSeats - table.playerCount - (table.reservedSeats?.length ?? 0));
}

/**
 * A whole-table break requires one funded seat per active registration.
 * A bust removes the seat before the rebuy or elimination resolves. Parking
 * that source now would block its dealer for a manifest it cannot submit.
 * This is only a planning check. The database still verifies the exact roster.
 */
function readyBreakSource(table: BalancerTable): boolean {
  return (
    !table.reservedSeats?.length &&
    table.playerCount === table.players.length &&
    table.players.every((p) => Number.isFinite(p.stack) && p.stack > 0)
  );
}

/**
 * True when a player arriving in `seat` would sit out the next hand.
 *
 * Owner ruling 2026-11-11: a tournament arrival is dealt in at once unless the
 * button is about to land on that very chair, and then plays as soon as it has
 * passed. The engine reads that chair from deadButtonPositions
 * (ServerTableEngineBase.admitMovedSeats). The balancer used to work it out by
 * walking the button over occupied seats, which is a different rule whenever a
 * blind has just busted or an empty chair lies between the blinds, and so it
 * seated players exactly where the deal would hold them: 48 of 862 moves in
 * Nightly 35K on 2026-12-22. Same function, same answer.
 */
export function arrivalWaitsForButton(table: BalancerTable, seat: number): boolean {
  if (!table.blindAnchors) return false;
  const ring = [...table.players.map((p) => p.seat), seat];
  const next = deadButtonPositions(ring, table.blindAnchors);
  return next !== null && next.button === seat && next.button !== next.smallBlindSeat;
}

/** Larger is sooner: between hands first, then the longest running hand. */
function dealsSoonest(table: BalancerTable): number {
  if (table.handAgeMs === undefined) return -1;
  return table.handAgeMs === null ? Number.MAX_SAFE_INTEGER : table.handAgeMs;
}

/** Players who have not played a hand at this table yet are moved last. */
function unplayedLast(players: BalancerPlayer[]): BalancerPlayer[] {
  if (!players.some((p) => p.notDealtYet)) return players;
  return [...players.filter((p) => !p.notDealtYet), ...players.filter((p) => p.notDealtYet)];
}

/**
 * The chair a moving player takes at `table`, by blind position (see
 * TableBalancer.findOpenSeat for the rule). A pure function of the table, so
 * the planner and the move itself choose by exactly the same rule.
 */
export function chooseOpenSeat(
  table: BalancerTable,
  opts?: { bbSeat?: number | null; sourceHops?: number | null }
): SeatChoice {
  const sourceHops = opts?.sourceHops ?? null;
  const occupiedSeats = new Set<number>([
    ...table.players.map((p) => p.seat),
    ...(table.reservedSeats ?? []),
  ]);
  const free: number[] = [];
  for (let seat = 1; seat <= table.maxSeats; seat++) {
    if (!occupiedSeats.has(seat)) free.push(seat);
  }
  if (free.length === 0) return { seat: -1, hops: null };
  // A chair that would sit the next hand out is used only when no other is free.
  const dealtAtOnce = free.filter((seat) => !arrivalWaitsForButton(table, seat));
  const waits = dealtAtOnce.length === 0 ? { waits: true } : {};
  if (dealtAtOnce.length > 0) free.splice(0, free.length, ...dealtAtOnce);

  const ring = table.players.map((p) => p.seat);
  // The big blind of the hand the destination has just DEALT. Passed in by
  // the caller so it is computed once, off the real occupancy, and does not
  // drift as this method fills seats with the players being moved in.
  const bbSeat =
    opts?.bbSeat !== undefined ? opts.bbSeat : currentBigBlindSeat(ring, table.buttonSeat);
  if (bbSeat === null || !occupiedSeats.has(bbSeat)) return { seat: free[0], hops: null, ...waits };

  const scored = free
    .map((seat) => ({ seat, hops: hopsToBigBlind(ring, bbSeat, seat) }))
    .sort((a, b) => a.hops - b.hops || a.seat - b.seat);

  // n counts the seat we are about to fill, matching hopsToBigBlind.
  const n = new Set([...ring, scored[0].seat]).size;
  // hops >= n - 1 is the button / small blind for the coming hand: the seats
  // the big blind passed one and two hands ago.
  const justPassedTheBlinds = (hops: number) => n >= 4 && hops >= n - 1;

  const preferred = scored.filter((c) => !justPassedTheBlinds(c.hops));
  const pool = preferred.length > 0 ? preferred : scored;

  if (sourceHops != null) {
    const sameOrEarlier = pool.filter((c) => c.hops <= sourceHops);
    if (sameOrEarlier.length > 0) return { ...sameOrEarlier[sameOrEarlier.length - 1], ...waits };
  }
  return { ...pool[0], ...waits };
}

export class TableBalancer {
  private onEvent?: (event: TableBalancerEvent) => void;

  constructor(onEvent?: (event: TableBalancerEvent) => void) {
    this.onEvent = onEvent;
  }

  /**
   * Calculate balance score for current table distribution.
   * Score 0 = perfectly balanced.
   */
  evaluateBalance(tables: BalancerTable[]): BalanceScore {
    if (tables.length <= 1) {
      return {
        score: 0,
        maxPlayers: tables[0]?.playerCount || 0,
        minPlayers: tables[0]?.playerCount || 0,
        gap: 0,
        avgPlayers: tables[0]?.playerCount || 0,
      };
    }

    const counts = tables.map((t) => t.playerCount);
    const max = Math.max(...counts);
    const min = Math.min(...counts);
    const avg = counts.reduce((s, c) => s + c, 0) / counts.length;
    const gap = max - min;

    // Score = sum of squared deviations from ideal
    const ideal = avg;
    const score = counts.reduce((s, c) => s + Math.pow(c - ideal, 2), 0);

    return {
      score: Math.round(score * 100) / 100,
      maxPlayers: max,
      minPlayers: min,
      gap,
      avgPlayers: Math.round(avg * 10) / 10,
    };
  }

  /**
   * Should we rebalance? Triggered when gap > 1 player.
   * Standard poker tournament rule: tables should differ by at most 1 player.
   */
  shouldRebalance(tables: BalancerTable[]): boolean {
    if (tables.length <= 1) return false;
    const { gap } = this.evaluateBalance(tables);
    return gap > 1;
  }

  /**
   * Calculate the optimal set of moves to balance tables.
   * Moves players from over-seated to under-seated tables.
   * Minimizes total moves while achieving gap <= 1.
   */
  calculateMoves(tables: BalancerTable[], options?: CalculateMovesOptions): MoveInstruction[] {
    if (tables.length <= 1) return [];

    const totalPlayers = tables.reduce((s, t) => s + t.playerCount, 0);
    const idealPerTable = Math.floor(totalPlayers / tables.length);
    const remainder = totalPlayers % tables.length;

    const parkedSourceIds = options?.parkedSourceIds;
    const fencedSourceIds = options?.fencedSourceIds;
    const sourcePreference = (tableId: string): number => {
      if (parkedSourceIds?.has(tableId)) return 2;
      if (fencedSourceIds?.has(tableId)) return 1;
      return 0;
    };

    // Sort tables by player count descending — most populated get the +1 targets.
    // On exact playerCount ties, place unfenced tables first (getting the +1
    // targets and staying undisturbed) and already-parked / fenced tables last
    // (getting the lower target so they shed immediately instead of sitting
    // parked while a new mid-hand table is fenced; incident 1e532243).
    //
    // B2 2026-08-27: `players` is COPIED, not shared. The spread below clones
    // the table object but not its arrays, so the `under.players.push(...)`
    // further down was writing straight through into the caller's own table
    // objects — a planning routine silently editing its input. Harmless while
    // every caller re-reads seats from the DB after applying the moves, but it
    // is a trap for the first caller that does not.
    const sortedByCount = tables
      .map((t) => ({
        ...t,
        players: [...t.players],
        target: 0,
      }))
      .sort(
        (a, b) =>
          b.playerCount - a.playerCount || sourcePreference(a.tableId) - sourcePreference(b.tableId)
      );

    for (let i = 0; i < sortedByCount.length; i++) {
      sortedByCount[i].target = i < remainder ? idealPerTable + 1 : idealPerTable;
    }

    // Identify over-seated and under-seated tables. When multiple over-seated
    // tables tie on playerCount, let already-parked and already-fenced sources
    // claim open destination chairs first.
    const overSeated = sortedByCount
      .filter((t) => t.playerCount > t.target)
      .sort(
        (a, b) =>
          b.playerCount - a.playerCount || sourcePreference(b.tableId) - sourcePreference(a.tableId)
      );
    // Among equally short destinations: one that can deal the arrival in at
    // once, then the one whose next deal comes soonest (2026-12-22).
    const soonerDestination = (a: BalancerTable, b: BalancerTable): number =>
      (chooseOpenSeat(a).waits ? 1 : 0) - (chooseOpenSeat(b).waits ? 1 : 0) ||
      dealsSoonest(b) - dealsSoonest(a);
    const underSeated = sortedByCount
      .filter((t) => t.playerCount < t.target)
      .sort((a, b) => b.playerCount - a.playerCount || soonerDestination(a, b));

    const moves: MoveInstruction[] = [];

    // B2: the big blind each DESTINATION has just dealt, taken from the real
    // occupancy before any player is moved in. Cached because the inner loops
    // can visit the same destination for several source tables, and because
    // `under.players` grows as seats are filled.
    const destinationBB = new Map<string, number | null>();
    for (const t of sortedByCount) {
      destinationBB.set(
        t.tableId,
        currentBigBlindSeat(
          t.players.map((p) => p.seat),
          t.buttonSeat
        )
      );
    }

    for (const over of overSeated) {
      let excess = over.playerCount - over.target;

      // B6: move the player who is big blind due next (standard tournament
      // rule — fair because they pay exactly one BB, at the destination). Falls
      // back to smallest-stack ("least disruptive") when the button seat is
      // unknown or the table is too small for a meaningful blind order.
      // A player who has not played a hand here yet is moved again only when
      // nobody else can go (2026-12-22).
      const movablePlayers = unplayedLast(
        orderPlayersForMove(over.players, over.buttonSeat) ??
          [...over.players].sort((a, b) => a.stack - b.stack)
      );

      // B2: snapshot the SOURCE blind cycle before anything is moved, so each
      // player can be re-seated at the same point in the destination's cycle.
      const sourceRing = over.players.map((p) => p.seat);
      const sourceBB = currentBigBlindSeat(sourceRing, over.buttonSeat);

      for (const under of underSeated) {
        if (excess <= 0) break;
        let deficit = under.target - under.playerCount;

        while (excess > 0 && deficit > 0 && movablePlayers.length > 0) {
          const player = movablePlayers[0];
          const sourceHops =
            sourceBB === null ? null : hopsToBigBlind(sourceRing, sourceBB, player.seat);
          const { seat: toSeat } = this.findOpenSeat(under, {
            bbSeat: destinationBB.get(under.tableId) ?? null,
            sourceHops,
          });

          if (toSeat === -1) break; // Keep this player for the next destination.

          movablePlayers.shift();
          moves.push({
            playerId: player.userId,
            fromTableId: over.tableId,
            fromSeat: player.seat,
            toTableId: under.tableId,
            toSeat,
            reason: `Balance: ${over.tableId.slice(0, 8)} (${over.playerCount}) → ${under.tableId.slice(0, 8)} (${under.playerCount})`,
            sourceHops,
          });

          // Update counts for subsequent calculations
          over.playerCount--;
          under.playerCount++;
          under.players.push({ ...player, seat: toSeat });
          excess--;
          deficit--;
        }
      }
    }

    if (moves.length > 0) {
      this.emitEvent({
        type: 'TABLE_BALANCE_EXECUTED',
        moveCount: moves.length,
        tableCount: tables.length,
        totalPlayers,
        /* 2026-08-23: the counts alone were unusable. TablePage's handler is
           `if (payload.moves?.some((m) => m.playerId === userId))` — it needs
           to know WHICH players moved to tell one of them "You were moved to
           balance the tables." Without this the toast could never fire even
           once the event reached the client. Ids and seats only; nothing here
           is private to another player. */
        moves: moves.map((m) => ({
          playerId: m.playerId,
          fromTableId: m.fromTableId,
          toTableId: m.toTableId,
          toSeat: m.toSeat,
        })),
      });
    }

    return moves;
  }

  /**
   * Check if a table should be broken (merged into others).
   *
   * B1 2026-08-27 — THE FIELD NEVER COLLAPSED, SO THE FINAL TABLE NEVER FORMED.
   *
   * The only consolidation trigger used to be `playerCount <= 3`. A tournament
   * whose tables all sit at four or more players therefore never lost a table,
   * however far the field had shrunk. Seen live: a $100 Freeroll holding 14
   * players across three tables of 4/5/5 — a field that fits on two tables with
   * four seats to spare — with no break possible, because no single table was
   * short enough to qualify. The `final_table` gate downstream can never be
   * reached by a tournament that cannot get below its starting table count.
   *
   * The trigger is now the one every tournament floor actually uses: break a
   * table when the field FITS ON THE OTHERS. Three things keep that from
   * thrashing tables back and forth on every elimination:
   *
   *  1. ONLY THE EMPTIEST TABLE IS A CANDIDATE (ties by table id, so the answer
   *     is stable and deterministic across cycles). Two tables can never both
   *     decide to empty themselves into each other on the same pass.
   *  2. ONE SPARE SEAT IS RESERVED PER SURVIVING TABLE. Consolidating onto
   *     tables filled to the brim is what actually oscillates: the next late
   *     entry or re-entry has nowhere to sit, expansion spawns a table, and the
   *     count climbs straight back. Holding a seat back per table means the
   *     field has to fit with room to breathe before we commit.
   *  3. THE RESERVE IS DROPPED FOR THE LAST MERGE ONLY (one surviving table).
   *     There is no later arrival to leave room for at the final table, and
   *     refusing to break there would reintroduce the exact bug above: a
   *     9-handed final table needs all nine seats.
   *
   * Breaking is monotone — this class only ever removes tables, never creates
   * them — so beyond those three rules there is no cycle to guard against.
   *
   * Empty tables always break (nothing to move) and are never counted as
   * somewhere to put players: a table with nobody on it is itself waiting to be
   * closed, so filling one makes no progress at all.
   */
  shouldBreakTable(
    table: BalancerTable,
    allTables: BalancerTable[],
    policy: TableBreakPolicy = 'reserve_spare_seat'
  ): boolean {
    if (allTables.length <= 1 || !readyBreakSource(table)) return false;
    if (table.playerCount === 0) return true;

    const targets = allTables.filter((t) => t.tableId !== table.tableId && t.playerCount > 0);
    if (targets.length === 0) return false;

    // Short tables and the last merge can spend spare seats, never held chairs.
    const hardCapacity = targets.reduce((sum, target) => sum + freeBreakSeats(target), 0);
    if (hardCapacity < table.playerCount) return false;

    if (policy === 'fill') {
      return table.playerCount <= SHORT_TABLE_PLAYERS || this.isEmptiestTable(table, allTables);
    }

    // Last merge: one table survives, take every seat it has.
    if (targets.length === 1) return true;

    const softCapacity = targets.reduce(
      (sum, target) => sum + Math.max(0, freeBreakSeats(target) - 1),
      0
    );
    if (softCapacity >= table.playerCount && this.isEmptiestTable(table, allTables)) return true;

    // A table this short breaks as soon as its players physically fit, which is
    // the pre-existing rule and is preserved exactly.
    return table.playerCount <= SHORT_TABLE_PLAYERS;
  }

  /**
   * Deterministic single break candidate: fewest players, ties by table id.
   * Empty tables are excluded — they take the unconditional break above.
   */
  private isEmptiestTable(table: BalancerTable, allTables: BalancerTable[]): boolean {
    // A pending source may receive a player in another chair, but cannot
    // win the tie and prevent an independent legal consolidation.
    const contenders = allTables.filter((t) => t.playerCount > 0 && readyBreakSource(t));
    const min = Math.min(...contenders.map((t) => t.playerCount));
    if (table.playerCount !== min) return false;
    const tied = contenders
      .filter((t) => t.playerCount === min)
      .map((t) => t.tableId)
      .sort();
    return tied[0] === table.tableId;
  }

  /**
   * Generate moves to break a table and distribute its players to other tables.
   */
  breakTable(table: BalancerTable, otherTables: BalancerTable[]): MoveInstruction[] {
    if (!readyBreakSource(table)) return [];
    const moves: MoveInstruction[] = [];
    const targets = [...otherTables].sort((a, b) => a.playerCount - b.playerCount);
    /* A SHORT TABLE IS MERGED, NOT PAIRED (2026-10-02).
     *
     * Spreading to the least-full table is right for a big break: six players
     * leaving a table should land evenly. It is wrong for a table of one to
     * three, because when the field is spread one per table every other table
     * is also the least full, and every lone player was sent to another lone
     * player. checkTableBalance plans all its breaks on one simulated board, so
     * 23 lone tables were planned into about a dozen heads-up pairs, those
     * played down to one each, and the next pass paired them again - the field
     * shrank by elimination and never formed a full table.
     *
     * Production 2026-10-02 18:31-20:05 UTC: Midday Free Buy (b800c632) sat at
     * 23 players on 23 tables, Coffee Break PLO4 (81775fa0) 14 on 14 and the
     * $100 Freeroll (4995e9aa) 36 on 33; tournament_seat_move_receipts show
     * each break moving one player onto another lone table.
     *
     * So a short table's players go to the FULLEST table that still has a
     * chair, which is how a room breaks tables: the survivors fill. Gap
     * rebalancing (STEP 2 of checkTableBalance) evens the survivors out once
     * the breaks have landed; it already skips every table a pending break is
     * moving players to or from. */
    const shortSource = table.playerCount > 0 && table.playerCount <= SHORT_TABLE_PLAYERS;

    // B2 2026-08-27: leave in blind order — the player who is big blind due
    // next goes first and so gets the soonest big blind at the destination,
    // the player who has just posted it goes last and gets the latest one.
    // Position in the blind cycle is preserved across the break instead of
    // being decided by whatever order the seat rows came back from the DB in.
    const leaving = orderPlayersForMove(table.players, table.buttonSeat) ?? table.players;
    const sourceRing = table.players.map((p) => p.seat);
    const sourceBB = currentBigBlindSeat(sourceRing, table.buttonSeat);
    const destinationBB = new Map<string, number | null>();
    for (const t of targets) {
      destinationBB.set(
        t.tableId,
        currentBigBlindSeat(
          t.players.map((p) => p.seat),
          t.buttonSeat
        )
      );
    }

    for (const player of leaving) {
      // FIX-B7 2026-07-19: spread broken-table players to the LEAST-full target
      // each iteration, and REFLECT each placement. The old code never updated
      // the chosen target's playerCount/players, so it (a) dumped everyone onto
      // targets[0] until full instead of balancing, and (b) called findOpenSeat
      // against a stale player list — returning the SAME seat for every player →
      // seat collisions. Re-sort by occupancy, then increment + record the seat.
      // B2 2026-08-27: an EMPTY target is not a destination — it is a table
      // that is itself waiting to be closed, and least-full-first would have
      // sent the whole broken table straight into it, achieving nothing.
      targets.sort(
        (a, b) =>
          (a.playerCount === 0 ? 1 : 0) - (b.playerCount === 0 ? 1 : 0) ||
          (shortSource ? b.playerCount - a.playerCount : a.playerCount - b.playerCount) ||
          (shortSource ? 0 : dealsSoonest(b) - dealsSoonest(a)) ||
          (shortSource ? a.tableId.localeCompare(b.tableId) : 0)
      );
      const sourceHops =
        sourceBB === null ? null : hopsToBigBlind(sourceRing, sourceBB, player.seat);
      let target: BalancerTable | undefined;
      let toSeat = -1;
      for (const candidate of targets) {
        if (!(candidate.playerCount > 0 && candidate.playerCount < candidate.maxSeats)) continue;
        // Only an equally full table may stand in for one whose every free
        // chair would sit the player out; fullness is never traded for it.
        if (target && candidate.playerCount !== target.playerCount) break;
        const choice = this.findOpenSeat(candidate, {
          bbSeat: destinationBB.get(candidate.tableId) ?? null,
          sourceHops,
        });
        // Roster reservations can occupy every otherwise empty chair. Try
        // the next destination before advancing to another source player.
        if (choice.seat === -1 || (target && choice.waits)) continue;
        target = candidate;
        toSeat = choice.seat;
        if (!choice.waits) break;
      }
      if (!target) break;

      moves.push({
        playerId: player.userId,
        fromTableId: table.tableId,
        fromSeat: player.seat,
        toTableId: target.tableId,
        toSeat,
        reason: `Table break: ${table.tableId.slice(0, 8)} dissolved`,
        sourceHops,
      });

      // Reflect the placement so the next player spreads + gets a distinct seat.
      target.playerCount++;
      target.players.push({ ...player, seat: toSeat });
    }

    return moves;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // HELPERS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * B2 2026-08-27 — SEAT RELATIVE TO THE BUTTON, NOT SEAT NUMBER 1.
   *
   * This used to return the lowest-numbered free seat, which is a number
   * plucked out of the air as far as the blinds are concerned. Two different
   * errors fell out of it, at random, hand by hand:
   *
   *   - land just past the destination's big blind and the player is dealt in
   *     for a whole orbit before paying anything (free orbit);
   *   - land on the destination's blinds and a player who has just posted the
   *     big blind at the table they came from pays a second one inside the same
   *     orbit (double blind).
   *
   * `orderPlayersForMove` already went to the trouble of picking the player at
   * the source whose blind debt makes them the fair one to move; throwing that
   * away at the destination made the whole ordering pointless.
   *
   * The seat is now chosen by BLIND POSITION:
   *
   *   - `sourceHops` is where the player sat in the source table's blind cycle
   *     (1 = about to post the big blind, n = has just posted it). We take the
   *     free seat with the LARGEST hops that is still <= sourceHops: as close
   *     to the place they left as the destination allows, and never sooner than
   *     they had earned, so they cannot be charged twice.
   *   - if every free seat is later in the cycle than that, the player would
   *     gain free hands, so we take the SOONEST big blind instead.
   *   - the two seats the big blind has only just passed (the destination's
   *     button and small blind for the next hand) are held back unless nothing
   *     else is free. This preserves position fairness; tournament arrivals
   *     never owe an entry post, including when only the button is available.
   *   - with no blind order to work from (button unknown, table too small) the
   *     old lowest-free-seat behaviour stands.
   *
   * Never returns a seat above `maxSeats`, so a move can never over-fill a table.
   */
  private findOpenSeat(
    table: BalancerTable,
    opts?: { bbSeat?: number | null; sourceHops?: number | null }
  ): SeatChoice {
    return chooseOpenSeat(table, opts);
  }

  private emitEvent(event: TableBalancerEvent): void {
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch (err) {
        reportError(err, 'TableBalancer.eventHandler');
      }
    }
  }
}

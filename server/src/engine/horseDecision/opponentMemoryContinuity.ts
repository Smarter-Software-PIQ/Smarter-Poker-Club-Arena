/**
 * THE RUNTIME INVARIANT OF A HORSE'S OPPONENT MEMORY (2026-12-22, PLO lead-24 worker membug25; owner order of the
 * same day: "THIS CAN NEVER HAPPEN").
 *
 * WHY. Dec 20-22, on 45% of decisions a Horse read an opponent on fewer hands than it had held on him at an earlier
 * decision of the same engine boot, and nothing in the engine counted it
 * (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md). This is the check, made by the decision
 * worker on every fast decision, after the decision is final, from the counts and the view note the decision record
 * already carries. RECORD AND COUNT ONLY: it never reads or changes a decision.
 *
 * THE INVARIANT, per Horse and opponent, inside one worker process (one boot):
 *   observer_memory_not_own_view   the view the decision ran in belongs to another player: NEVER.
 *   observer_memory_fell_in_view   the count fell while the decision read the SAME view as the Horse's previous
 *                                  decision on that opponent: NEVER (a view only learns).
 *   observer_memory_fell_new_view  the count fell and the decision read ANOTHER view (another dealt count, an emptied
 *                                  or evicted view, a cutoff). The measured defect: it is counted here on every
 *                                  decision until the one-memory fix removes it, and its daily count is read by
 *                                  scripts/ops/horse-opponent-memory-continuity.mjs (C5).
 *   observer_memory_no_count       a dealt opponent who has not folded is missing from the counts (2026-12-25,
 *                                  memfix34): NEVER. Heads-up against a sat-out seat that is still dealt in, the
 *                                  record stored no `or` at all until then
 *                                  (docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md).
 *                                  Judged from the public dealt census alone, in every game; a state with no census
 *                                  is not judged.
 * In a test (strict) the first two and the last throw.
 */
import type { HorseObserverViewNote } from './observerReads.js';
import { oneMemoryFamilyOf } from './oneOpponentMemory.js';

export type OpponentMemoryFinding =
  | 'observer_memory_not_own_view'
  | 'observer_memory_fell_in_view'
  | 'observer_memory_fell_new_view'
  | 'observer_memory_no_count';

export class OpponentMemoryContinuityError extends Error {}

export class OpponentMemoryContinuity {
  /** Horse -> opponent -> the count and view of the Horse's previous decision that read him */
  private readonly last = new Map<string, Map<string, { n: number; v: number }>>();
  constructor(
    private readonly strict = false,
    private readonly maxHorses = 4096,
    private readonly maxOpponents = 256
  ) {}
  /**
   * The findings of one final decision (each kind at most once). `records` are the decision record's [seat, hands]
   * pairs, `note` the view the decision read, `viewOwnerId` the observer the view belongs to (null: no resident view).
   */
  check(
    request: {
      player?: { user_id?: unknown } | null;
      gameState?: { players?: unknown; gameVariant?: unknown; dealtSeatIds?: unknown } | null;
    },
    records: ReadonlyArray<readonly [number, number]>,
    note: HorseObserverViewNote | null,
    viewOwnerId: string | null
  ): OpponentMemoryFinding[] {
    const hero = request.player?.user_id;
    const players = request.gameState?.players;
    if (typeof hero !== 'string' || !Array.isArray(players)) return [];
    const found = new Set<OpponentMemoryFinding>();
    // EVERY DEALT OPPONENT WHO HAS NOT FOLDED IS COUNTED (2026-12-25). Read from the census itself, not through the
    // record's own reader, so a reader that leaves a seat out is caught here.
    const dealt = request.gameState?.dealtSeatIds;
    if (Array.isArray(dealt) && dealt.length > 0) {
      const counted = new Set(records.map(([seat]) => seat));
      for (const p of players as Array<{
        user_id?: unknown;
        seat?: unknown;
        is_folded?: unknown;
      } | null>) {
        if (!p || typeof p.user_id !== 'string' || p.user_id === hero) continue;
        if (typeof p.seat !== 'number' || p.is_folded === true || !dealt.includes(p.seat)) continue;
        if (counted.has(p.seat)) continue;
        found.add('observer_memory_no_count');
        if (this.strict)
          throw new OpponentMemoryContinuityError(
            `a dealt opponent who has not folded (seat ${p.seat}) is missing from the decision's opponent counts`
          );
      }
    }
    if (note === null) return [...found];
    if (viewOwnerId !== null && viewOwnerId.toLowerCase() !== hero.toLowerCase()) {
      found.add('observer_memory_not_own_view');
      if (this.strict)
        throw new OpponentMemoryContinuityError(
          "a Horse decision ran in another player's observer view"
        );
    }
    const bySeat = new Map<number, string>();
    for (const p of players as Array<{ user_id?: unknown; seat?: unknown } | null>)
      if (p && typeof p.user_id === 'string' && typeof p.seat === 'number')
        bySeat.set(p.seat, p.user_id);
    // a Horse's memory of a player is one per card family (Hold'em, Omaha, short deck): a count is compared inside it
    const memory = `${oneMemoryFamilyOf(String(request.gameState?.gameVariant ?? ''))}|${hero}`;
    let mine = this.last.get(memory);
    if (mine) this.last.delete(memory);
    else {
      mine = new Map();
      if (this.last.size >= this.maxHorses) this.last.delete(this.last.keys().next().value!);
    }
    this.last.set(memory, mine); // least recently decided first
    for (const [seat, n] of records) {
      const opponent = bySeat.get(seat);
      if (opponent === undefined) continue;
      const before = mine.get(opponent);
      if (before && n < before.n) {
        if (note.v > 0 && note.v === before.v) {
          found.add('observer_memory_fell_in_view');
          if (this.strict)
            throw new OpponentMemoryContinuityError(
              `a Horse's count of an opponent fell inside one view (${before.n} to ${n}, view ${note.v})`
            );
        } else found.add('observer_memory_fell_new_view');
      }
      if (before) mine.delete(opponent);
      else if (mine.size >= this.maxOpponents) mine.delete(mine.keys().next().value!);
      mine.set(opponent, { n, v: note.v });
    }
    return [...found];
  }
}

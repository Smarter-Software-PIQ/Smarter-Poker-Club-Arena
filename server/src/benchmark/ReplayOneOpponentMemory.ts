/**
 * ONE MEMORY OF AN OPPONENT IN THE MEMORY-ON REPLAY (horseHoldsOneMemoryOfAnOpponent; membug25, 2026-12-22).
 *
 * The grade replay (scripts/horse-memory-replay.ts --entry-floor) hands an arm with the option on what the live
 * worker's store (horseDecision/oneOpponentMemory.ts) holds AS OF the decision: every floor hand settled strictly before
 * it, filed through the store's own learner, read for the deciding Horse and laid over his view by the live worker's own
 * function. The live store is seeded at each boot with the newest floor hands of 24 h and learns on; the replay's keeps
 * every hand of the export given, so give it 24 h before the first decision and no more. Offline only.
 */
import { readScopeOf, type HorseMindSandbox } from '../engine/HorseMind.js';
import { HorseOneOpponentMemory, layOneMemory } from '../engine/horseDecision/oneOpponentMemory.js';
import { styleEvidenceHandOfRow } from '../services/HorseExploitHydrator.js';
import type { FloorHandRow } from './ReplayStyleEvidenceArms.js';
import { historyTimeMs } from './ReplayOpponentMemory.js';

export class ReplayOneOpponentMemory {
  private readonly hands: Array<{ t: number; id: string; row: FloorHandRow }> = [];
  private next = 0;
  readonly memory = new HorseOneOpponentMemory(Number.MAX_SAFE_INTEGER);

  constructor(rows: readonly FloorHandRow[]) {
    for (const row of rows) {
      const t = historyTimeMs(row?.created_at);
      if (row && typeof row.id === 'string' && Number.isFinite(t))
        this.hands.push({ t, id: row.id, row });
    }
    this.hands.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  /** File every hand settled strictly before `t` (never the decided hand itself). */
  learnThrough(t: number, decidedHandId: string | null): void {
    while (this.next < this.hands.length && this.hands[this.next]!.t < t) {
      const { row } = this.hands[this.next++]!;
      if (row.id === decidedHandId) continue;
      const hand = styleEvidenceHandOfRow(
        {
          id: row.id,
          created_at: new Date(historyTimeMs(row.created_at)).toISOString(),
          table_id: row.tid,
          hand_number: row.hn,
          tournament_id: row.tourney === true ? 'tournament' : null,
          game_variant: row.gv,
          players: Array.from({ length: Number(row.np) || 0 }, () => ({})),
          actions: row.act,
          big_blind: row.bb,
          showdown: row.sd,
          horse_exploit_dealt_count: row.dc,
          public_memory_domain: row.pmd,
        } as never,
        row.hh === true
      );
      if (hand) this.memory.learn(hand, true);
    }
  }
  /** The deciding Horse's view with his one memory laid over it, and the hands held on the seated opponents. */
  lay(
    view: HorseMindSandbox,
    horseId: string,
    decision: { seatedIds: readonly string[]; variant: string; dealt: number }
  ): { sandbox: HorseMindSandbox; held: number } {
    const reads = this.memory.read(horseId, decision.seatedIds, decision.variant);
    let held = 0;
    for (const r of reads.values()) held += r.held;
    return {
      sandbox: layOneMemory(
        view,
        decision.seatedIds,
        readScopeOf(decision.variant, decision.dealt),
        reads
      ),
      held,
    };
  }
}

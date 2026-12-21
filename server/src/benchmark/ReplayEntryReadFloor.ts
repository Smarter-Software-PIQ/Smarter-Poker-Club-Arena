/**
 * THE ENTRY-READ FLOOR IN THE MEMORY-ON REPLAY (observerEntryReadsTheFloorRecordWindowed; styleB24, 2026-12-20).
 *
 * The grade replay (scripts/horse-memory-replay.ts --entry-floor) hands an arm whose options turn the option on the
 * windows a production worker's entry-read floor would hold AS OF the decision: every floor hand (the same public rows
 * as the style evidence arms, ReplayStyleEvidenceArms.FloorHandRow) is filed through the engine's own floor
 * (horseDecision/entryReadFloor.ts) once it settled strictly before the decision, and the view is the floor's own as-of
 * view. A production worker re-seeds the last 24 h at every boot (at most 60,000 hands), which is the whole window, so
 * one continuous floor stands for every worker (the law proves boot and restart invariance). Offline only.
 */
import { HorseEntryReadFloor } from '../engine/horseDecision/entryReadFloor.js';
import type { EntryFloorRead } from '../engine/horseDecision/entryReadFloorReceipt.js';
import type { FloorPfrRead } from '../engine/horseDecision/floorPfrReadReceipt.js';
import type { MemoryMode } from '../engine/HorseOpponentMemory.js';
import { styleEvidenceHandOfRow } from '../services/HorseExploitHydrator.js';
import type { FloorHandRow } from './ReplayStyleEvidenceArms.js';
import { historyTimeMs } from './ReplayOpponentMemory.js';

export class ReplayEntryReadFloor {
  private readonly hands: Array<{ t: number; id: string; row: FloorHandRow }> = [];
  private next = 0;
  readonly floor = new HorseEntryReadFloor();
  learned = 0;
  readonly skipped: number;

  constructor(rows: readonly FloorHandRow[]) {
    for (const row of rows) {
      const t = historyTimeMs(row?.created_at);
      if (row && typeof row.id === 'string' && Number.isFinite(t))
        this.hands.push({ t, id: row.id, row });
    }
    this.skipped = rows.length - this.hands.length;
    this.hands.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  get size(): number {
    return this.hands.length;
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
      if (hand && this.floor.learn(hand, true)) this.learned++;
    }
  }
  viewFor(
    userIds: readonly string[],
    variant: string,
    mode: MemoryMode,
    atMs: number
  ): Map<string, EntryFloorRead> {
    return this.floor.view(userIds, variant, mode, atMs);
  }
  /** preflopRaiseReadsTheFloorRecordWindowed: the same floor's pfr windows as of the decision (BARS-B2 R2). */
  pfrViewFor(
    userIds: readonly string[],
    variant: string,
    mode: MemoryMode,
    atMs: number
  ): Map<string, FloorPfrRead> {
    return this.floor.pfrView(userIds, variant, mode, atMs);
  }
}

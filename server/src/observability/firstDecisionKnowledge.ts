/**
 * WHAT A HORSE KNEW AT ITS FIRST DECISION AGAINST A PLAYER, COUNTED LIVE (shared memory swarm, worker shm-verify,
 * 2026-12-27). RECORD ONLY: runs on the engine main thread after a decision is final, from values the decision record
 * already carries; nothing reads it to decide and it is in no decision input and no decision key. It lives here and not
 * beside the decision worker's files on purpose: aDecisionRecordSaysWhatThePlatformHeld.law.test.ts lets no file of
 * engine/horseDecision name what the platform held.
 *
 * Why: on Dec 27, 12:30 AM to 4:00 PM Central, a Horse made its first decision against an opponent at a table 82,218
 * times; the platform held 20 or more hands of that opponent at 81,819; the Horse held 0 hands at 55.0% and the
 * platform's record at none. No counter and no alert read it, so each memory fix was reported done on its own test
 * (docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md).
 *
 * For each live opponent of the deciding Horse seen for the first time at this table since the engine process
 * started (a bounded set of table|Horse|opponent keys; every player counts the same, nothing asks who is a person):
 *   platform  the record's `kh` for that seat (the platform's lifetime public hands, HorseDecisionRecord)
 *   held      the shared record the decision worker received (`rk`: exact + other contexts) when the record carries
 *             it, else the deciding Horse's own view (`or`)
 *   filed     the record's `kf` for that seat: the platform's hands of him filed by situation, the most a worker can be
 *             handed (many lifetime hands can never be filed). Read as the platform count where the record has none.
 *   state     blind (platform >= 20, held 0) | thin | whole (held >= 95% of filed, or within 3 hands)
 *             | new_player (platform 1..19) | unmeasured (no platform count)
 * Counted in poker_horse_first_decision_knowledge_total{variant, format, state}; the alert
 * HorseFirstDecisionBlindToAKnownPlayer reads the blind share once SHARED_MEMORY_EXPECTED_LIVE is true.
 * The daily read of the stored records is scripts/ops/horse-first-decision-knowledge.mjs (same numbers, same bars).
 */
import {
  HORSE_FIRST_DECISION_KNOWLEDGE_STATES,
  HORSE_POLICY_LEDGER_VARIANTS,
  horseFirstDecisionKnowledgeTotal,
  horseSharedMemoryExpected,
  type HorseFirstDecisionKnowledgeState,
} from './engineInstruments.js';

/** The platform knows a player from this many public hands (the read script's KNOWN_HANDS). */
export const FIRST_DECISION_KNOWN_HANDS = 20;
export const FIRST_DECISION_WHOLE_FRACTION = 0.95;
/** Hands that ended a moment ago may still be on their way to the worker. */
export const FIRST_DECISION_LAG_HANDS = 3;
/** Table|Horse|opponent keys kept; past it the oldest tenth is dropped (a dropped pair counts once more). */
export const FIRST_DECISION_PAIRS_KEPT = 60_000;
/**
 * FALSE until the shared record is switched on for every game. The lead turns it true in the pull request that
 * records the switch-on; from then the alert fires when Horses meet known players blind again, including when the
 * carry is switched off or lost (theFirstDecisionKnowledgeCounter.law.test.ts ties it to the alert rule).
 */
export const SHARED_MEMORY_EXPECTED_LIVE = false;

export function classifyFirstDecisionKnowledge(
  held: number,
  platform: number | undefined,
  filed: number | undefined = platform
): HorseFirstDecisionKnowledgeState {
  if (platform === undefined || !Number.isFinite(platform) || platform < 1) return 'unmeasured';
  if (platform < FIRST_DECISION_KNOWN_HANDS) return 'new_player';
  if (!(held > 0)) return 'blind';
  const all = filed ?? platform;
  return held >= FIRST_DECISION_WHOLE_FRACTION * all || held >= all - FIRST_DECISION_LAG_HANDS
    ? 'whole'
    : 'thin';
}

const pairsOf = (value: unknown): Array<readonly unknown[]> =>
  Array.isArray(value) ? value.filter((p): p is readonly unknown[] => Array.isArray(p)) : [];
const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : undefined;

export interface FirstDecisionKnowledgeInput {
  /** the table (or Lightning pool) the decision was made at */
  readonly scope: unknown;
  readonly heroId: unknown;
  readonly gameState:
    | {
        readonly gameVariant?: unknown;
        readonly gameMode?: unknown;
        readonly tournament?: unknown;
        readonly players?: readonly { readonly user_id?: unknown; readonly seat?: unknown }[];
      }
    | null
    | undefined;
  /** the worker's decision record core (`or`, and `rk` once the shared record is carried) */
  readonly record: unknown;
  /** OpponentHudStore opponentKnowledgeHeldBySeat of the same decision (`kh`) */
  readonly knowledgeHeld: unknown;
}

export interface FirstDecisionKnowledgeNote {
  readonly variant: string;
  readonly format: 'cash' | 'tournament';
  readonly state: HorseFirstDecisionKnowledgeState;
}

export class FirstDecisionKnowledgeTracker {
  private readonly seen = new Set<string>();
  constructor(private readonly kept: number = FIRST_DECISION_PAIRS_KEPT) {}

  get size(): number {
    return this.seen.size;
  }

  /** The first sights of this decision, classified. Pure but for the set of pairs already seen. Never throws. */
  note(input: FirstDecisionKnowledgeInput): FirstDecisionKnowledgeNote[] {
    try {
      const gs = input.gameState;
      if (!gs || typeof input.heroId !== 'string' || typeof input.scope !== 'string') return [];
      const record = (input.record ?? {}) as { or?: unknown; rk?: unknown };
      const own = pairsOf(record.or);
      if (own.length === 0) return [];
      const idOfSeat = new Map<number, string>();
      for (const p of gs.players ?? [])
        if (p && typeof p.user_id === 'string' && typeof p.seat === 'number')
          idOfSeat.set(p.seat, p.user_id);
      const platformOfSeat = new Map<number, number>();
      const filedOfSeat = new Map<number, number>();
      for (const p of pairsOf(input.knowledgeHeld)) {
        const n = count(p[1]);
        if (typeof p[0] === 'number' && n !== undefined) platformOfSeat.set(p[0], n);
        const f = count(p[2]);
        if (typeof p[0] === 'number' && f !== undefined) filedOfSeat.set(p[0], f);
      }
      const carried = Array.isArray(record.rk);
      const sharedOfSeat = new Map<number, number>();
      for (const p of pairsOf(record.rk))
        if (typeof p[0] === 'number')
          sharedOfSeat.set(p[0], (count(p[1]) ?? 0) + (count(p[2]) ?? 0));
      const variant = (HORSE_POLICY_LEDGER_VARIANTS as readonly string[]).includes(
        String(gs.gameVariant)
      )
        ? String(gs.gameVariant)
        : 'other';
      const format = gs.gameMode === 'tournament' || !!gs.tournament ? 'tournament' : 'cash';
      const out: FirstDecisionKnowledgeNote[] = [];
      for (const p of own) {
        const seat = p[0];
        const ownHeld = count(p[1]);
        if (typeof seat !== 'number' || ownHeld === undefined) continue;
        const key = `${input.scope}|${input.heroId}|${idOfSeat.get(seat) ?? `seat${seat}`}`;
        if (this.seen.has(key)) continue;
        if (this.seen.size >= this.kept) {
          let drop = Math.max(1, Math.floor(this.kept / 10));
          for (const k of this.seen) {
            this.seen.delete(k);
            if (--drop <= 0) break;
          }
        }
        this.seen.add(key);
        // a record that carries `rk` at all was handed the shared record: a seat it does not list was handed nothing
        const held = carried ? (sharedOfSeat.get(seat) ?? 0) : ownHeld;
        out.push({
          variant,
          format,
          state: classifyFirstDecisionKnowledge(
            held,
            platformOfSeat.get(seat),
            filedOfSeat.get(seat)
          ),
        });
      }
      return out;
    } catch {
      return [];
    }
  }
}

horseSharedMemoryExpected.set(SHARED_MEMORY_EXPECTED_LIVE ? 1 : 0);

const processTracker = new FirstDecisionKnowledgeTracker();

/** The call a table makes after it noted a decision's record. Counts; returns nothing; never throws. */
export function noteFirstDecisionKnowledge(input: FirstDecisionKnowledgeInput): void {
  try {
    for (const n of processTracker.note(input))
      horseFirstDecisionKnowledgeTotal.inc(1, {
        variant: n.variant,
        format: n.format,
        state: n.state,
      });
  } catch {
    /* a measure never reaches the table */
  }
}

export const FIRST_DECISION_KNOWLEDGE_STATES = HORSE_FIRST_DECISION_KNOWLEDGE_STATES;

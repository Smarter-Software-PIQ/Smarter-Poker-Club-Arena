/**
 * PHASE 15: THE POLICY LEDGER IS WATCHED, AND IT REPORTS ITS REFERENCE
 * AGREEMENT (2026-10-16).
 *
 * The playbook's Phase 15 asks for "out-of-domain detection ... component/
 * fleet liveness and daily reference-agreement reporting" and proves it with
 * "OOD and silence alarms" (docs/horse-brain-round1-playbook.md, Phase 15).
 * The brain already counted its policy outcome per variant
 * (`phase15_policy_<variant>_<outcome>`, HorseLogic) and its graph nodes, but
 * only into the daily `horse_brain_telemetry` table: no alert rule can read a
 * table, and nothing compared the executed policy action with the reference.
 *
 * This observer runs on the main thread for every FAST decision the worker
 * returns, after the receipt has been validated, and does three bounded
 * things. It reads the decision; it never changes it.
 *
 *   1. `poker_horse_policy_decisions_total{variant,outcome}`: the policy
 *      outcome the registry reconciled (reference, disabled, computed,
 *      outside_domain, unavailable; an Omaha depth refusal at a table dealt
 *      more than two seats is `reference`, see classifyHorsePolicyDecision),
 *      `shadow_receipt_dropped` when the client
 *      dropped a shadow-only receipt (and its ownership record) whose strict
 *      binding failed, or `unregistered` when the decision carries no
 *      ownership receipt for any other reason. The OOD and silence alarms read it
 *      (infra/monitoring/alert-rules.yml, group `horse-brain-phase15`).
 *   2. `poker_horse_reference_agreement_total{variant,format,agreement}`:
 *      whether the final policy action equals the action the graph's
 *      `reference` node produced: `exact` (action and amount), `action`
 *      (same action, other amount), `differ`, or `unrecorded` (no sealed
 *      graph).
 *   3. The same agreement, and for a difference the first graph node that
 *      moved the action away from the reference, into the daily brain
 *      telemetry (`phase15_reference_agreement_<variant>_<format>_<agreement>`,
 *      `phase15_reference_divergence_<variant>_<node>`), which the daily
 *      reference-agreement report reads (fn_run_horse_reference_agreement).
 *
 * Every label is drawn from a closed set: an unregistered variant string is
 * counted as `other`, never as itself. DEEP second looks re-decide the same
 * turn and are not counted, so each FAST decision counts once.
 */
import type { HorseDecision } from '../types.js';
import { noteFire } from './BrainTelemetry.js';
import { HORSE_POLICY_ORDER, type HorsePolicyGraphReceipt } from './HorsePolicyGraph.js';
import {
  HORSE_POLICY_LEDGER_FORMATS,
  HORSE_POLICY_LEDGER_OUTCOMES,
  HORSE_POLICY_LEDGER_VARIANTS,
  horsePolicyDecisionsTotal,
  horseReferenceAgreementTotal,
} from '../observability/engineInstruments.js';

export type HorseReferenceAgreement = 'exact' | 'action' | 'differ' | 'unrecorded';
type LedgerVariant = (typeof HORSE_POLICY_LEDGER_VARIANTS)[number];
type LedgerOutcome = (typeof HORSE_POLICY_LEDGER_OUTCOMES)[number];
type LedgerFormat = (typeof HORSE_POLICY_LEDGER_FORMATS)[number];

const VARIANTS: ReadonlySet<string> = new Set(HORSE_POLICY_LEDGER_VARIANTS);
const OUTCOMES: ReadonlySet<string> = new Set(HORSE_POLICY_LEDGER_OUTCOMES);

export interface HorsePolicyLedgerObservation {
  variant: LedgerVariant;
  format: LedgerFormat;
  outcome: LedgerOutcome;
  agreement: HorseReferenceAgreement;
  /** The first node whose transition changed the action, for `action`/`differ`. */
  divergedAt: string | null;
}

/**
 * What the client already knows about the receipt before the observer reads
 * it. `ownershipDroppedWithShadowReceipt`: the client removed the decision's
 * ownership record together with a shadow-only receipt whose strict binding
 * failed (client.ts, `phaseN_shadow_receipt_binding_dropped`). Its owner was
 * known; it is not an unregistered decision.
 */
export interface HorsePolicyLedgerContext {
  ownershipDroppedWithShadowReceipt?: boolean;
}

/**
 * The ledger's closed variant label for a raw game variant: a registered
 * variant is itself, anything else is `other`. The decision counter and the
 * per-variant table gauge below both read it, so a silence rule can join them
 * `on(variant)` and never compare two spellings of one game.
 */
export function horseLedgerVariant(rawVariant: unknown): LedgerVariant {
  return (
    typeof rawVariant === 'string' && VARIANTS.has(rawVariant) ? rawVariant : 'other'
  ) as LedgerVariant;
}

/**
 * Live tables holding at least one horse with chips, per ledger variant
 * (`poker_tables_with_horses_by_variant{variant}`, GameServer metrics).
 *
 * WHY (production alert 376529, 2026-11-11): HorseBrainVariantSilent fired at
 * 04:32 UTC for plo8 because the PLO8 Hi-Lo Turbo (f2c99684) COMPLETED at
 * 04:02:18 and closed its last table. Nothing was failing: the variant simply
 * had no table left, and the rule could not tell "no table" from "decisions
 * failing before the ledger", so every finished single-variant event paged
 * (29 firings in the source inventory). This gauge is the missing half: the
 * rule fires only while horses of that variant are still seated.
 *
 * Every ledger variant is present, seeded at zero, so `== 0` is a sample and
 * not an absent series. Identification only (CLAUDE.md 10.5): it counts and
 * decides nothing. Pure and total: a table that throws is skipped, never
 * allowed to break the metrics scrape.
 */
export function countHorseTablesByVariant(
  engines: Iterable<{ horsesSeated(): number; horseLedgerVariant(): string }>
): Record<LedgerVariant, number> {
  const out = Object.fromEntries(HORSE_POLICY_LEDGER_VARIANTS.map((v) => [v, 0])) as Record<
    LedgerVariant,
    number
  >;
  for (const engine of engines) {
    try {
      if (engine.horsesSeated() > 0) out[horseLedgerVariant(engine.horseLedgerVariant())] += 1;
    } catch {
      /* one table's bad state never hides the rest of the fleet */
    }
  }
  return out;
}

/** What the ledger reads of the game state the decision was made on. `ante`
 * is accepted because callers hold it; the classification does not read it. */
export type HorsePolicyLedgerGameState =
  | {
      gameVariant?: unknown;
      gameMode?: unknown;
      ante?: unknown;
      players?: unknown;
      dealtSeatIds?: unknown;
    }
  | null
  | undefined;

/**
 * Seats dealt this hand, counted the way the Omaha packs count them
 * (`horsePolicyDealtPlayers`, multiway/DealtSeatCensus.ts: the players whose
 * seat is in the dealt census, or every player when the state carries no
 * census). `null` when the state does not say: "could not tell" is never
 * "more than two".
 */
export function horseLedgerDealtSeatCount(gameState: HorsePolicyLedgerGameState): number | null {
  const players = gameState?.players;
  const ids = gameState?.dealtSeatIds;
  if (ids !== undefined && !Array.isArray(ids)) return null;
  if (!Array.isArray(players)) {
    if (!Array.isArray(ids)) return null;
    const validIds = ids.filter(
      (s) => Number.isSafeInteger(s) && (s as number) >= 1 && (s as number) <= 10
    );
    return validIds.length > 0 &&
      validIds.length === ids.length &&
      new Set(validIds).size === validIds.length
      ? validIds.length
      : null;
  }
  return players.filter((p) => {
    const seat = (p as { seat?: unknown } | null | undefined)?.seat;
    return Number.isSafeInteger(seat) && (ids === undefined || ids.includes(seat));
  }).length;
}

/**
 * Pure: classify one validated FAST decision. Never throws.
 *
 * A DEPTH REFUSAL AT A TABLE DEALT MORE THAN TWO SEATS IS `reference`
 * (2026-12-27). The Omaha packs (Phase 10 PLO4, Phase 11 PLO5/6/8) refuse a
 * decision whose effective depth is over 250 big blinds, or whose ante is
 * over one big blind, as `depth_or_ante_outside_pack`. Since round 3 a pack
 * can only change a decision at a table dealt exactly two seats
 * (`plo4ReferenceDeviation`): at three or more it hands back the brain's own
 * decision whether it refused the depth or not. Counting that refusal as
 * `outside_domain` made HorseBrainOutsideDomainSurge fire 41 times in seven
 * days on ordinary deep cash play (12-45% of PLO4/PLO6 decisions a day since
 * stacks deepened on 2026-10-25), while the Horse played the same brain.
 *
 * #14226 (2026-12-24) tried to exclude it with a clause on the receipt's
 * MODE (`shadow`, cash, ante over 0). A cash table whose pack authority is
 * usable runs `candidate` (horsePhase10AdmittedMode), so the clause matched
 * no production decision and the share did not move. The rule here reads
 * what decides whether the pack could have acted, the dealt seat count, and
 * never the mode: aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts.
 *
 * A two-seat table keeps counting as `outside_domain`: that is the one place
 * the refusal withholds something (the heads-up button open and position
 * bet), so growth there is a real move of the domain. So does the same
 * reason from a Phase 12 pack (short deck, pineapple, fixed limit): those
 * packs are not limited to two seats, and the rule is not theirs.
 */
export function classifyHorsePolicyDecision(
  gameState: HorsePolicyLedgerGameState,
  decision: HorseDecision | null | undefined,
  context: HorsePolicyLedgerContext = {}
): HorsePolicyLedgerObservation {
  const variant = horseLedgerVariant(gameState?.gameVariant ?? 'nlh');
  const format: LedgerFormat = gameState?.gameMode === 'cash' ? 'cash' : 'tournament';
  const ownership = decision?.policyOwnership as
    | { outcome?: unknown; owner?: unknown; reason?: unknown }
    | undefined;
  const rawOutcome =
    ownership &&
    typeof ownership.outcome === 'string' &&
    ownership.outcome !== 'shadow_receipt_dropped' &&
    OUTCOMES.has(ownership.outcome)
      ? ownership.outcome
      : !ownership && context.ownershipDroppedWithShadowReceipt === true
        ? 'shadow_receipt_dropped'
        : 'unregistered';
  const reason = typeof ownership?.reason === 'string' ? ownership.reason : null;
  // Only the Omaha packs: the Phase 12 packs refuse depth under the same
  // reason name and their rules are not limited to two seats.
  const omahaPack = ownership?.owner === 'phase10' || ownership?.owner === 'phase11';
  const dealtSeats =
    omahaPack && reason === 'depth_or_ante_outside_pack'
      ? horseLedgerDealtSeatCount(gameState)
      : null;
  const outcome = (
    rawOutcome === 'outside_domain' &&
    (reason === 'multiboard_owned_by_phase13' || (dealtSeats !== null && dealtSeats > 2))
      ? 'reference'
      : rawOutcome
  ) as LedgerOutcome;
  const graph = decision?.policyGraph as HorsePolicyGraphReceipt | undefined;
  const transitions = Array.isArray(graph?.transitions) ? graph!.transitions : [];
  const reference = transitions[0]?.node === 'reference' ? transitions[0].after : null;
  const final = graph?.finalAction ?? null;
  if (!reference || !final || transitions.length !== HORSE_POLICY_ORDER.length)
    return { variant, format, outcome, agreement: 'unrecorded', divergedAt: null };
  const agreement: HorseReferenceAgreement =
    final.action !== reference.action
      ? 'differ'
      : (final.amount ?? null) === (reference.amount ?? null)
        ? 'exact'
        : 'action';
  const divergedAt =
    agreement === 'exact' ? null : (transitions.find((t, i) => i > 0 && t.changed)?.node ?? null);
  return { variant, format, outcome, agreement, divergedAt };
}

/** Count one FAST decision. Telemetry must never break the decision lane. */
export function observeHorsePolicyDecision(
  gameState: HorsePolicyLedgerGameState,
  decision: HorseDecision | null | undefined,
  context: HorsePolicyLedgerContext = {}
): HorsePolicyLedgerObservation | null {
  try {
    const o = classifyHorsePolicyDecision(gameState, decision, context);
    horsePolicyDecisionsTotal.inc(1, { variant: o.variant, outcome: o.outcome });
    horseReferenceAgreementTotal.inc(1, {
      variant: o.variant,
      format: o.format,
      agreement: o.agreement,
    });
    noteFire(`phase15_reference_agreement_${o.variant}_${o.format}_${o.agreement}`);
    if (o.divergedAt) noteFire(`phase15_reference_divergence_${o.variant}_${o.divergedAt}`);
    return o;
  } catch {
    return null;
  }
}

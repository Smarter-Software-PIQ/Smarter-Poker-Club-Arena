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
 *      outside_domain, unavailable), `shadow_receipt_dropped` when the client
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

/** Pure: classify one validated FAST decision. Never throws. */
export function classifyHorsePolicyDecision(
  gameState: { gameVariant?: unknown; gameMode?: unknown; ante?: unknown } | null | undefined,
  decision: HorseDecision | null | undefined,
  context: HorsePolicyLedgerContext = {}
): HorsePolicyLedgerObservation {
  const variant = horseLedgerVariant(gameState?.gameVariant ?? 'nlh');
  const format: LedgerFormat = gameState?.gameMode === 'cash' ? 'cash' : 'tournament';
  const ownership = decision?.policyOwnership as
    | { outcome?: unknown; mode?: unknown; reason?: unknown }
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
  const mode = typeof ownership?.mode === 'string' ? ownership.mode : null;
  const ante = Number((gameState as { ante?: unknown } | null | undefined)?.ante ?? 0);
  const outcome = (
    rawOutcome === 'outside_domain' &&
    (reason === 'multiboard_owned_by_phase13' ||
      (mode === 'shadow' &&
        reason === 'depth_or_ante_outside_pack' &&
        format === 'cash' &&
        ante > 0))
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
  gameState: { gameVariant?: unknown; gameMode?: unknown; ante?: unknown } | null | undefined,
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

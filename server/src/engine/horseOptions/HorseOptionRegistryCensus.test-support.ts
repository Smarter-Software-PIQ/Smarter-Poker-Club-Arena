/**
 * THE NAMES EVERY OPTION REGISTRY HOLDS, AND THE ONES THE DECLARATIONS ADD (2026-12-10, lead-18 registry-split).
 *
 * Read by the declaration laws (aNewOptionDeclaresItselfInItsOwnFile.law.test.ts), the frozen-names generator
 * (server/scripts/gen-horse-option-legacy-registry-names.ts) and the identity dump
 * (server/scripts/dump-horse-option-registries.ts). Never imported by the engine at run time.
 *
 * For every registry an option used to edit, `registryNames()` gives the names it holds now and
 * `declaredRegistryNames(declarations)` the names the declarations add to it, by the same rule the registry module
 * applies. The legacy part of a registry is the first minus the second; it is FROZEN: legacyRegistryNames.json.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LEAGUE_MATCHUPS } from '../../benchmark/HorseLeague.js';
import { HORSE_DATA_LEDGER, OPTION_ACTED_RECEIPTS_DECLARED } from '../HorseDataLedger.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
  LEGACY_HAND_RECEIPT_OPTION_SET,
} from '../HorseHandOptionReceipts.js';
import { OMAHA_OPTION_GAME_SCOPE_OPTIONS } from '../HorseOmahaOptionGameScope.js';
import { OMAHA_OPTION_BASIS, OMAHA_REFERENCE_RULE_BASIS } from '../HorseOmahaRuleBasis.js';
import { OMAHA_OPTION_CLASSES } from '../HorseOmahaRuleSites.js';
import { OPTION_COST_LAWS } from '../HorseOptionCostProof.js';
import { OPTION_SHADOW_STAGE } from '../HorseOptionShadowStage.js';
import {
  OPTION_SWITCH_RELEASE_DEFAULT_CODE,
  OPTION_SWITCH_RELEASE_DEFAULT_OFF,
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
} from '../HorseOptionSwitch.js';
import { HORSE_REFERENCE_DECISION_SOURCE_REASONS } from '../HorseReferenceDecisionSources.js';
import type { HorseOptionDeclaration } from './HorseOptionDeclarations.js';

/** The registries an option used to edit, in the order the census reports them. */
export const OPTION_REGISTRIES = Object.freeze([
  'ledgerFlags',
  'ledgerReceipts',
  'releaseDefaultOn',
  'releaseDefaultOff',
  'releaseDefaultCode',
  'actedReceiptsDeclared',
  'handRuleReceipts',
  'handReceiptOptions',
  'omahaGameScope',
  'omahaOptionBasis',
  'omahaReferenceRuleBasis',
  'omahaOptionClasses',
  'optionCostLaws',
  'optionShadowStage',
  'leagueMatchups',
  'referenceDecisionSources',
  'horseDecideOptsFields',
] as const);
export type OptionRegistry = (typeof OPTION_REGISTRIES)[number];

/** Where each registry lives (for the law's repair message). */
export const OPTION_REGISTRY_HOME: Readonly<Record<OptionRegistry, string>> = Object.freeze({
  ledgerFlags: 'HorseDataLedger.ts HORSE_DATA_LEDGER flag()',
  ledgerReceipts: 'HorseDataLedger.ts HORSE_DATA_LEDGER receipt()',
  releaseDefaultOn: 'HorseOptionSwitch.ts OPTION_SWITCH_RELEASE_DEFAULT_ON',
  releaseDefaultOff: 'HorseOptionSwitch.ts OPTION_SWITCH_RELEASE_DEFAULT_OFF',
  releaseDefaultCode: 'HorseOptionSwitch.ts OPTION_SWITCH_RELEASE_DEFAULT_CODE',
  actedReceiptsDeclared: 'HorseDataLedger.ts OPTION_ACTED_RECEIPTS_DECLARED',
  handRuleReceipts: 'HorseHandOptionReceipts.ts HAND_OPTION_RULE_RECEIPTS',
  handReceiptOptions: 'HorseHandOptionReceipts.ts HAND_OPTION_RECEIPT_OPTIONS',
  omahaGameScope: 'HorseOmahaOptionGameScope.ts OMAHA_OPTION_GAME_SCOPE_OPTIONS',
  omahaOptionBasis: 'HorseOmahaRuleBasis.ts OMAHA_OPTION_BASIS',
  omahaReferenceRuleBasis: 'HorseOmahaRuleBasis.ts OMAHA_REFERENCE_RULE_BASIS',
  omahaOptionClasses: 'HorseOmahaRuleSites.ts OMAHA_OPTION_CLASSES',
  optionCostLaws: 'HorseOptionCostProof.ts OPTION_COST_LAWS',
  optionShadowStage: 'HorseOptionShadowStage.ts OPTION_SHADOW_STAGE',
  leagueMatchups: 'benchmark/HorseLeague.ts LEAGUE_MATCHUPS',
  referenceDecisionSources:
    'HorseReferenceDecisionSources.ts HORSE_REFERENCE_DECISION_SOURCE_REASONS',
  horseDecideOptsFields: 'HorseLogic.ts interface HorseDecideOpts',
});

/** The field names of `interface HorseDecideOpts` in HorseLogic.ts source text (its own body, not augmentations). */
export function horseDecideOptsFieldNames(horseLogicSource: string): string[] {
  const start = horseLogicSource.indexOf('export interface HorseDecideOpts {');
  if (start < 0) throw new Error('interface HorseDecideOpts not found in HorseLogic.ts');
  const end = horseLogicSource.indexOf('\n}\n', start);
  const body = horseLogicSource.slice(start, end);
  return [...body.matchAll(/^ {2}(?:readonly )?([A-Za-z_][A-Za-z0-9_]*)\??\s*:/gm)].map(
    (m) => m[1]!
  );
}

const HORSE_LOGIC = fileURLToPath(new URL('../HorseLogic.ts', import.meta.url));

/** The names each registry holds now (in registry order). */
export function registryNames(
  horseLogicSource: string = readFileSync(HORSE_LOGIC, 'utf8')
): Record<OptionRegistry, string[]> {
  return {
    ledgerFlags: HORSE_DATA_LEDGER.filter((e) => e.kind === 'flag').map((e) => e.key),
    ledgerReceipts: HORSE_DATA_LEDGER.filter((e) => e.kind === 'receipt').map((e) => e.key),
    releaseDefaultOn: [...OPTION_SWITCH_RELEASE_DEFAULT_ON],
    releaseDefaultOff: [...OPTION_SWITCH_RELEASE_DEFAULT_OFF],
    releaseDefaultCode: [...OPTION_SWITCH_RELEASE_DEFAULT_CODE],
    actedReceiptsDeclared: Object.keys(OPTION_ACTED_RECEIPTS_DECLARED),
    handRuleReceipts: Object.keys(HAND_OPTION_RULE_RECEIPTS),
    handReceiptOptions: [...HAND_OPTION_RECEIPT_OPTIONS],
    omahaGameScope: [...OMAHA_OPTION_GAME_SCOPE_OPTIONS],
    omahaOptionBasis: Object.keys(OMAHA_OPTION_BASIS),
    omahaReferenceRuleBasis: Object.keys(OMAHA_REFERENCE_RULE_BASIS),
    omahaOptionClasses: Object.keys(OMAHA_OPTION_CLASSES),
    optionCostLaws: Object.keys(OPTION_COST_LAWS),
    optionShadowStage: Object.keys(OPTION_SHADOW_STAGE),
    leagueMatchups: LEAGUE_MATCHUPS.map((m) => m.name),
    referenceDecisionSources: Object.keys(HORSE_REFERENCE_DECISION_SOURCE_REASONS),
    horseDecideOptsFields: horseDecideOptsFieldNames(horseLogicSource),
  };
}

/** The names the declarations add to each registry, by the rule each registry module applies (in its order). */
export function declaredRegistryNames(
  declarations: readonly HorseOptionDeclaration[]
): Record<OptionRegistry, string[]> {
  const options = declarations.filter((d) => d.kind === 'option');
  const named = (pick: (d: HorseOptionDeclaration) => boolean) =>
    options.filter(pick).map((d) => d.name);
  return {
    ledgerFlags: options.map((d) => d.name),
    ledgerReceipts: declarations.flatMap((d) => d.ledger.receipts.map((r) => r.key)),
    releaseDefaultOn: named((d) => d.releaseDefault === 'on'),
    releaseDefaultOff: named((d) => d.releaseDefault === 'off'),
    releaseDefaultCode: named((d) => d.releaseDefault === 'code'),
    actedReceiptsDeclared: named((d) => d.actedReceipts !== undefined),
    handRuleReceipts: declarations.flatMap((d) => [...(d.handReceipts?.ruleReceipts ?? [])]),
    handReceiptOptions: [
      ...new Set(
        declarations
          .filter(
            (d) => d.handReceipts !== undefined && !LEGACY_HAND_RECEIPT_OPTION_SET.has(d.name)
          )
          .map((d) => d.name)
      ),
    ],
    omahaGameScope: named((d) => d.omahaGameScope === true),
    omahaOptionBasis: named((d) => d.omahaBasis !== undefined),
    omahaReferenceRuleBasis: declarations.flatMap((d) =>
      Object.keys(d.omahaReferenceRuleBasis ?? {})
    ),
    omahaOptionClasses: named((d) => d.omahaClass !== undefined),
    // an amendment may add a cost law to a legacy option that has none (2026-12-27)
    optionCostLaws: declarations.filter((d) => d.costLaw !== undefined).map((d) => d.name),
    optionShadowStage: named((d) => d.shadowStage !== undefined),
    leagueMatchups: declarations.flatMap((d) => (d.league ?? []).map((m) => m.name)),
    referenceDecisionSources: declarations.flatMap((d) => [
      d.file,
      ...Object.keys(d.referenceDecisionSources ?? {}),
    ]),
    horseDecideOptsFields: [],
  };
}

/** Each registry's legacy names: what it holds minus what the declarations add (order kept). */
export function legacyRegistryNames(
  now: Record<OptionRegistry, string[]>,
  declared: Record<OptionRegistry, string[]>
): Record<OptionRegistry, string[]> {
  const out = {} as Record<OptionRegistry, string[]>;
  for (const r of OPTION_REGISTRIES) {
    const d = new Set(declared[r]);
    out[r] = now[r].filter((n) => !d.has(n));
  }
  return out;
}

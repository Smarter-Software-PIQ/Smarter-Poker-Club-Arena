/**
 * Prints every Horse option registry, in order, as one canonical JSON document (2026-12-10, registry-split). Used to
 * prove that the declared-file path changes nothing when no option is declared: run it on origin/main and on the
 * branch and compare the bytes (sha256). It imports only names that exist on main before the path, so the same file
 * runs on both. A function value (a shadow stage's eligibility check) prints as its name.
 *
 *   npx tsx scripts/dump-horse-option-registries.ts > /tmp/registries.json     (from server/)
 */
import { LEAGUE_MATCHUPS } from '../src/benchmark/HorseLeague.js';
import {
  HORSE_DATA_LEDGER,
  OPTION_ACTED_RECEIPTS_DECLARED,
} from '../src/engine/HorseDataLedger.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from '../src/engine/HorseHandOptionReceipts.js';
import { OMAHA_OPTION_GAME_SCOPE_OPTIONS } from '../src/engine/HorseOmahaOptionGameScope.js';
import {
  OMAHA_OPTION_BASIS,
  OMAHA_REFERENCE_RULE_BASIS,
  OMAHA_SHARED_OPTION_BASIS,
} from '../src/engine/HorseOmahaRuleBasis.js';
import { OMAHA_OPTION_CLASSES } from '../src/engine/HorseOmahaRuleSites.js';
import { optionActedReceiptsJson } from '../src/engine/HorseOptionActedReceipts.js';
import { OPTION_COST_LAWS } from '../src/engine/HorseOptionCostProof.js';
import { OPTION_SHADOW_STAGE } from '../src/engine/HorseOptionShadowStage.js';
import {
  OPTION_SWITCH_REGISTRY,
  OPTION_SWITCH_RELEASE_DEFAULT_CODE,
  OPTION_SWITCH_RELEASE_DEFAULT_OFF,
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
} from '../src/engine/HorseOptionSwitch.js';
import { HORSE_REFERENCE_DECISION_SOURCE_REASONS } from '../src/engine/HorseReferenceDecisionSources.js';

const dump = {
  HORSE_DATA_LEDGER,
  OPTION_ACTED_RECEIPTS_DECLARED,
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
  OPTION_SWITCH_RELEASE_DEFAULT_OFF,
  OPTION_SWITCH_RELEASE_DEFAULT_CODE,
  OPTION_SWITCH_REGISTRY,
  HAND_OPTION_RULE_RECEIPTS,
  HAND_OPTION_RECEIPT_OPTIONS,
  OMAHA_OPTION_GAME_SCOPE_OPTIONS,
  OMAHA_OPTION_BASIS,
  OMAHA_SHARED_OPTION_BASIS,
  OMAHA_REFERENCE_RULE_BASIS,
  OMAHA_OPTION_CLASSES,
  OPTION_COST_LAWS,
  OPTION_SHADOW_STAGE,
  LEAGUE_MATCHUPS,
  HORSE_REFERENCE_DECISION_SOURCE_REASONS,
  ACTED_RECEIPTS_JSON: optionActedReceiptsJson(OPTION_SWITCH_REGISTRY),
};
process.stdout.write(
  JSON.stringify(
    dump,
    (_k, v: unknown) =>
      typeof v === 'function' ? `[function ${(v as { name: string }).name}]` : v,
    1
  ) + '\n',
  // the league module opens a database client that keeps the process alive: leave once the dump is written
  () => process.exit(0)
);

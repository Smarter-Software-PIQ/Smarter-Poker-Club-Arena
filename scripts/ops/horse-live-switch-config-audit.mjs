#!/usr/bin/env node
/**
 * Live Switch Non-Empty Config & Human-Only Measured-Table Offline Snapshot Audit (read-only).
 *
 * Verifies against `docs/horse-option-switch-state.json`, `server/src/engine/HorseOptionSwitch.ts`,
 * `server/src/engine/horseOptions/declared/*.json`, `scripts/ops/horse-option-acted-receipts.json` (+ `.d/`),
 * and `docs/horse-measured-tables.json`:
 *
 *   (a) Every option marked `on` (or `on_shadow`) in `docs/horse-option-switch-state.json`:
 *       - is registered in the live option switch registry,
 *       - is NOT `off-only` (`OPTION_SWITCH_OFF_ONLY` or pattern hold),
 *       - is NOT `hard-forbidden` (`OPTION_SWITCH_REFUSED`, pattern hold, or `OPTION_SWITCH_NOT_A_SWITCH`),
 *       - declares non-empty acted telemetry receipts (`keys` or `prefixes`), or is a declared input option
 *         carrying non-empty per-decision `handReceipts.ruleReceipts` with an explicit `actedReceipts.none`
 *         explanation, unless on the closed legacy/style/timing/plumbing exemption list
 *         (`LEGACY_ACTED_RECEIPT_EXEMPTIONS`),
 *       - does NOT rely on a required runtime row/setting list that is empty, unless intentionally empty
 *         and explicitly documented (`INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS`, such as
 *         `omahaBlanketRowsOffInPlo45Cash`, whose `horse.blanketRowOffInPlo45Cash.*` rows default to 0 so
 *         it remains a clean dormant gate until an individual blanket row is published).
 *   (b) Every people-measured prior table (`whose: 'people'` or `'people-answering'`) carries people-only
 *       provenance (`horseShare === 0`, or `null` only on grandfathered frozen pre-2026-12-20 tables; never
 *       `horseShare > 0`), and no new measured table uses mixed Horse+person population pooling
 *       (`whose: 'pooled'`, or `whose: 'mixed'` with a `'pooled'` part or without `keptApartBy`) outside
 *       the closed grandfathered frozen exemptions.
 *
 * Usage:
 *   node scripts/ops/horse-live-switch-config-audit.mjs [--json]
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  declaredHorseOptions,
  readActedReceiptsTable,
  readDeclaredHorseOptions,
} from './horse-option-declarations.mjs';
import {
  MEASURED_TABLES_FILE,
  allMeasuredTables,
  declaredMeasuredTables,
  measuredTableProblems,
  parseMeasuredTables,
} from './horse-measured-tables-lib.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export const SWITCH_STATE_PATH = 'docs/horse-option-switch-state.json';
export const HORSE_OPTION_SWITCH_PATH = 'server/src/engine/HorseOptionSwitch.ts';
export const HORSE_FEATURE_AUTHORITY_PATH = 'server/src/engine/HorseFeatureAuthority.ts';
export const LEGACY_REGISTRY_NAMES_PATH = 'server/src/engine/horseOptions/legacyRegistryNames.json';
export const RUNTIME_SETTINGS_REGISTRY_PATH = 'server/src/engine/runtimeSettings/registry.ts';
export const OMAHA_GAME_SCOPE_PATH = 'server/src/engine/HorseOmahaOptionGameScope.ts';
export const OMAHA_BLANKET_ROWS_OFF_PATH = 'server/src/engine/HorseOmahaBlanketRowsOffInPlo45Cash.ts';
export const VPIP_TEN_HAND_GAMES_PATH = 'server/src/engine/HorseVpipFloorTenHandWindowGames.ts';
export const SPIN_BOARD_RETIREMENT_PATH = 'server/src/services/spinBoardRetirement.ts';

/**
 * Seven legacy style options carried by StyleSwitchHolder (HorseStyleSwitch.ts).
 */
export const STYLE_SWITCH_OPTION_NAMES = Object.freeze([
  'styleValueBettorNotManiac',
  'styleBigBetHonesty',
  'styleRaiseRespect',
  'styleTightReRaiserRespect',
  'styleFoldRatePreRepair',
  'styleValueExtraction',
  'styleFoldBluff',
]);

/**
 * Closed legacy/style/timing/plumbing exemption list for `on` options that emit no per-decision acted action-change
 * receipt key of their own. May only shrink; no new option may be added here.
 */
export const LEGACY_ACTED_RECEIPT_EXEMPTIONS = Object.freeze({
  holdemProfileCompletenessCap:
    'legacy observer-read completeness cap (switched on 2026-11-16, audit #57): adjusts profile read view before decision without an action-change receipt',
  horseActionTimeIsPublicOnly:
    'public-only think-time option (switched on 2026-11-16, audit #20): changes thinkTime only, never the decided poker action',
  omahaOpponentLifetimeHud:
    'lifetime HUD store loader gate (switched on 2026-11-24, audit #194): arms profile loading; decision-side firing is gated by omahaOpponentLifetimeHudDecides',
  omahaStrategyInTournaments:
    'legacy tournament scope gate (switched on 2026-11-16, audit #44, releaseDefault code): gates Omaha tournament strategy routing rather than a single rule receipt',
  styleLongShownMemory:
    'legacy observer-read memory window gate (switched on 2026-11-16, audit #61): widens shown-hand read window in workerRuntime.readViewOpts',
});

/**
 * Options whose runtime action depends on a list of `1`-valued runtime setting keys (`settingPrefix*`).
 * `requiresNonEmptyToAct: true` means an empty runtime list leaves the `on` switch a no-op; if not listed in
 * `INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS`, the audit flags an error.
 */
export const OPTION_RUNTIME_SETTING_LIST_SPECS = Object.freeze({
  omahaBlanketRowsOffInPlo45Cash: Object.freeze({
    settingPrefix: 'horse.blanketRowOffInPlo45Cash.',
    optsField: 'omahaBlanketRowsOffList',
    requiresNonEmptyToAct: true,
    description:
      'per-rule PLO4/PLO5 cash blanket-row off list (1-at-a-time runtime settings under horse.blanketRowOffInPlo45Cash.<option>)',
  }),
  holdemBlanketRulesOff: Object.freeze({
    settingPrefix: 'horse.holdemBlanketRuleOff.',
    optsField: 'holdemBlanketRulesOffList',
    requiresNonEmptyToAct: true,
    description:
      'per-rule Holdem blanket-rule off list (1-at-a-time runtime settings under horse.holdemBlanketRuleOff.<option>)',
  }),
  vpipFloorLimpOnlyTenHandWindow: Object.freeze({
    settingPrefix: 'horse.vpipFloorTenHandWindowGame.',
    optsField: 'vpipFloorLimpOnlyTenHandWindowGames',
    requiresNonEmptyToAct: false,
    description:
      'optional variant narrowing list: when empty at compiled defaults, vpipFloorLimpOnlyTenHandWindow acts in all supported ten-hand floored cash games',
  }),
});

/**
 * Options whose runtime row/setting list is intentionally empty at compiled defaults, documented cleanly so
 * operators see exact dormant-gate status without false failures while catching any unintended empty list.
 */
export const INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS = Object.freeze({
  omahaBlanketRowsOffInPlo45Cash: Object.freeze({
    status: 'intentionally_empty_at_compiled_defaults',
    reason:
      'Switch is ON (audit #174) to arm the PLO4/PLO5 cash blanket-off channel while compiled defaults keep every horse.blanketRowOffInPlo45Cash.<option> at 0; individual blanket rows are disabled 1-at-a-time via runtime settings without an engine cutover.',
  }),
});

/**
 * Pre-existing declared `pooled` tables locked in `server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts`
 * (`POPULATION_UNTESTED` / `POPULATION_REFUTED`) before this law. Frozen ceiling: may only shrink, never grow,
 * and none of their options may be switched `on` or `on_shadow`.
 */
export const GRANDFATHERED_DECLARED_POOLED_TABLES = Object.freeze([
  'src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts',
  'src/engine/HorseOmahaRiverWhoContinuesByPotTables.json',
  'src/engine/HorseOmahaRiverWhoContinuesTables.json',
  'src/engine/HorsePlo6RiverShownRangeTables.json',
]);

/**
 * Pre-existing declared `mixed` tables locked in `server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts`
 * (`POPULATION_UNTESTED` / `POPULATION_REFUTED`, all OFF) before `parts` / `keptApartBy` existed. Frozen ceiling:
 * may only shrink, never grow, and none of their options may be switched `on` or `on_shadow`.
 */
export const GRANDFATHERED_DECLARED_MIXED_TABLES = Object.freeze([
  'src/engine/HorseAllInOrFoldRanges.data.ts',
  'src/engine/HorseHoldemTournamentAllInAnswers.data.ts',
  'src/engine/HorseHoldemTournamentBigBlindCall.data.ts',
  'src/engine/HorseHoldemTournamentColdCallBehind.data.ts',
  'src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts',
  'src/engine/HorseSatelliteSeatPrice.data.ts',
]);

const OFF_ONLY_NAME_PATTERNS = [
  [/steal/i, 'owner hold: blind steal pattern'],
  [/all[-_]?in[-_]?or[-_]?fold|(^|[^a-z])aof/i, 'owner hold: All-In-Or-Fold widening pattern'],
];

const HARD_FORBIDDEN_PATTERNS = [
  [/pillar/i, 'owner hold: Pillar 2'],
  [/^phase\d/i, 'phase pack: worker-owned phase authority'],
  [/held[-_]?out|holdout/i, 'owner hold: held-out packs'],
  [/v31|(^|[^a-z0-9])r[78]($|[^a-z0-9])|round[78]/i, 'owner hold: R7/R8 solver rounds'],
  [/leak[-_]?map/i, 'owner hold: leak maps'],
];

const HELD_PATTERN_OFF_ONLY_ALLOWLIST = new Set(['gtoV31CellContractV3Serving']);

/**
 * Extract object-literal property keys or array string elements for a top-level `export const <varName>`
 * in `HorseOptionSwitch.ts` using TypeScript AST so comments or formatting never mislead offline checks.
 */
export function parseSwitchMapFromSource(sourceText, extraConstSourceTexts = []) {
  const sf = ts.createSourceFile(
    'HorseOptionSwitch.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const unwrap = (node) => {
    let cur = node;
    while (cur) {
      if (
        ts.isCallExpression(cur) &&
        ts.isPropertyAccessExpression(cur.expression) &&
        ts.isIdentifier(cur.expression.expression) &&
        cur.expression.expression.text === 'Object' &&
        cur.expression.name.text === 'freeze' &&
        cur.arguments.length === 1
      ) {
        cur = cur.arguments[0];
      } else if (
        ts.isAsExpression(cur) ||
        ts.isParenthesizedExpression(cur) ||
        (ts.isSatisfiesExpression && ts.isSatisfiesExpression(cur))
      ) {
        cur = cur.expression;
      } else {
        break;
      }
    }
    return cur;
  };
  const keyText = (nameNode) => {
    if (!nameNode) return null;
    if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode)) return nameNode.text;
    return null;
  };
  const extractArrayStrings = (node) => {
    const n = unwrap(node);
    if (!n || !ts.isArrayLiteralExpression(n)) return [];
    const out = [];
    for (const el of n.elements) {
      const u = unwrap(el);
      if (u && ts.isStringLiteral(u)) out.push(u.text);
    }
    return out;
  };
  const constDecls = new Map();
  const collectConsts = (sourceFile) => {
    for (const stmt of sourceFile.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          constDecls.set(decl.name.text, decl.initializer);
        }
      }
    }
  };
  for (const extra of extraConstSourceTexts) {
    collectConsts(
      ts.createSourceFile(
        'extra.ts',
        String(extra ?? ''),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS
      )
    );
  }
  collectConsts(sf);
  const extractObjectKeys = (varName) => {
    const init = unwrap(constDecls.get(varName));
    const keys = new Set();
    if (!init || !ts.isObjectLiteralExpression(init)) return keys;
    for (const prop of init.properties) {
      if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
        const k = keyText(prop.name);
        if (k) keys.add(k);
      } else if (ts.isSpreadAssignment(prop)) {
        // Handle `...Object.fromEntries(OPTION_SWITCH_PLUMBING.map(...))` or inline array `.map(...)`
        const expr = unwrap(prop.expression);
        if (
          expr &&
          ts.isCallExpression(expr) &&
          expr.arguments.length === 1 &&
          ts.isCallExpression(expr.arguments[0])
        ) {
          const mapCall = expr.arguments[0];
          if (ts.isPropertyAccessExpression(mapCall.expression)) {
            const target = unwrap(mapCall.expression.expression);
            if (target && ts.isIdentifier(target) && constDecls.has(target.text)) {
              for (const s of extractArrayStrings(constDecls.get(target.text))) keys.add(s);
            } else if (target && ts.isArrayLiteralExpression(target)) {
              for (const s of extractArrayStrings(target)) keys.add(s);
            }
          }
        }
      }
    }
    return keys;
  };

  return {
    offOnlyNames: extractObjectKeys('OPTION_SWITCH_OFF_ONLY'),
    refusedNames: extractObjectKeys('OPTION_SWITCH_REFUSED'),
    notASwitchNames: extractObjectKeys('OPTION_SWITCH_NOT_A_SWITCH'),
  };
}

function extractStringArrayConstFromSource(sourceText, constName) {
  const sf = ts.createSourceFile(
    'source.ts',
    String(sourceText ?? ''),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const unwrap = (node) => {
    let cur = node;
    while (cur) {
      if (
        ts.isCallExpression(cur) &&
        ts.isPropertyAccessExpression(cur.expression) &&
        ts.isIdentifier(cur.expression.expression) &&
        cur.expression.expression.text === 'Object' &&
        cur.expression.name.text === 'freeze' &&
        cur.arguments.length === 1
      ) {
        cur = cur.arguments[0];
      } else if (
        ts.isAsExpression(cur) ||
        ts.isParenthesizedExpression(cur) ||
        (ts.isSatisfiesExpression && ts.isSatisfiesExpression(cur))
      ) {
        cur = cur.expression;
      } else {
        break;
      }
    }
    return cur;
  };
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== constName || !decl.initializer)
        continue;
      const arr = unwrap(decl.initializer);
      if (!arr || !ts.isArrayLiteralExpression(arr)) return [];
      const out = [];
      for (const el of arr.elements) {
        const u = unwrap(el);
        if (u && ts.isStringLiteral(u)) out.push(u.text);
        // a whole-number list (the Spin board buy-in ladder) reads as its digits
        else if (u && ts.isNumericLiteral(u)) out.push(u.text.replace(/_/g, ''));
      }
      return out;
    }
  }
  return [];
}

/**
 * Parse compiled default values `{ [settingKey]: compiledDefault }` from `runtimeSettings/registry.ts`
 * and its three leaf registries so offline snapshot audits match `COMPILED_RUNTIME_SETTINGS.values` 100%.
 */
export function parseCompiledRuntimeSettingsFromSource(
  registrySource,
  {
    omahaGameScopeSource = '',
    omahaBlanketRowsOffSource = '',
    vpipTenHandGamesSource = '',
    spinBoardRetirementSource = '',
    declaredGameScopeOptions = [],
  } = {}
) {
  const values = {};
  const sf = ts.createSourceFile(
    'registry.ts',
    String(registrySource ?? ''),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const evalNum = (node) => {
    if (!node) return null;
    if (ts.isNumericLiteral(node)) return Number(node.text.replace(/_/g, ''));
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand)
    ) {
      return -Number(node.operand.text.replace(/_/g, ''));
    }
    return null;
  };
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      let keyVal = null;
      let defVal = null;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const propName =
          ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
        if (propName === 'key' && ts.isStringLiteral(prop.initializer)) {
          keyVal = prop.initializer.text;
        } else if (propName === 'compiledDefault' || propName === 'defaultValue') {
          defVal = evalNum(prop.initializer);
        }
      }
      if (keyVal !== null && defVal !== null) {
        values[keyVal] = defVal;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const scopeOpts = [
    ...extractStringArrayConstFromSource(omahaGameScopeSource, 'OMAHA_OPTION_GAME_SCOPE_OPTIONS'),
    ...declaredGameScopeOptions,
  ];
  for (const opt of scopeOpts) {
    if (!Object.hasOwn(values, `horse.omahaGameScope.${opt}`)) {
      values[`horse.omahaGameScope.${opt}`] = 0;
    }
  }
  for (const opt of extractStringArrayConstFromSource(
    omahaBlanketRowsOffSource,
    'OMAHA_BLANKET_ROWS_OFF_REGISTRY'
  )) {
    if (!Object.hasOwn(values, `horse.blanketRowOffInPlo45Cash.${opt}`)) {
      values[`horse.blanketRowOffInPlo45Cash.${opt}`] = 0;
    }
  }
  for (const game of extractStringArrayConstFromSource(
    vpipTenHandGamesSource,
    'VPIP_FLOOR_TEN_HAND_WINDOW_GAMES'
  )) {
    if (!Object.hasOwn(values, `horse.vpipFloorTenHandWindowGame.${game}`)) {
      values[`horse.vpipFloorTenHandWindowGame.${game}`] = 0;
    }
  }
  // one retirement key per house Spin board: speed x game x buy-in (services/spinBoardRetirement.ts)
  const spinList = (name) => extractStringArrayConstFromSource(spinBoardRetirementSource, name);
  for (const speed of spinList('SPIN_BOARD_SPEED_KEYS')) {
    for (const variant of spinList('SPIN_BOARD_VARIANT_KEYS')) {
      for (const buyIn of spinList('SPIN_BOARD_BUYIN_LADDER')) {
        const key = `spinBoard.retired.${speed}.${variant}.${buyIn}`;
        if (!Object.hasOwn(values, key)) values[key] = 0;
      }
    }
  }
  return values;
}

export function loadLiveSwitchAuditInputs(repoRoot = REPO_ROOT) {
  const switchState = JSON.parse(readFileSync(join(repoRoot, SWITCH_STATE_PATH), 'utf8'));
  const switchSource = readFileSync(join(repoRoot, HORSE_OPTION_SWITCH_PATH), 'utf8');
  const featureAuthPath = join(repoRoot, HORSE_FEATURE_AUTHORITY_PATH);
  const extraConstSources = existsSync(featureAuthPath)
    ? [readFileSync(featureAuthPath, 'utf8')]
    : [];
  const parsedSwitch = parseSwitchMapFromSource(switchSource, extraConstSources);
  const legacyNames = JSON.parse(readFileSync(join(repoRoot, LEGACY_REGISTRY_NAMES_PATH), 'utf8'));
  const declaredOpts = declaredHorseOptions(repoRoot);
  const allDecls = readDeclaredHorseOptions(repoRoot);

  const ledgerFlags = new Set([
    ...STYLE_SWITCH_OPTION_NAMES,
    ...(legacyNames?.registries?.ledgerFlags ?? []),
    ...declaredOpts.map((d) => d.name),
  ]);

  const isHardForbidden = (name) => {
    if (parsedSwitch.refusedNames.has(name)) return 'OPTION_SWITCH_REFUSED';
    if (parsedSwitch.notASwitchNames.has(name)) return 'OPTION_SWITCH_NOT_A_SWITCH';
    for (const [pat, reason] of HARD_FORBIDDEN_PATTERNS) {
      if (pat.test(name) && !HELD_PATTERN_OFF_ONLY_ALLOWLIST.has(name)) return reason;
    }
    return null;
  };

  const isOffOnly = (name) => {
    if (STYLE_SWITCH_OPTION_NAMES.includes(name)) return null;
    if (parsedSwitch.offOnlyNames.has(name)) return 'OPTION_SWITCH_OFF_ONLY';
    for (const [pat, reason] of OFF_ONLY_NAME_PATTERNS) {
      if (pat.test(name)) return reason;
    }
    return null;
  };

  const registeredSwitchNames = new Set();
  for (const name of ledgerFlags) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(name)) continue;
    if (STYLE_SWITCH_OPTION_NAMES.includes(name)) {
      registeredSwitchNames.add(name);
      continue;
    }
    if (isHardForbidden(name) !== null) continue;
    registeredSwitchNames.add(name);
  }

  const actedReceipts = readActedReceiptsTable(repoRoot);
  const declaredInputRuleReceipts = {};
  for (const d of declaredOpts) {
    const ruleReceipts = d.handReceipts?.ruleReceipts;
    const noneReason = d.actedReceipts?.none;
    if (
      Array.isArray(ruleReceipts) &&
      ruleReceipts.length > 0 &&
      ruleReceipts.every((r) => typeof r === 'string' && r.trim().length > 0) &&
      typeof noneReason === 'string' &&
      noneReason.trim().length > 0
    ) {
      declaredInputRuleReceipts[d.name] = {
        ruleReceipts: [...ruleReceipts],
        none: noneReason,
      };
    }
  }
  const runtimeRegistryPath = join(repoRoot, RUNTIME_SETTINGS_REGISTRY_PATH);
  const readOpt = (rel) => {
    const p = join(repoRoot, rel);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  };
  const compiledRuntimeValues = existsSync(runtimeRegistryPath)
    ? parseCompiledRuntimeSettingsFromSource(readFileSync(runtimeRegistryPath, 'utf8'), {
        omahaGameScopeSource: readOpt(OMAHA_GAME_SCOPE_PATH),
        omahaBlanketRowsOffSource: readOpt(OMAHA_BLANKET_ROWS_OFF_PATH),
        vpipTenHandGamesSource: readOpt(VPIP_TEN_HAND_GAMES_PATH),
        spinBoardRetirementSource: readOpt(SPIN_BOARD_RETIREMENT_PATH),
        declaredGameScopeOptions: declaredOpts
          .filter((d) => d.omahaGameScope === true)
          .map((d) => d.name),
      })
    : {};

  const measuredRegistry = parseMeasuredTables(
    readFileSync(join(repoRoot, MEASURED_TABLES_FILE), 'utf8')
  );
  const declaredTables = declaredMeasuredTables(
    allDecls.map((d) => ({ file: d.file, json: d }))
  );

  return {
    switchState,
    registeredSwitchNames,
    offOnlyNames: parsedSwitch.offOnlyNames,
    refusedNames: parsedSwitch.refusedNames,
    notASwitchNames: parsedSwitch.notASwitchNames,
    isHardForbidden,
    isOffOnly,
    actedReceipts,
    declaredInputRuleReceipts,
    runtimeSettingValues: compiledRuntimeValues,
    measuredRegistry,
    declaredTables,
  };
}

/**
 * Pure offline verification of live switch config, acted receipts, runtime setting lists, and human-only priors.
 */
export function auditLiveSwitchConfigAndPriors(inputs) {
  const {
    switchState,
    registeredSwitchNames,
    offOnlyNames = new Set(),
    refusedNames = new Set(),
    notASwitchNames = new Set(),
    actedReceipts = {},
    declaredInputRuleReceipts = {},
    runtimeSettingValues = {},
    measuredRegistry = { frozen: [], tables: {} },
    declaredTables = {},
    intentionallyEmptyRuntimeLists = INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS,
    legacyActedExemptions = LEGACY_ACTED_RECEIPT_EXEMPTIONS,
    grandfatheredDeclaredPooled = GRANDFATHERED_DECLARED_POOLED_TABLES,
    grandfatheredDeclaredMixed = GRANDFATHERED_DECLARED_MIXED_TABLES,
  } = inputs;

  const checkHardForbidden = (name) => {
    if (inputs.isHardForbidden) {
      const r = inputs.isHardForbidden(name);
      if (r) return r;
    }
    if (refusedNames.has(name)) return 'OPTION_SWITCH_REFUSED';
    if (notASwitchNames.has(name)) return 'OPTION_SWITCH_NOT_A_SWITCH';
    for (const [pat, reason] of HARD_FORBIDDEN_PATTERNS) {
      if (pat.test(name) && !HELD_PATTERN_OFF_ONLY_ALLOWLIST.has(name)) return reason;
    }
    return null;
  };

  const checkOffOnly = (name) => {
    if (inputs.isOffOnly) {
      const r = inputs.isOffOnly(name);
      if (r) return r;
    }
    if (STYLE_SWITCH_OPTION_NAMES.includes(name)) return null;
    if (offOnlyNames.has(name)) return 'OPTION_SWITCH_OFF_ONLY';
    for (const [pat, reason] of OFF_ONLY_NAME_PATTERNS) {
      if (pat.test(name)) return reason;
    }
    return null;
  };

  const violations = [];
  const runtimeListStatuses = [];
  const rows = switchState?.rows ?? {};
  const liveStates = new Set(['on', 'on_shadow']);
  const liveOptionNames = Object.entries(rows)
    .filter(([, row]) => liveStates.has(row?.state))
    .map(([name]) => name)
    .sort();

  // (a) Live ON / ON_SHADOW option checks
  for (const option of liveOptionNames) {
    const state = rows[option]?.state;
    const forbiddenReason = checkHardForbidden(option);
    if (forbiddenReason) {
      violations.push({
        category: 'hard_forbidden_live_option',
        option,
        state,
        message: `${option} is marked "${state}" in ${SWITCH_STATE_PATH} but is hard-forbidden (${forbiddenReason})`,
      });
    }
    const offOnlyReason = checkOffOnly(option);
    if (offOnlyReason) {
      violations.push({
        category: 'off_only_live_option',
        option,
        state,
        message: `${option} is marked "${state}" in ${SWITCH_STATE_PATH} but is off-only (${offOnlyReason})`,
      });
    }
    if (!registeredSwitchNames.has(option)) {
      violations.push({
        category: 'unregistered_live_option',
        option,
        state,
        message: `${option} is marked "${state}" in ${SWITCH_STATE_PATH} but is not registered in OPTION_SWITCH_REGISTRY`,
      });
    }

    const receiptEntry = actedReceipts[option];
    const inputRuleEntry = declaredInputRuleReceipts[option];
    const hasDeclaredReceipts =
      (Boolean(receiptEntry) &&
        ((Array.isArray(receiptEntry.keys) && receiptEntry.keys.length > 0) ||
          (Array.isArray(receiptEntry.prefixes) && receiptEntry.prefixes.length > 0))) ||
      (Boolean(inputRuleEntry) &&
        Array.isArray(inputRuleEntry.ruleReceipts) &&
        inputRuleEntry.ruleReceipts.length > 0 &&
        typeof inputRuleEntry.none === 'string' &&
        inputRuleEntry.none.trim().length > 0);
    if (!hasDeclaredReceipts && !Object.hasOwn(legacyActedExemptions, option)) {
      violations.push({
        category: 'missing_acted_receipts',
        option,
        state,
        message: `${option} is marked "${state}" in ${SWITCH_STATE_PATH} without declared acted receipt keys/prefixes or declared input handReceipts.ruleReceipts (and is not on the closed legacy exemption list)`,
      });
    }

    if (Object.hasOwn(OPTION_RUNTIME_SETTING_LIST_SPECS, option)) {
      const spec = OPTION_RUNTIME_SETTING_LIST_SPECS[option];
      const activeKeys = Object.entries(runtimeSettingValues)
        .filter(([k, v]) => k.startsWith(spec.settingPrefix) && v === 1)
        .map(([k]) => k)
        .sort();
      const isEmpty = activeKeys.length === 0;
      const intentional = Object.hasOwn(intentionallyEmptyRuntimeLists, option)
        ? intentionallyEmptyRuntimeLists[option]
        : null;
      runtimeListStatuses.push({
        option,
        state,
        optsField: spec.optsField,
        settingPrefix: spec.settingPrefix,
        requiresNonEmptyToAct: spec.requiresNonEmptyToAct,
        activeCount: activeKeys.length,
        activeKeys,
        status: !isEmpty
          ? 'active_list_non_empty'
          : !spec.requiresNonEmptyToAct
            ? 'optional_narrowing_list_empty_acts_all_supported'
            : intentional
              ? intentional.status
              : 'unexpected_empty_runtime_list',
        note: intentional?.reason ?? spec.description,
      });
      if (isEmpty && spec.requiresNonEmptyToAct && !intentional) {
        violations.push({
          category: 'empty_runtime_setting_list',
          option,
          state,
          message: `${option} is marked "${state}" but its required runtime setting list (${spec.settingPrefix}*) has 0 enabled entries and is not documented as intentionally empty`,
        });
      }
    }
  }

  // (b) Human-only measured-table provenance & population pooling guard
  const frozenSet = new Set(measuredRegistry?.frozen ?? []);
  const grandfatheredDeclaredPooledSet = new Set(grandfatheredDeclaredPooled);
  const grandfatheredDeclaredMixedSet = new Set(grandfatheredDeclaredMixed);
  const combinedTables = allMeasuredTables(measuredRegistry, declaredTables);
  let checkedMeasuredTables = 0;
  let peopleOnlyTables = 0;

  for (const [tablePath, rec] of Object.entries(combinedTables).sort(([a], [b]) =>
    a < b ? -1 : 1
  )) {
    const schemaProblems = measuredTableProblems(tablePath, rec);
    for (const prob of schemaProblems) {
      violations.push({
        category: 'invalid_measured_table_record',
        table: tablePath,
        message: prob,
      });
    }
    if (!rec || rec.notMeasured !== undefined) continue;
    checkedMeasuredTables++;
    const isFrozenLegacy = frozenSet.has(tablePath) && !Object.hasOwn(declaredTables, tablePath);

    if (rec.whose === 'people' || rec.whose === 'people-answering') {
      peopleOnlyTables++;
      if (typeof rec.horseShare === 'number' && rec.horseShare > 0) {
        violations.push({
          category: 'contaminated_people_table',
          table: tablePath,
          message: `${tablePath} claims whose="${rec.whose}" (human-only prior) but records horseShare=${rec.horseShare} (> 0)`,
        });
      }
      if (!isFrozenLegacy && rec.horseShare !== 0) {
        violations.push({
          category: 'unverified_people_table_horse_share',
          table: tablePath,
          message: `${tablePath} is a non-frozen declared "${rec.whose}" table and must record horseShare: 0 (got ${JSON.stringify(rec.horseShare)})`,
        });
      }
    } else if (rec.whose === 'pooled') {
      const grandfathered = isFrozenLegacy || grandfatheredDeclaredPooledSet.has(tablePath);
      if (!grandfathered) {
        violations.push({
          category: 'forbidden_new_pooled_table',
          table: tablePath,
          message: `${tablePath} uses mixed Horse+person population fitting (whose="pooled"); new tables must be people-only`,
        });
      }
      if (!isFrozenLegacy) {
        const liveConsumers = (rec.options ?? []).filter((o) => liveStates.has(rows[o]?.state));
        if (liveConsumers.length > 0) {
          violations.push({
            category: 'live_option_reads_declared_pooled_table',
            table: tablePath,
            message: `${tablePath} is a declared pooled table read by live option(s): ${liveConsumers.join(', ')}`,
          });
        }
      }
    } else if (rec.whose === 'mixed') {
      const parts = Array.isArray(rec.parts) ? rec.parts : [];
      const hasPooledPart = parts.some((p) => p?.whose === 'pooled');
      const isGrandfatheredMixed =
        isFrozenLegacy || grandfatheredDeclaredMixedSet.has(tablePath);
      if (!isGrandfatheredMixed) {
        if (parts.length < 2) {
          violations.push({
            category: 'undeclared_mixed_table_parts',
            table: tablePath,
            message: `${tablePath} is a non-frozen mixed table without explicit parts separating people and Horses`,
          });
        }
        if (hasPooledPart) {
          violations.push({
            category: 'forbidden_new_mixed_pooled_part',
            table: tablePath,
            message: `${tablePath} is a non-frozen mixed table containing a pooled Horse+person part; people priors must be kept strictly apart`,
          });
        }
        if (!hasPooledPart && !rec.keptApartBy) {
          violations.push({
            category: 'missing_mixed_kept_apart_proof',
            table: tablePath,
            message: `${tablePath} is a non-frozen mixed table without keptApartBy proof`,
          });
        }
      } else if (!isFrozenLegacy) {
        const liveConsumers = (rec.options ?? []).filter((o) => liveStates.has(rows[o]?.state));
        if (liveConsumers.length > 0) {
          violations.push({
            category: 'live_option_reads_grandfathered_mixed_table',
            table: tablePath,
            message: `${tablePath} is a grandfathered declared mixed table without parts/keptApartBy proof read by live option(s): ${liveConsumers.join(', ')}`,
          });
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    asOfUtc: switchState?.asOfUtc ?? null,
    summary: {
      totalSwitchRows: Object.keys(rows).length,
      liveOptionCount: liveOptionNames.length,
      registeredOptionCount: registeredSwitchNames.size,
      checkedMeasuredTables,
      peopleOnlyTables,
      runtimeListOptionCount: runtimeListStatuses.length,
      violationCount: violations.length,
    },
    runtimeListStatuses,
    violations,
  };
}

export function formatLiveSwitchAuditText(report) {
  const lines = [
    `Horse Live Switch & Human-Only Prior Audit (${report.ok ? 'PASS' : 'FAIL'})`,
    `  Snapshot asOfUtc: ${report.asOfUtc ?? 'unknown'}`,
    `  Live options (on / on_shadow): ${report.summary.liveOptionCount} / ${report.summary.totalSwitchRows} snapshot rows (${report.summary.registeredOptionCount} registered switches)`,
    `  Measured tables checked: ${report.summary.checkedMeasuredTables} (${report.summary.peopleOnlyTables} people-only)`,
  ];
  if (report.runtimeListStatuses.length > 0) {
    lines.push('  Runtime row/setting list status for live options:');
    for (const s of report.runtimeListStatuses) {
      lines.push(
        `    - ${s.option} [${s.state}] (${s.settingPrefix}* -> ${s.optsField}): ${s.activeCount} active (${s.status})`
      );
      lines.push(`      ${s.note}`);
    }
  }
  if (report.violations.length > 0) {
    lines.push(`  Violations (${report.violations.length}):`);
    for (const v of report.violations) {
      lines.push(`    - [${v.category}] ${v.message}`);
    }
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    console.log('usage: node scripts/ops/horse-live-switch-config-audit.mjs [--json]');
    process.exit(0);
  }
  const unknown = args.filter((a) => a !== '--json');
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}`);
    process.exit(2);
  }
  const report = auditLiveSwitchConfigAndPriors(loadLiveSwitchAuditInputs(REPO_ROOT));
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatLiveSwitchAuditText(report));
  }
  process.exit(report.ok ? 0 : 1);
}

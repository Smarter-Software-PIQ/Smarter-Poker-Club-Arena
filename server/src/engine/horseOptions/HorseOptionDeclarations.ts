/**
 * AN OPTION DECLARES ITSELF IN ITS OWN FILE (2026-12-10, lead-18 worker registry-split, PR 1).
 *
 * WHY. Every new Horse option used to add lines at the same spot of about ten shared registries (the ledger, the
 * switch's release-default lists, the per-hand receipts, the Omaha game scope, rule basis and class, the cost laws,
 * the shadow stage, the league card, the reference decision sources, the acted-receipts json, the SecondLook census
 * and the Phase 12/13 closure counts). The repository merges by squash only, so two option pull requests cut from
 * the same main conflicted with each other, and each had to be re-merged after the one before it landed: one or two
 * per merge window (2026-12-10: four windows for one day's options). Root cause and guards:
 * docs/horse-root-causes.d/option-registries-were-shared-insertion-lines.md.
 *
 * WHAT. A NEW option declares itself in ONE file, server/src/engine/horseOptions/declared/<option>.json (an addition
 * to an existing option: <option>.<slug>.json with "kind": "amendment"). This module reads that directory ONCE, at
 * module load, synchronously: file names sorted, every file validated (schema, plain unique name, known release
 * default, states, games, streets, classes and bases), and any problem, a duplicate above all, stops the load with
 * every problem named. Every shared registry is its existing literal (FROZEN: legacyRegistryNames.json and
 * aNewOptionDeclaresItselfInItsOwnFile.law.test.ts) followed by the declared entries in name order, so adding an
 * option touches only its own files and two option branches merge cleanly in either order.
 *
 * NO I/O AFTER LOAD. The only file reads are in loadHorseOptionDeclarationsFromDisk, called once below at module
 * evaluation (boot, before any table deals). Everything this module exports afterwards is frozen data and pure
 * functions: nothing here is awaited, nothing is read on a decision.
 *
 * WHERE THE FILES ARE. The engine image holds src/ beside dist/ (server/Dockerfile COPY src/), as the math core's
 * tables do, so the directory is three levels above this module in both trees; under the root test suite (happy-dom,
 * no file URL) it is found from the working directory.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HORSE_OPTION_DECLARATION_SCHEMA = 'horse-option-declaration/v1';
/** The directory, relative to the server root. */
export const HORSE_OPTION_DECLARATIONS_DIR = 'src/engine/horseOptions/declared';

export type DeclaredReleaseDefault = 'off' | 'on' | 'code';
export type DeclaredBasis = string | Readonly<Record<string, unknown>>;
export type DeclaredShadowGame =
  | 4
  | 5
  | 'nlh_cash'
  | 'nlh_lightning'
  | 'nlh_tournament'
  | 'plo5_bomb_pot';
export type DeclaredSecondLookKind = 'calls' | 'methods' | 'assigns' | 'outside';

export interface DeclaredReceipt {
  readonly key: string;
  readonly consumer: string;
  readonly note: string;
  readonly since: string;
  readonly ratioOf?: string;
  readonly minRatio?: number;
}

export interface DeclaredLeagueMatchup {
  readonly name: string;
  readonly variant?: string;
  readonly a: Readonly<Record<string, unknown>>;
  readonly b: Readonly<Record<string, unknown>>;
  readonly [field: string]: unknown;
}

export interface HorseOptionDeclaration {
  /** The file, relative to the server root. */
  readonly file: string;
  readonly kind: 'option' | 'amendment';
  readonly name: string;
  readonly releaseDefault?: DeclaredReleaseDefault;
  readonly ledger: {
    readonly note?: string;
    readonly since?: string;
    readonly consumer?: string;
    readonly receipts: readonly DeclaredReceipt[];
  };
  readonly handReceipts?: { readonly ruleReceipts: readonly string[] };
  readonly omahaGameScope?: boolean;
  readonly omahaBasis?: DeclaredBasis;
  readonly omahaReferenceRuleBasis?: Readonly<Record<string, DeclaredBasis>>;
  readonly omahaClass?: {
    readonly cls: 'priced' | 'categorical' | 'open' | 'outside';
    readonly note: string;
  };
  readonly costLaw?: string;
  readonly shadowStage?: {
    readonly games: readonly DeclaredShadowGame[];
    readonly streets?: readonly string[];
    readonly companions?: readonly string[];
  };
  readonly actedReceipts?:
    | { readonly prefixes: readonly string[]; readonly unlessOn?: readonly string[] }
    | { readonly none: string };
  readonly league?: readonly DeclaredLeagueMatchup[];
  readonly referenceDecisionSources?: Readonly<Record<string, string>>;
  /** Every measured table (a .json / .data.ts the option prices on) with its fit window and whose play it measures
   *  (stale24 2026-12-20; checked in full by tests/a-measured-table-declares-its-fit-window.law.test.ts through
   *  scripts/ops/horse-measured-tables-lib.mjs). */
  readonly measuredTables?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly secondLookIsNotLive?: Readonly<
    Partial<Record<DeclaredSecondLookKind, Readonly<Record<string, readonly [number, string]>>>>
  >;
}

/** Known values, cross-checked against the registries by aNewOptionDeclaresItselfInItsOwnFile.law.test.ts. */
export const DECLARED_RELEASE_DEFAULTS: readonly DeclaredReleaseDefault[] = Object.freeze([
  'off',
  'on',
  'code',
]);
export const DECLARED_SHADOW_GAMES: readonly DeclaredShadowGame[] = Object.freeze([
  4,
  5,
  'plo5_bomb_pot',
  'nlh_cash',
  'nlh_lightning',
  'nlh_tournament',
]);
export const DECLARED_STREETS: readonly string[] = Object.freeze([
  'preflop',
  'flop',
  'turn',
  'river',
]);
export const DECLARED_OMAHA_CLASSES: readonly string[] = Object.freeze([
  'priced',
  'categorical',
  'open',
  'outside',
]);
/** The named pricing bases of HorseOmahaRuleBasis.ts an option may cite by name. */
export const DECLARED_OMAHA_BASIS_NAMES: readonly string[] = Object.freeze([
  'FACING_BET_EV',
  'BOMB_POT_CONTENDERS',
  'PRESUMPTION_MEASURED',
  'REALISED_CALL',
  'CARD_IMPACT',
  'PRICED_RAISE',
  'BET_EV',
  'MATH_CORE',
  'PREFLOP_PRICED',
  'RERAISED_POT_PRICED',
]);
export const DECLARED_SECOND_LOOK_KINDS: readonly DeclaredSecondLookKind[] = Object.freeze([
  'calls',
  'methods',
  'assigns',
  'outside',
]);

const PLAIN_NAME = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const RECEIPT_KEY = /^[a-z][a-z0-9_]{1,119}\*?$/;
const RECEIPT_PREFIX = /^[a-z][a-z0-9_]{2,99}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SOURCE_PATH = /^src\/[A-Za-z0-9_./-]+\.(?:ts|json)$/;
const LAW_PATH = /^[A-Za-z0-9_./-]+\.test\.ts$/;
const MIN_NOTE = 24;

const OPTION_FIELDS = new Set([
  'schema',
  'kind',
  'name',
  'releaseDefault',
  'ledger',
  'handReceipts',
  'omahaGameScope',
  'omahaBasis',
  'omahaReferenceRuleBasis',
  'omahaClass',
  'costLaw',
  'shadowStage',
  'actedReceipts',
  'league',
  'referenceDecisionSources',
  'measuredTables',
  'secondLookIsNotLive',
]);
/** What an amendment may add to an existing option: receipts and the lists keyed by receipt or file, never the
 *  option's own switch, scope, class, basis, stage or acted receipts. A COST LAW (2026-12-27) only to ADD one to a
 *  legacy option that has none: a legacy option that leaves off-only must prove its decision cost
 *  (aPricedOptionProvesItsDecisionCost), the legacy OPTION_COST_LAWS list is frozen, and until then no declared place
 *  held it. It never replaces or removes one: HorseOptionCostProof refuses an amendment's costLaw for an option that
 *  already has a cost law or an exemption, and two amendments may not both carry one for the same option. */
const AMENDMENT_FIELDS = new Set([
  'schema',
  'kind',
  'name',
  'ledger',
  'handReceipts',
  'costLaw',
  'omahaReferenceRuleBasis',
  'league',
  'referenceDecisionSources',
  'measuredTables',
  'secondLookIsNotLive',
]);

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown, min = 1): v is string =>
  typeof v === 'string' && v.trim().length >= min;
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v as object)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

function checkBasis(v: unknown, at: string, problems: string[]): void {
  if (typeof v === 'string') {
    if (!DECLARED_OMAHA_BASIS_NAMES.includes(v))
      problems.push(
        `${at}: unknown named basis ${v} (one of ${DECLARED_OMAHA_BASIS_NAMES.join(', ')})`
      );
    return;
  }
  if (!isObj(v)) {
    problems.push(`${at}: a basis is a name or an object`);
    return;
  }
  const kind = v.kind;
  if (kind === 'priced') {
    for (const f of ['range', 'equity', 'realization', 'price'])
      if (!isText(v[f])) problems.push(`${at}: a priced basis names its ${f}`);
  } else if (kind === 'exempt') {
    const ok = [
      'arithmetic_invariant',
      'legality',
      'owner_game_rule',
      'scope',
      'input',
      'other_game',
    ];
    if (!ok.includes(String(v.exemption)))
      problems.push(`${at}: unknown exemption ${String(v.exemption)}`);
    if (!isText(v.why)) problems.push(`${at}: an exempt basis says why`);
  } else if (kind === 'blanket' || kind === 'partly') {
    if (!strings(v.neutralisedBy)) problems.push(`${at}: neutralisedBy is a list of option names`);
    if (!isText(v.what)) problems.push(`${at}: a ${kind} basis says what decides by category`);
  } else if (kind === 'review') {
    if (!isText(v.why)) problems.push(`${at}: a review basis says why`);
  } else problems.push(`${at}: unknown basis kind ${String(kind)}`);
}

/**
 * Validate one declaration file's parsed JSON. Pure. Returns the declaration, or null with problems pushed.
 * `file` is the server-relative path; its stem must be the name (an option) or name.slug (an amendment).
 */
export function validateHorseOptionDeclaration(
  file: string,
  value: unknown,
  problems: string[]
): HorseOptionDeclaration | null {
  const start = problems.length;
  const at = file;
  if (!isObj(value)) {
    problems.push(`${at}: not a JSON object`);
    return null;
  }
  if (value.schema !== HORSE_OPTION_DECLARATION_SCHEMA)
    problems.push(`${at}: schema must be "${HORSE_OPTION_DECLARATION_SCHEMA}"`);
  const kind = value.kind ?? 'option';
  if (kind !== 'option' && kind !== 'amendment')
    problems.push(`${at}: kind is "option" or "amendment"`);
  const name = value.name;
  if (typeof name !== 'string' || !PLAIN_NAME.test(name)) {
    problems.push(
      `${at}: name must be a plain option name (letters and digits, a letter first, at most 63)`
    );
    return null;
  }
  const base = file.split('/').pop() ?? '';
  const stem = base.replace(/\.json$/, '');
  if (kind === 'option' && stem !== name)
    problems.push(`${at}: an option's file is named <name>.json (${name}.json)`);
  if (kind === 'amendment') {
    const dot = stem.indexOf('.');
    if (dot < 0 || stem.slice(0, dot) !== name || !SLUG.test(stem.slice(dot + 1)))
      problems.push(
        `${at}: an amendment's file is named <name>.<slug>.json (slug: lowercase words and hyphens)`
      );
  }
  const allowed = kind === 'amendment' ? AMENDMENT_FIELDS : OPTION_FIELDS;
  for (const k of Object.keys(value))
    if (!allowed.has(k))
      problems.push(
        `${at}: field ${k} is not allowed in a${kind === 'amendment' ? 'n amendment' : 'n option'}`
      );

  if (kind === 'option') {
    if (!DECLARED_RELEASE_DEFAULTS.includes(value.releaseDefault as DeclaredReleaseDefault))
      problems.push(`${at}: releaseDefault is one of ${DECLARED_RELEASE_DEFAULTS.join(', ')}`);
  }
  // the ledger: the option's flag row (option only) and its receipts
  const ledger = value.ledger;
  if (!isObj(ledger))
    problems.push(`${at}: ledger is required (the option's flag note, since, and its receipts)`);
  else {
    const ledgerFields =
      kind === 'option' ? ['note', 'since', 'consumer', 'receipts'] : ['receipts'];
    for (const k of Object.keys(ledger))
      if (!ledgerFields.includes(k)) problems.push(`${at}: ledger.${k} is not allowed here`);
    if (kind === 'option') {
      if (!isText(ledger.note, MIN_NOTE))
        problems.push(
          `${at}: ledger.note says what the option does (at least ${MIN_NOTE} characters)`
        );
      if (!isText(ledger.since))
        problems.push(`${at}: ledger.since names the layer or date it shipped`);
      if (ledger.consumer !== undefined && !isText(ledger.consumer))
        problems.push(`${at}: ledger.consumer is text`);
    }
    const receipts = ledger.receipts ?? [];
    if (!Array.isArray(receipts)) problems.push(`${at}: ledger.receipts is a list`);
    else
      receipts.forEach((r, i) => {
        const ra = `${at}: ledger.receipts[${i}]`;
        if (!isObj(r)) return problems.push(`${ra} is not an object`);
        for (const k of Object.keys(r))
          if (!['key', 'consumer', 'note', 'since', 'ratioOf', 'minRatio'].includes(k))
            problems.push(`${ra}.${k} is not allowed`);
        if (typeof r.key !== 'string' || !RECEIPT_KEY.test(r.key))
          problems.push(`${ra}.key is a lowercase receipt key`);
        if (!isText(r.consumer)) problems.push(`${ra}.consumer names where it fires`);
        if (kind === 'option' && typeof r.consumer === 'string' && !r.consumer.includes(name))
          problems.push(
            `${ra}.consumer names the option (${name}), so its acted receipts are found`
          );
        if (!isText(r.note, MIN_NOTE)) problems.push(`${ra}.note says what it counts`);
        if (!isText(r.since)) problems.push(`${ra}.since is required`);
        if (r.ratioOf !== undefined && !isText(r.ratioOf))
          problems.push(`${ra}.ratioOf is a receipt key`);
        if (
          r.minRatio !== undefined &&
          !(typeof r.minRatio === 'number' && r.minRatio > 0 && r.minRatio <= 1)
        )
          problems.push(`${ra}.minRatio is a ratio in (0, 1]`);
        return undefined;
      });
  }
  if (value.handReceipts !== undefined) {
    const h = value.handReceipts;
    // every listed option names at least one rule receipt (HorseHandOptionReceipts.law: the options are exactly
    // the values of HAND_OPTION_RULE_RECEIPTS, two old names aside)
    if (
      !isObj(h) ||
      !strings(h.ruleReceipts) ||
      h.ruleReceipts.length === 0 ||
      Object.keys(h).some((k) => k !== 'ruleReceipts')
    )
      problems.push(`${at}: handReceipts is { "ruleReceipts": [at least one receipt key] }`);
    else
      for (const k of h.ruleReceipts)
        if (!RECEIPT_KEY.test(k) || k.endsWith('*'))
          problems.push(`${at}: handReceipts rule receipt ${k} is not an exact receipt key`);
  }
  if (value.omahaGameScope !== undefined && value.omahaGameScope !== true)
    problems.push(`${at}: omahaGameScope is true or absent`);
  if (value.omahaBasis !== undefined) checkBasis(value.omahaBasis, `${at}: omahaBasis`, problems);
  if (value.omahaReferenceRuleBasis !== undefined) {
    if (!isObj(value.omahaReferenceRuleBasis))
      problems.push(`${at}: omahaReferenceRuleBasis maps receipt keys to bases`);
    else
      for (const [k, b] of Object.entries(value.omahaReferenceRuleBasis)) {
        if (!RECEIPT_KEY.test(k))
          problems.push(`${at}: omahaReferenceRuleBasis key ${k} is not a receipt key`);
        checkBasis(b, `${at}: omahaReferenceRuleBasis.${k}`, problems);
      }
  }
  if (value.omahaClass !== undefined) {
    const c = value.omahaClass;
    if (
      !isObj(c) ||
      !DECLARED_OMAHA_CLASSES.includes(String(c.cls)) ||
      !isText(c.note, MIN_NOTE) ||
      Object.keys(c).some((k) => k !== 'cls' && k !== 'note')
    )
      problems.push(
        `${at}: omahaClass is { "cls": ${DECLARED_OMAHA_CLASSES.join('|')}, "note": text of at least ${MIN_NOTE} }`
      );
  }
  if (
    value.costLaw !== undefined &&
    !(typeof value.costLaw === 'string' && LAW_PATH.test(value.costLaw))
  )
    problems.push(
      `${at}: costLaw is the path of a law test under server/src (e.g. engine/xIsFast.law.test.ts)`
    );
  if (value.shadowStage !== undefined) {
    const s = value.shadowStage;
    if (!isObj(s)) problems.push(`${at}: shadowStage is an object`);
    else {
      for (const k of Object.keys(s))
        if (!['games', 'streets', 'companions'].includes(k))
          problems.push(
            `${at}: shadowStage.${k} is not allowed (an eligibility function needs a source entry)`
          );
      if (
        !Array.isArray(s.games) ||
        s.games.length === 0 ||
        s.games.some((g) => !DECLARED_SHADOW_GAMES.includes(g as DeclaredShadowGame))
      )
        problems.push(
          `${at}: shadowStage.games is a non-empty list of ${DECLARED_SHADOW_GAMES.join(', ')}`
        );
      if (
        s.streets !== undefined &&
        (!strings(s.streets) || s.streets.some((x) => !DECLARED_STREETS.includes(x)))
      )
        problems.push(`${at}: shadowStage.streets is a list of ${DECLARED_STREETS.join(', ')}`);
      if (
        s.companions !== undefined &&
        (!strings(s.companions) || s.companions.some((x) => !PLAIN_NAME.test(x)))
      )
        problems.push(`${at}: shadowStage.companions is a list of option names`);
    }
  }
  if (value.actedReceipts !== undefined) {
    const d = value.actedReceipts;
    if (!isObj(d))
      problems.push(
        `${at}: actedReceipts is { "prefixes": [...], "unlessOn": [...] } or { "none": reason }`
      );
    else if ('none' in d) {
      if (!isText(d.none, 24) || Object.keys(d).length !== 1)
        problems.push(
          `${at}: actedReceipts.none is a reason (at least 24 characters) and nothing else`
        );
    } else {
      if (
        !strings(d.prefixes) ||
        d.prefixes.length === 0 ||
        d.prefixes.some((p) => !RECEIPT_PREFIX.test(p))
      )
        problems.push(`${at}: actedReceipts.prefixes is a non-empty list of receipt prefixes`);
      if (
        d.unlessOn !== undefined &&
        (!strings(d.unlessOn) || d.unlessOn.some((x) => !PLAIN_NAME.test(x)))
      )
        problems.push(`${at}: actedReceipts.unlessOn is a list of option names`);
      for (const k of Object.keys(d))
        if (k !== 'prefixes' && k !== 'unlessOn')
          problems.push(`${at}: actedReceipts.${k} is not allowed`);
    }
  }
  if (value.league !== undefined) {
    if (!Array.isArray(value.league)) problems.push(`${at}: league is a list of matchups`);
    else
      value.league.forEach((m, i) => {
        const ma = `${at}: league[${i}]`;
        if (!isObj(m)) return problems.push(`${ma} is not an object`);
        if (!isText(m.name) || !/^[a-z0-9_{}]+$/.test(String(m.name)))
          problems.push(`${ma}.name is lowercase words joined by _ ({variant} allowed)`);
        if (m.variants !== undefined) {
          if (!strings(m.variants) || m.variants.length === 0)
            problems.push(`${ma}.variants is a non-empty list`);
          if (!String(m.name).includes('{variant}'))
            problems.push(`${ma}.name holds {variant} when variants are listed`);
          if (m.variant !== undefined) problems.push(`${ma}: variant and variants together`);
        } else if (String(m.name).includes('{variant}'))
          problems.push(`${ma}.name holds {variant} but no variants are listed`);
        for (const arm of ['a', 'b'])
          if (!isObj(m[arm])) problems.push(`${ma}.${arm} is the arm's options object`);
          else
            for (const [k, v] of Object.entries(m[arm] as Raw))
              if (!PLAIN_NAME.test(k) || !['boolean', 'number', 'string'].includes(typeof v))
                problems.push(`${ma}.${arm}.${k}: an arm holds option names with plain values`);
        return undefined;
      });
  }
  if (value.referenceDecisionSources !== undefined) {
    if (!isObj(value.referenceDecisionSources))
      problems.push(`${at}: referenceDecisionSources maps source paths to reasons`);
    else
      for (const [p, r] of Object.entries(value.referenceDecisionSources)) {
        if (!SOURCE_PATH.test(p) || p.includes('..'))
          problems.push(`${at}: referenceDecisionSources path ${p} is a server-relative src/ path`);
        if (!isText(r, MIN_NOTE))
          problems.push(`${at}: referenceDecisionSources.${p} gives a reason`);
      }
  }
  // A MEASURED TABLE SAYS WHEN IT WAS FITTED AND WHOSE PLAY IT MEASURES (stale24, 2026-12-20): the shape here, every
  // field in full in scripts/ops/horse-measured-tables-lib.mjs (measuredTableProblems), run by the law
  // tests/a-measured-table-declares-its-fit-window.law.test.ts over every declaration.
  if (value.measuredTables !== undefined) {
    if (!isObj(value.measuredTables))
      problems.push(
        `${at}: measuredTables maps table paths to { options, whose, measures, fitWindow, ... }`
      );
    else
      for (const [p, r] of Object.entries(value.measuredTables)) {
        if (!SOURCE_PATH.test(p) || p.includes('..'))
          problems.push(`${at}: measuredTables path ${p} is a server-relative src/ path`);
        if (
          !isObj(r) ||
          !Array.isArray(r.options) ||
          (r.notMeasured === undefined && !isObj(r.fitWindow))
        )
          problems.push(
            `${at}: measuredTables.${p} gives options and a fitWindow ({ from, to, recorded } or { unknown }), or notMeasured`
          );
      }
  }
  if (value.secondLookIsNotLive !== undefined) {
    const s = value.secondLookIsNotLive;
    if (!isObj(s))
      problems.push(
        `${at}: secondLookIsNotLive is { calls|methods|assigns|outside: { name: [count, reason] } }`
      );
    else
      for (const [k, entries] of Object.entries(s)) {
        if (!DECLARED_SECOND_LOOK_KINDS.includes(k as DeclaredSecondLookKind))
          problems.push(`${at}: secondLookIsNotLive.${k} is not a census kind`);
        if (!isObj(entries)) {
          problems.push(`${at}: secondLookIsNotLive.${k} is an object`);
          continue;
        }
        for (const [n, v] of Object.entries(entries))
          if (
            !Array.isArray(v) ||
            v.length !== 2 ||
            !Number.isInteger(v[0]) ||
            (v[0] as number) < 1 ||
            !isText(v[1], MIN_NOTE)
          )
            problems.push(`${at}: secondLookIsNotLive.${k}.${n} is [a positive count, a reason]`);
      }
  }
  if (problems.length > start) return null;

  const ledgerRaw = value.ledger as Raw;
  const receipts = ((ledgerRaw.receipts as Raw[] | undefined) ?? []).map((r) => ({
    key: r.key as string,
    consumer: r.consumer as string,
    note: r.note as string,
    since: r.since as string,
    ...(r.ratioOf !== undefined ? { ratioOf: r.ratioOf as string } : {}),
    ...(r.minRatio !== undefined ? { minRatio: r.minRatio as number } : {}),
  }));
  const league = (value.league as Raw[] | undefined)?.flatMap((m): DeclaredLeagueMatchup[] => {
    const { variants, ...rest } = m;
    if (!Array.isArray(variants)) return [rest as unknown as DeclaredLeagueMatchup];
    return (variants as string[]).map(
      (variant) =>
        ({
          ...rest,
          name: String(rest.name).split('{variant}').join(variant),
          variant,
        }) as unknown as DeclaredLeagueMatchup
    );
  });
  const out: HorseOptionDeclaration = {
    file,
    kind: kind as 'option' | 'amendment',
    name,
    ...(kind === 'option'
      ? { releaseDefault: value.releaseDefault as DeclaredReleaseDefault }
      : {}),
    ledger: {
      ...(kind === 'option'
        ? {
            note: ledgerRaw.note as string,
            since: ledgerRaw.since as string,
            ...(ledgerRaw.consumer !== undefined ? { consumer: ledgerRaw.consumer as string } : {}),
          }
        : {}),
      receipts,
    },
    ...(value.handReceipts !== undefined
      ? { handReceipts: value.handReceipts as HorseOptionDeclaration['handReceipts'] }
      : {}),
    ...(value.omahaGameScope === true ? { omahaGameScope: true } : {}),
    ...(value.omahaBasis !== undefined ? { omahaBasis: value.omahaBasis as DeclaredBasis } : {}),
    ...(value.omahaReferenceRuleBasis !== undefined
      ? { omahaReferenceRuleBasis: value.omahaReferenceRuleBasis as Record<string, DeclaredBasis> }
      : {}),
    ...(value.omahaClass !== undefined
      ? { omahaClass: value.omahaClass as HorseOptionDeclaration['omahaClass'] }
      : {}),
    ...(value.costLaw !== undefined ? { costLaw: value.costLaw as string } : {}),
    ...(value.shadowStage !== undefined
      ? { shadowStage: value.shadowStage as HorseOptionDeclaration['shadowStage'] }
      : {}),
    ...(value.actedReceipts !== undefined
      ? { actedReceipts: value.actedReceipts as HorseOptionDeclaration['actedReceipts'] }
      : {}),
    ...(league !== undefined ? { league } : {}),
    ...(value.referenceDecisionSources !== undefined
      ? { referenceDecisionSources: value.referenceDecisionSources as Record<string, string> }
      : {}),
    ...(value.measuredTables !== undefined
      ? { measuredTables: value.measuredTables as HorseOptionDeclaration['measuredTables'] }
      : {}),
    ...(value.secondLookIsNotLive !== undefined
      ? {
          secondLookIsNotLive:
            value.secondLookIsNotLive as HorseOptionDeclaration['secondLookIsNotLive'],
        }
      : {}),
  };
  return out;
}

/**
 * Parse and validate a whole directory's files (`files`: server-relative path and text). Pure and deterministic:
 * the result is sorted by (name, file) whatever order the files come in. Problems across files are found here: an
 * option declared twice, an amendment of an option that is also declared, a receipt key, league matchup or source
 * path claimed twice. Throws one Error naming every problem.
 */
export function parseHorseOptionDeclarations(
  files: readonly { readonly file: string; readonly text: string }[]
): readonly HorseOptionDeclaration[] {
  const problems: string[] = [];
  const out: HorseOptionDeclaration[] = [];
  const sorted = [...files].sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));
  for (const { file, text } of sorted) {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (e) {
      problems.push(`${file}: not JSON (${(e as Error).message})`);
      continue;
    }
    const d = validateHorseOptionDeclaration(file, value, problems);
    if (d) out.push(d);
  }
  const options = new Map<string, string>();
  for (const d of out)
    if (d.kind === 'option') {
      if (options.has(d.name))
        problems.push(`${d.file}: option ${d.name} is already declared by ${options.get(d.name)}`);
      else options.set(d.name, d.file);
    }
  for (const d of out)
    if (d.kind === 'amendment' && options.has(d.name))
      problems.push(
        `${d.file}: ${d.name} is declared in ${options.get(d.name)}; edit that file instead of amending it`
      );
  const claim = (what: string, key: string, file: string, seen: Map<string, string>) => {
    if (seen.has(key))
      problems.push(`${file}: ${what} ${key} is already declared by ${seen.get(key)}`);
    else seen.set(key, file);
  };
  const receipts = new Map<string, string>();
  const handRule = new Map<string, string>();
  const refBasis = new Map<string, string>();
  const league = new Map<string, string>();
  const sources = new Map<string, string>();
  const costLaws = new Map<string, string>();
  for (const d of out) {
    if (d.costLaw !== undefined) claim('cost law of', d.name, d.file, costLaws);
    for (const r of d.ledger.receipts) claim('receipt', r.key, d.file, receipts);
    for (const k of d.handReceipts?.ruleReceipts ?? [])
      claim('per-hand rule receipt', k, d.file, handRule);
    for (const k of Object.keys(d.omahaReferenceRuleBasis ?? {}))
      claim('reference rule basis', k, d.file, refBasis);
    for (const m of d.league ?? []) claim('league matchup', m.name, d.file, league);
    for (const p of Object.keys(d.referenceDecisionSources ?? {}))
      claim('reference decision source', p, d.file, sources);
  }
  if (problems.length > 0)
    throw new Error(
      `horse option declarations (${HORSE_OPTION_DECLARATIONS_DIR}) refused, nothing loaded:\n  ${problems.join('\n  ')}`
    );
  out.sort((x, y) =>
    x.name < y.name ? -1 : x.name > y.name ? 1 : x.file < y.file ? -1 : x.file > y.file ? 1 : 0
  );
  return deepFreeze(out);
}

/** The server root's candidates for the directory (module URL first, then the working directory). */
export function horseOptionDeclarationsDirCandidates(moduleUrl: string, cwd: string): string[] {
  return [
    ...(moduleUrl.startsWith('file:')
      ? [fileURLToPath(new URL(`../../../${HORSE_OPTION_DECLARATIONS_DIR}`, moduleUrl).href)]
      : []),
    join(cwd, HORSE_OPTION_DECLARATIONS_DIR),
    join(cwd, 'server', HORSE_OPTION_DECLARATIONS_DIR),
  ];
}

/** Read a declarations directory (the only file reads of this module). Throws when it is missing. */
export function readHorseOptionDeclarationFiles(dir: string): { file: string; text: string }[] {
  if (!existsSync(dir)) throw new Error(`horse option declarations: directory ${dir} is missing`);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .sort()
    .map((f) => ({
      file: `${HORSE_OPTION_DECLARATIONS_DIR}/${f}`,
      text: readFileSync(join(dir, f), 'utf8'),
    }));
}

function loadHorseOptionDeclarationsFromDisk(): readonly HorseOptionDeclaration[] {
  const candidates = horseOptionDeclarationsDirCandidates(String(import.meta.url), process.cwd());
  const dir = candidates.find((p) => existsSync(p));
  if (!dir)
    throw new Error(
      `horse option declarations: ${HORSE_OPTION_DECLARATIONS_DIR} is not beside the engine (${candidates.join(', ')})`
    );
  return parseHorseOptionDeclarations(readHorseOptionDeclarationFiles(dir));
}

/** Every declaration on disk at load, sorted by (name, file), frozen. */
export const HORSE_OPTION_DECLARATIONS: readonly HorseOptionDeclaration[] =
  loadHorseOptionDeclarationsFromDisk();

/** The NEW options declared (kind option), in name order. */
export const DECLARED_OPTIONS: readonly HorseOptionDeclaration[] = Object.freeze(
  HORSE_OPTION_DECLARATIONS.filter((d) => d.kind === 'option')
);
/** Their names, in name order. */
export const DECLARED_OPTION_NAMES: readonly string[] = Object.freeze(
  DECLARED_OPTIONS.map((d) => d.name)
);
/** The declaration files, server-relative, in (name, file) order (hashed with the reference decision sources). */
export const HORSE_OPTION_DECLARATION_FILES: readonly string[] = Object.freeze(
  HORSE_OPTION_DECLARATIONS.map((d) => d.file)
);

/**
 * Append declared entries to a frozen legacy record. A key already present stops the load: an option is declared
 * in its file OR held by the legacy literal, never both.
 */
export function withDeclaredEntries<V>(
  registry: string,
  legacy: Readonly<Record<string, V>>,
  declared: readonly (readonly [string, V])[]
): Readonly<Record<string, V>> {
  const out: Record<string, V> = { ...legacy };
  for (const [k, v] of declared) {
    if (Object.hasOwn(out, k))
      throw new Error(
        `${registry}: ${k} is declared in ${HORSE_OPTION_DECLARATIONS_DIR} and also held by the legacy list`
      );
    out[k] = v;
  }
  return Object.freeze(out);
}

/** The same for a list of names. */
export function withDeclaredNames(
  registry: string,
  legacy: readonly string[],
  declared: readonly string[]
): readonly string[] {
  const have = new Set(legacy);
  for (const n of declared)
    if (have.has(n))
      throw new Error(
        `${registry}: ${n} is declared in ${HORSE_OPTION_DECLARATIONS_DIR} and also held by the legacy list`
      );
  return Object.freeze([...legacy, ...declared]);
}

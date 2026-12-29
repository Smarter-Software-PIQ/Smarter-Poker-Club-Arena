/**
 * LAW: A FITTED SHADE DECLARES THE HAND CLASSES IT POOLS AND THE TEST THAT POOLING IS RIGHT
 * (PLO / NLH strategy lane lead-24 worker raisefold24, 2026-12-22; docs/horse-root-causes.d/one-shade-priced-two-hand-classes.md).
 *
 * V66 took 0.10 of equity off every flop or turn call of a raise, fitted on all one-pair hands together. Calls with
 * 60th-85th percentile hands gain +2.7 +/- 4.7 bb, with 85th-96th +33.5 +/- 11.9: two classes, one number, and nothing
 * said so for seven weeks while the strong class was folded.
 *  A  every *SHADE* constant of the brain is in docs/horse-fitted-shades.json; one without a pooling test is in the
 *     frozen list, which may only shrink;
 *  B  every declared pooling test holds up: the statistic is recomputed from its groups, "pooled" needs p >= 0.05,
 *     "kept apart" needs p < 0.05, and a pooling the test refutes names the option that replaces it;
 *  C  a new measured table of an option declares `pools` in the table (tables declared before the law are frozen);
 *  D  the check itself refuses each of those defects;
 *  E  a pooling the data refute and nothing replaces yet is on record as REFUTED (openRefutations), never as valid, and
 *     every option that reads the table stays off: by its release default, in the recorded switch state, and in the
 *     switch tool, which refuses any state but off. The list may only shrink.
 *  F  (jamrole36, 2026-12-25; docs/horse-root-causes.d/a-pooled-fit-priced-people-with-the-horses-own-play.md) a
 *     measured table fitted on Horse and people rows together (whose: pooled or mixed) pools two POPULATIONS. A jam
 *     range fitted on each player once was 95% Horse and priced people's re-jams (premium share 37% stored, 19% people);
 *     the raise-defence priors tallied every player and differ from people in 68 of 110 cells. Such a table declares
 *     `populations`: the test that people and Horses play alike there (p >= 0.05). The pooled tables on main before
 *     this clause are a frozen list that may only shrink; a table the data refute is on record with the options that
 *     read it, and none of those is switched on unless it is named with the reason (a list that may only shrink).
 *     A `mixed` table (people's and Horses' play in separate parts of one file) DECLARES ITS PARTS (pooled39,
 *     2026-12-25; lead ruling): only a part that holds both in the same cells (`pooled`) pools two populations and
 *     needs the test. A mixed table with no pooled part names the line of its fit that keeps the two apart
 *     (keptApartBy), and this law reads that line in the fit. A mixed table that declares no parts is still counted
 *     as pooled: four Omaha tables sat on the untested list although no cell of theirs holds both.
 *     A FIELD TOTAL (pooled42, 2026-12-25; lead ruling; docs/horse-root-causes.d/a-field-total-was-judged-as-one-players-play.md)
 *     says what the whole field of an event does (add-ons taken) and is read only times a count of that field. Its
 *     record is `whose: field-total` and measures how far people move the total. It is no way round this clause: the
 *     kind is held to two tables by name, its cells are keyed by the event's class alone, the law finds every use of
 *     its reader and wants each multiplied by a field count, the declared cells are the table's own cells with the
 *     table's own standard errors, and a total that people move by more than that error is a pooled table again.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FIELD_COUNTS,
  FIELD_TOTAL_CELL_KEY,
  fieldTotalProblems,
  measuredPartsProblems,
  // @ts-expect-error a plain ops module without types
} from '../../../scripts/ops/horse-measured-tables-lib.mjs';
import { RESHOVE_RESPONSE } from './HorseHoldemTournamentShortStackReshove.data.js';
import { HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS } from './HorseTournamentDueAddOns.data.js';
import { HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS } from './HorseTournamentFinalAddOnShare.data.js';

const ENGINE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(ENGINE, '../../..');
const UNTESTED = [
  'V61_RIVER_SHADE_CAP',
  'V61_RIVER_SHADE_SHAPE',
  'V63_RIVER_SHADE_CAP',
  'V63_RIVER_SHADE_SHAPE',
  'V65_TURN_SHADE_CAP',
  'V65_TURN_SHADE_SLOPE',
  'V67_RIVER_RAISE_SHADE',
  'V67_RIVER_RAISE_SHADE_CAP',
  'V68_AIR_SHADE_SCALE',
];
/** On main before this law, their poolings never tested. By name, so no later table can take a freed place. */
const LEGACY_TABLES = [
  'src/engine/HorseAllInOrFoldRanges.data.ts',
  'src/engine/HorseHoldemCashFourBetRanges.json',
  'src/engine/HorseHoldemCashTurnWagerRanges.json',
  'src/engine/HorseHoldemFacingBetPeoplePriorRecentTables.json',
  'src/engine/HorseHoldemFirstInShortStackPrice.data.ts',
  'src/engine/HorseHoldemTournamentBigBlindCall.data.ts',
  'src/engine/HorseHoldemTournamentOpenerRejamRate.data.ts',
  'src/engine/HorseHoldemTournamentReraisedOpenerByClass.data.ts',
  'src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts',
  'src/engine/HorseOmahaPairedBoardFoldPriceTables.json',
  'src/engine/HorsePlo6RiverShownRangeTables.json',
  'src/engine/HorseSatelliteSeatPrice.data.ts',
];
/** Tables on main before this law whose pooling the data refute. No new one: a new table must not pool what differs. */
const OPEN_REFUTATIONS = ['src/engine/HorseOmahaRiverWhoContinuesTables.json'];

/** On main before clause F: fitted on Horse and people rows together, never tested for it. By name; only shrinks. */
const POPULATION_UNTESTED = [
  'src/engine/HorseHoldemTournamentBigBlindCall.data.ts',
  'src/engine/HorseHoldemTournamentColdCallBehind.data.ts',
  'src/engine/HorsePlo6RiverShownRangeTables.json',
  'src/engine/HorseSatelliteSeatPrice.data.ts',
  'src/engine/omahaMathCore/playbookTexture.v2-pooled.json',
  'src/engine/omahaMathCore/preflopRealization.v2-pooled.json',
];
/** Tables whose pooling of people and Horses the data refute. A new table must not pool what differs. */
const POPULATION_REFUTED = [
  'src/engine/HorseHoldemTournamentJamByRole.data.ts',
  'src/engine/HorseHoldemTournamentRaiseDefencePriors.data.ts',
  // pooled39, 2026-12-25: tested the day it merged, before its option's grade window; off the untested list above
  'src/engine/HorseOmahaRiverWhoContinuesByPotTables.json',
  // pooled39, 2026-12-25: tested in their own keys before their options' grades are read
  'src/engine/HorseHoldemTournamentAllInAnswers.data.ts',
  'src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts',
  // sweepD, 2026-12-25: measured numbers typed into source, found when they got a record; pooled since November
  'src/engine/HorseMind.ts#RESPONSE_READ_PRIOR',
  'src/engine/HorseMind.ts#SCOPED_SHRINK_PRIOR',
  // pooled42, 2026-12-25: the rest of the untested list, each tested by a definition written first; no reader is on
  'src/engine/HorseAllInOrFoldRanges.data.ts',
  'src/engine/HorseHoldemTournamentOpenerFoldToJam.data.ts',
  'src/engine/HorseHoldemTournamentOpenerReraise.data.ts',
  'src/engine/HorseHoldemTournamentRejamRange.data.ts',
  'src/engine/HorseHoldemTournamentReraisedOpener.data.ts',
  'src/engine/HorseHoldemTournamentReraisedOpenerByClass.data.ts',
  'src/engine/HorseHoldemTournamentShortStackReshove.data.ts',
  'src/engine/HorseOmahaFacingBetRangeTables.json',
  'src/engine/HorseOmahaRiverWhoContinuesTables.json',
  'src/engine/HorsePreflopPricedNeverRolled.data.ts',
  'src/engine/omahaMathCore/preflopTables.v2-pooled.json',
  'src/engine/omahaMathCore/publicTables.v4-pooled.json',
  // pooled42, 2026-12-25: three more, tested by a definition written first
  'src/engine/HorseMind.ts#OMAHA_EV_FOLD_MODEL',
  'src/engine/HorseOmahaReraisedPotPricedRule.ts#RERAISED_POT_PRIOR',
  'src/engine/HorseOmahaStrongHandCheck.ts#OMAHA_STRONG_HAND_CHECK_FOLD_POPULATION',
  // lead-28 item 13, 2026-12-27: measured on its own fit pages before its option's first commit: people and Horses
  // answer a called all in differently by chips to add; its option stays off or watch-only until its people test passes
  'src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts',
];
/** Numbers typed into source as an assumption about players, measured on people since and wrong (pooled42, 2026-12-25). */
const STATED_REFUTED = [
  'src/engine/HorseHoldemTournamentAllInCall.ts#OVERCALL_SHARE',
  'src/engine/HorseHoldemTournamentAllInCall.ts#OVER_THREE_BET_JAM_WIDTH_DEEP',
  'src/engine/HorseOmahaFacingBetEv.ts#OMAHA_EV_BEHIND_SHARE',
  'src/engine/HorseOmahaFacingBetEv.ts#OMAHA_EV_CALLER_SHARE',
];
/**
 * Options that read a refuted number and are not held, by name with the reason in the record: on when the number was
 * refuted, or PLO6 (its own game, not tested). Only shrinks: an option built since reads the number people play.
 */
const READ_BUT_NOT_HELD = [
  'holdemTournamentAllInCallIsPriced',
  'omahaEvFoldModel',
  'omahaFacingBetEv',
  'omahaReraisedPotFoldReraiseIsPriced',
  'omahaStrategyInPlo6',
  'omahaTurnRiverRaiseIsPriced',
  'plo6FacingBetIsPriced',
];
/** The tables that price a field total, with their cells as the engine reads them. By name: a third is a ruling. */
const FIELD_TOTALS: Readonly<Record<string, Readonly<Record<string, { se: number }>>>> = {
  'src/engine/HorseTournamentDueAddOns.data.ts': HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS,
  'src/engine/HorseTournamentFinalAddOnShare.data.ts': HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS,
};
/** Options that are on while they read a refuted table, each with its reason on record. Only shrinks. */
const POPULATION_ACCEPTED_ON = ['holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole'];

interface Group {
  name: string;
  n: number;
  mean?: number;
  se?: number;
}
interface Pool {
  what: string;
  unit: string;
  groups: Group[];
  p?: number;
  pooled: boolean;
  refuted?: boolean;
  replacedBy?: string;
  /** the number as it was stated, where nobody had measured it: one group, the people */
  stated?: number;
}
/** Upper tail of a chi-square: the p of "the groups share one mean". */
function sameMean(groups: readonly Group[]): number {
  const w = groups.map((g) => 1 / g.se! ** 2);
  const total = w.reduce((a, b) => a + b, 0);
  const mu = groups.reduce((a, g, i) => a + w[i]! * g.mean!, 0) / total;
  const x = groups.reduce((a, g, i) => a + w[i]! * (g.mean! - mu) ** 2, 0) / 2;
  const a = (groups.length - 1) / 2;
  if (!(x > 0)) return 1;
  // far out in the tail exp(-x) is 0 and the series below reads 1 - 0 = 1: the strongest refutation would pass as a
  // perfect pooling (found 2026-12-23 on a table whose groups differ by dozens of standard errors)
  if (x > 200) return 0;
  // regularised lower incomplete gamma by its series; gamma(a + 1) from gamma(1/2) or gamma(1)
  let g = Number.isInteger(a) ? 1 : Math.sqrt(Math.PI);
  for (let k = Number.isInteger(a) ? 1 : 0.5; k <= a; k++) g *= k;
  let term = Math.exp(-x) * (x ** a / g);
  let sum = term;
  for (let i = 1; i < 2000 && term > 1e-14 * sum; i++) {
    term *= x / (a + i);
    sum += term;
  }
  return Math.max(0, 1 - sum);
}
function poolProblems(at: string, pools: unknown, options: ReadonlySet<string>): string[] {
  if (!Array.isArray(pools) || pools.length === 0) return [`${at}: no pools declared`];
  return (pools as Pool[]).flatMap((x) => {
    const id = `${at} / ${x.what}`;
    if (!x.what || !x.unit || !Array.isArray(x.groups) || x.groups.length < 2)
      return [`${id}: names what it pools, the unit and at least two groups`];
    const measured = x.groups.every((g) => Number.isFinite(g.mean) && Number(g.se) > 0);
    const p = measured ? sameMean(x.groups) : x.p;
    if (typeof p !== 'number') return [`${id}: no test`];
    const out: string[] = [];
    if (measured && x.p !== undefined && Math.abs(x.p - p) > 0.005)
      out.push(`${id}: p ${x.p} is not what its groups give (${p.toFixed(4)})`);
    if (x.pooled && p < 0.05 && !(x.refuted && options.has(x.replacedBy ?? '')))
      out.push(
        `${id}: pooled although the classes differ (p ${p.toFixed(4)}), nothing replaces it`
      );
    if (!x.pooled && p >= 0.05) out.push(`${id}: kept apart without evidence (p ${p.toFixed(4)})`);
    return out;
  });
}
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.ts$/.test(e.name) && !/\.test(-support)?\.ts$/.test(e.name)
        ? [join(dir, e.name)]
        : []
  );
const registry = JSON.parse(readFileSync(join(ROOT, 'docs/horse-fitted-shades.json'), 'utf8')) as {
  untestedFrozen: string[];
  legacyTables: string[];
  openRefutations: Record<
    string,
    { options: string[]; found: string; closes: string; pools: Pool[] }
  >;
  shades: Record<string, { pools?: Pool[]; untested?: string }>;
  populationPoolings: {
    untestedFrozen: string[];
    readAndNotSettled: Record<string, string>;
    refuted: Record<
      string,
      {
        options: string[];
        found: string;
        closes: string;
        acceptedOn?: Record<string, string>;
        readButNotHeld?: Record<string, string>;
        pools: Pool[];
      }
    >;
  };
};
interface TableRecord {
  parts?: { what?: string; whose?: string }[];
  keptApartBy?: { file?: string; pattern?: string };
  whose?: string;
  options?: string[];
  notMeasured?: string;
  populations?: unknown;
  fieldTotal?: {
    counts?: string;
    why?: string;
    readBy?: { file?: string; accessor?: string };
    test?: {
      what?: string;
      recorded?: string;
      cells?: Record<
        string,
        {
          events: number;
          everybody: number;
          withoutPeople: number;
          cellSe: number;
          largestEvent: number;
          people: { n: number; of: number };
        }
      >;
    };
  };
}
/** Every measured table record: the frozen registry and the option declarations (a declaration's record wins). */
function measuredTableRecords(): Record<string, TableRecord> {
  const out: Record<string, TableRecord> = {
    ...(
      JSON.parse(readFileSync(join(ROOT, 'docs/horse-measured-tables.json'), 'utf8')) as {
        tables: Record<string, TableRecord>;
      }
    ).tables,
  };
  const dir = join(ENGINE, 'horseOptions/declared');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
      measuredTables?: Record<string, TableRecord>;
    };
    for (const [path, rec] of Object.entries(d.measuredTables ?? {})) out[path] = rec;
  }
  // a measured number typed into source that the data refute is held to the same clause as a refuted table (the
  // others carry their own state: tests/a-measured-number-typed-into-source-is-on-record.law.test.ts)
  const inline = join(ROOT, 'docs/horse-inline-measured-numbers.d');
  for (const f of readdirSync(inline).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(join(inline, f), 'utf8')) as {
      source: string;
      measured?: Record<string, { whose?: string; options?: string[]; populations?: string }>;
    };
    for (const [name, rec] of Object.entries(d.measured ?? {}))
      if (rec.populations === 'refuted')
        out[`${d.source}#${name}`] = { whose: rec.whose, options: rec.options };
  }
  return out;
}
/** The rule before the parts: every mixed table counted as pooled. Kept to show what the parts change. */
const pooledBeforeParts = (rec: TableRecord): boolean =>
  !rec.notMeasured && (rec.whose === 'pooled' || rec.whose === 'mixed');
/** A table pools two populations when it is pooled, or mixed with a pooled part, or mixed and silent about its parts. */
const poolsTwoPopulations = (rec: TableRecord): boolean =>
  !rec.notMeasured &&
  (rec.whose === 'pooled' ||
    (rec.whose === 'mixed' &&
      (!Array.isArray(rec.parts) || rec.parts.some((x) => x?.whose === 'pooled'))));
/**
 * What is wrong with the parts a table declares: their shape (the registry's own rule), and for a table that says
 * no part pools the two, the line of its fit that keeps them apart: the file exists and holds the pattern.
 */
function partsProblems(
  path: string,
  rec: TableRecord,
  readSource: (file: string) => string | null = (file) =>
    existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : null
): string[] {
  if (rec.notMeasured || (rec.parts === undefined && rec.keptApartBy === undefined)) return [];
  const shape = measuredPartsProblems(path, rec) as string[];
  if (shape.length > 0 || poolsTwoPopulations(rec)) return shape;
  const src = readSource(rec.keptApartBy!.file!);
  if (src === null)
    return [`${path}: keptApartBy.file ${rec.keptApartBy!.file} is not in the repository`];
  return new RegExp(rec.keptApartBy!.pattern!).test(src)
    ? []
    : [
        `${path}: its fit ${rec.keptApartBy!.file} no longer holds the line that keeps people and Horses apart`,
      ];
}
/**
 * What is wrong with a table that calls itself a field total: its record (the registry's own rule: the measured effect
 * of people on the total within the cell's error), its name (the two ruled ones), its cells (keyed by the event's class,
 * the declared ones with the errors the table stores) and its READERS in the code: the cells are read by one function
 * of one module, and wherever that function's figure is used it is multiplied by a count of the field.
 */
function fieldTotalLawProblems(
  path: string,
  rec: TableRecord,
  tables: Readonly<Record<string, Readonly<Record<string, { se?: number }>>>>,
  files: readonly { file: string; text: string }[]
): string[] {
  if (rec.whose !== 'field-total') return [];
  const out = fieldTotalProblems(path, rec) as string[];
  const cells = tables[path];
  if (!cells) return [...out, `${path}: a table that is not ruled a field total by name`];
  for (const k of Object.keys(cells))
    if (!(FIELD_TOTAL_CELL_KEY as RegExp).test(k))
      out.push(`${path}: the cell ${k} is not keyed by the event's class`);
  const declared = rec.fieldTotal?.test?.cells ?? {};
  if (Object.keys(declared).sort().join() !== Object.keys(cells).sort().join())
    out.push(`${path}: the cells tested are not the cells of the table`);
  for (const [k, c] of Object.entries(declared))
    if (cells[k] && c.cellSe !== cells[k]!.se)
      out.push(`${path} / ${k}: cellSe ${c.cellSe} is not the table's own ${cells[k]!.se}`);
  const { file, accessor } = rec.fieldTotal?.readBy ?? {};
  if (!file || !accessor) return out;
  const module = path.split('/').pop()!.replace(/\.ts$/, '.js').replaceAll('.', '\\.');
  const imports = new RegExp(`(?:from|import\\()\\s*['"][^'"]*/${module}['"]`);
  for (const x of files)
    if (imports.test(x.text) && x.file !== file)
      out.push(`${path}: ${x.file} imports the table past ${accessor}`);
  const call = new RegExp(`\\b${accessor}\\(`, 'g');
  let uses = 0;
  for (const x of files) {
    // the code alone: a comment that names the reader uses nothing
    const code = x.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (!new RegExp(`\\b${accessor}\\b`).test(code)) continue;
    for (const m of code.matchAll(call)) {
      const before = code.slice(0, m.index);
      if (/function\s+$/.test(before)) continue;
      uses++;
      const name = /const (\w+) = $/.exec(before)?.[1];
      if (!name) {
        out.push(`${path}: ${x.file} uses ${accessor} without a name to follow`);
        continue;
      }
      const rest = code.slice(m.index! + m[0].length);
      const end = rest.indexOf('\n}');
      const body = end < 0 ? rest : rest.slice(0, end);
      const counts = (FIELD_COUNTS as string[]).join('|');
      const product = new RegExp(
        `\\b(?:${counts})\\s*\\*\\s*${name}\\.\\w+|\\b${name}\\.\\w+\\s*\\*\\s*(?:\\(\\s*(?:${counts})(?:\\s*\\+\\s*(?:${counts}))*\\s*\\)|(?:${counts})\\b)`,
        'g'
      );
      const products = [...body.matchAll(product)].length;
      // what is left once the products, the null test and the cell's name (a receipt) are taken out reads a rate alone
      const left = body
        .replace(product, '')
        .replace(new RegExp(`\\b${name}\\s*[!=]==\\s*null`, 'g'), '')
        .replace(new RegExp(`\\b${name}\\.cell\\b`, 'g'), '');
      if (products === 0 || new RegExp(`\\b${name}\\b`).test(left))
        out.push(
          `${path}: ${x.file} reads ${accessor} as a rate of its own, not times a count of the field (${counts})`
        );
    }
    // handed on by name (a callback, a re-export, an import): nothing here can follow it
    const names = [...code.matchAll(new RegExp(`\\b${accessor}\\b`, 'g'))].length;
    if (names !== [...code.matchAll(call)].length)
      out.push(`${path}: ${x.file} hands ${accessor} on`);
  }
  if (uses === 0) out.push(`${path}: nothing reads it through ${accessor}`);
  return out;
}
const namesBoth = (x: Pool): boolean =>
  Array.isArray(x.groups) &&
  x.groups.some((g) => /^people\b/i.test(g.name)) &&
  x.groups.some((g) => /^horses\b/i.test(g.name));
/** What is wrong with the refutation of a stated number: people alone, measured, and 3 standard errors from it. */
function statedProblems(x: Pool): string[] {
  const g = x.groups[0];
  if (typeof x.stated !== 'number') return [`${x.what}: names no stated number`];
  if (x.groups.length !== 1 || !g || !/^people\b/i.test(g.name))
    return [`${x.what}: a stated number is judged on people alone`];
  if (!(g.n >= 40) || !(g.se! > 0)) return [`${x.what}: too few answers of people`];
  if (!(Math.abs(g.mean! - x.stated) >= 3 * g.se!)) return [`${x.what}: people do not refute it`];
  return [];
}
/**
 * What is wrong with a table that is fitted on Horse and people rows together: it is on the frozen list, on record
 * as refuted, or it declares the test that the two play alike (every pool names people and Horses and holds up).
 */
function populationProblems(
  path: string,
  rec: TableRecord,
  lists: { untested: readonly string[]; refuted: readonly string[] },
  declaredPools: unknown,
  options: ReadonlySet<string>
): string[] {
  if (!poolsTwoPopulations(rec)) return [];
  if (lists.untested.includes(path) || lists.refuted.includes(path)) return [];
  const at = `${path} (whose: ${rec.whose})`;
  if (!Array.isArray(declaredPools) || declaredPools.length === 0)
    return [
      `${at}: fitted on Horse and people rows together, and no populations test says they play alike`,
    ];
  return (declaredPools as Pool[]).flatMap((x) => [
    ...(namesBoth(x) ? [] : [`${at} / ${x.what}: the groups name people and Horses`]),
    ...(x.pooled === true
      ? []
      : [`${at} / ${x.what}: a table that keeps them apart is not pooled or mixed`]),
    ...poolProblems(at, [{ ...x, refuted: undefined, replacedBy: undefined }], options),
  ]);
}
/** The code that may read a table: every engine and service module (tests and data files left out). */
const serverSources = (): { file: string; text: string }[] =>
  [ENGINE, join(ENGINE, '../services')].flatMap((d) =>
    sources(d)
      .filter((f) => !f.endsWith('.data.ts'))
      .map((f) => ({
        file: f.slice(join(ENGINE, '../..').length + 1).replaceAll('\\', '/'),
        text: readFileSync(f, 'utf8'),
      }))
  );
const options = new Set(
  readdirSync(join(ENGINE, 'horseOptions/declared')).map((f) => f.replace(/\.json$/, ''))
);

describe('LAW: a fitted shade declares what it pools', () => {
  it('A: every shade constant is declared; the untested list only shrinks', () => {
    const found = new Set<string>();
    for (const f of sources(ENGINE))
      for (const m of readFileSync(f, 'utf8').matchAll(
        /^(?:export )?const ([A-Z0-9_]*SHADE[A-Z0-9_]*)\b/gm
      ))
        found.add(m[1]!);
    expect(found.has('V66_RAISE_SHADE')).toBe(true);
    expect(Object.keys(registry.shades).sort()).toEqual([...found].sort());
    const untested = Object.keys(registry.shades).filter((k) => !registry.shades[k]!.pools);
    expect(untested.sort()).toEqual([...registry.untestedFrozen].sort());
    for (const k of untested) expect(UNTESTED, `${k} needs a pooling test`).toContain(k);
  });

  it('B: every declared pooling test holds up', () => {
    const problems = Object.entries(registry.shades).flatMap(([k, v]) =>
      v.pools ? poolProblems(k, v.pools, options) : []
    );
    expect(problems).toEqual([]);
  });

  it('C: a new measured table of an option declares its pools', () => {
    for (const t of registry.legacyTables)
      expect(LEGACY_TABLES, `${t}: a table that came after the law declares its pools`).toContain(
        t
      );
    const dir = join(ENGINE, 'horseOptions/declared');
    let checked = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const d = JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
        measuredTables?: Record<string, { pools?: unknown; notMeasured?: string }>;
      };
      for (const [path, rec] of Object.entries(d.measuredTables ?? {})) {
        if (registry.legacyTables.includes(path) || rec.notMeasured) continue;
        // refuted and not replaced: on record as such, and its options held off (E)
        if (registry.openRefutations[path]) continue;
        const file = join(ROOT, 'server', path);
        expect(existsSync(file), path).toBe(true);
        const pools = path.endsWith('.json')
          ? (JSON.parse(readFileSync(file, 'utf8')) as { pools?: unknown }).pools
          : rec.pools;
        expect(poolProblems(path, pools, options)).toEqual([]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('E: a refuted pooling nothing replaces is on record as refuted and its options stay off', () => {
    const state = JSON.parse(
      readFileSync(join(ROOT, 'docs/horse-option-switch-state.json'), 'utf8')
    ) as { rows: Record<string, { state: string }> };
    const dir = join(ENGINE, 'horseOptions/declared');
    const declared = readdirSync(dir)
      .filter((x) => x.endsWith('.json'))
      .map(
        (x) =>
          JSON.parse(readFileSync(join(dir, x), 'utf8')) as {
            name: string;
            releaseDefault: string;
            measuredTables?: Record<string, { options?: string[] }>;
          }
      );
    for (const [path, open] of Object.entries(registry.openRefutations)) {
      expect(OPEN_REFUTATIONS, `${path}: a new table must not pool what differs`).toContain(path);
      expect(registry.legacyTables).not.toContain(path);
      expect(open.found && open.closes, path).toBeTruthy();
      // the record is of a real refutation, and is not dressed up as a valid pooling
      expect(open.pools.length).toBeGreaterThan(0);
      for (const x of open.pools) {
        expect(x.pooled && x.refuted, x.what).toBe(true);
        expect(x.replacedBy, x.what).toBeUndefined();
        expect(sameMean(x.groups), x.what).toBeLessThan(0.05);
        expect(poolProblems(path, [x], options), 'never passes as a pooling').toHaveLength(1);
      }
      // every option that reads the table is named, off by default and off in the recorded switch state
      const readers = declared.flatMap((d) =>
        d.measuredTables?.[path] ? [d.name, ...(d.measuredTables[path].options ?? [])] : []
      );
      expect([...new Set(readers)].sort(), path).toEqual([...open.options].sort());
      for (const name of open.options) {
        expect(declared.find((d) => d.name === name)?.releaseDefault, name).toBe('off');
        expect(state.rows[name]?.state ?? 'off', name).toBe('off');
      }
    }
  });

  it('F: a table fitted on Horse and people rows together declares that the two play alike', () => {
    const pp = registry.populationPoolings;
    const tables = measuredTableRecords();
    const lists = { untested: pp.untestedFrozen, refuted: Object.keys(pp.refuted) };
    for (const t of pp.untestedFrozen) {
      expect(
        POPULATION_UNTESTED,
        `${t}: a table that came after clause F declares its test`
      ).toContain(t);
      expect(
        tables[t] && poolsTwoPopulations(tables[t]!),
        `${t} is no longer pooled: remove it`
      ).toBe(true);
      expect(lists.refuted).not.toContain(t);
    }
    // the tables still on the list were read, and each says why it could not be told
    expect(Object.keys(pp.readAndNotSettled).sort()).toEqual([...pp.untestedFrozen].sort());
    for (const [t, why] of Object.entries(pp.readAndNotSettled))
      expect(why.length, t).toBeGreaterThan(60);
    let pooled = 0;
    const files = serverSources();
    const problems = Object.entries(tables).flatMap(([path, rec]) => {
      if (poolsTwoPopulations(rec)) pooled++;
      const file = join(ROOT, 'server', path);
      const inTable =
        path.endsWith('.json') && existsSync(file)
          ? (JSON.parse(readFileSync(file, 'utf8')) as { populations?: unknown }).populations
          : undefined;
      return [
        ...partsProblems(path, rec),
        ...fieldTotalLawProblems(path, rec, FIELD_TOTALS, files),
        ...populationProblems(path, rec, lists, inTable ?? rec.populations, options),
      ];
    });
    expect(problems).toEqual([]);
    expect(pooled).toBeGreaterThanOrEqual(lists.refuted.length + 1);
    // the two tables that started the clause are bound by it
    for (const t of POPULATION_REFUTED) expect(poolsTwoPopulations(tables[t]!), t).toBe(true);
  });

  it('F: a mixed table declares its parts, and only a pooled part needs the test', () => {
    const tables = measuredTableRecords();
    const none = { untested: [], refuted: [] };
    const apart = Object.entries(tables).filter(
      ([, rec]) => rec.whose === 'mixed' && !rec.notMeasured && !poolsTwoPopulations(rec)
    );
    // the four Omaha tables: counted as pooled by the rule before, bound to nothing now, and off the untested list
    expect(apart.map(([path]) => path).sort()).toEqual(
      [
        'src/engine/HorseOmahaDefendPrior.data.ts',
        'src/engine/HorseOmahaOpeningBluffRangeTables.json',
        'src/engine/HorseOmahaRiverOpeningRangeTables.json',
        'src/engine/HorseOmahaShownDefence.data.ts',
      ].sort()
    );
    for (const [path, rec] of apart) {
      expect(pooledBeforeParts(rec), path).toBe(true);
      expect(partsProblems(path, rec), path).toEqual([]);
      expect(populationProblems(path, rec, none, undefined, options), path).toEqual([]);
      expect(registry.populationPoolings.untestedFrozen, path).not.toContain(path);
      expect(POPULATION_UNTESTED, path).not.toContain(path);
      // the old behaviour: with its parts taken away the same record is a pooled table with no test
      const silent = { ...rec, parts: undefined, keptApartBy: undefined };
      expect(populationProblems(path, silent, none, undefined, options), path).toHaveLength(1);
      // a part that pools the two binds the table again
      const pooledPart = {
        ...rec,
        keptApartBy: undefined,
        parts: [
          ...rec.parts!,
          { what: 'answers of every player in the same cells', whose: 'pooled' },
        ],
      };
      expect(partsProblems(path, pooledPart), path).toEqual([]);
      expect(populationProblems(path, pooledPart, none, undefined, options), path).toHaveLength(1);
      // the claim is read in the fit: a line that is not there, or a fit that is gone, is a problem
      expect(
        partsProblems(path, {
          ...rec,
          keptApartBy: { ...rec.keptApartBy, pattern: 'everyone is counted alike' },
        })
      ).toHaveLength(1);
      expect(partsProblems(path, rec, () => null)).toHaveLength(1);
      expect(partsProblems(path, { ...rec, keptApartBy: undefined }).length).toBeGreaterThanOrEqual(
        1
      );
    }
    // parts are a mixed table's; one part is not a table of parts; a people part and a Horse part, or a pooled one
    const people = { what: 'cells: the answers of people only', whose: 'people' };
    const horses = { what: 'heroCells: the Horses own shown hands', whose: 'horses' };
    const by = {
      file: 'scripts/ops/omaha-river-opening-range-fit.mjs',
      pattern: 'families\\.people',
    };
    const mixed = { whose: 'mixed', options: [] };
    expect(partsProblems('x', { ...mixed, parts: [people, horses], keptApartBy: by })).toEqual([]);
    expect(
      partsProblems('x', { ...mixed, whose: 'pooled', parts: [people, horses], keptApartBy: by })
        .length
    ).toBeGreaterThanOrEqual(1);
    expect(
      partsProblems('x', { ...mixed, parts: [people], keptApartBy: by }).length
    ).toBeGreaterThanOrEqual(1);
    expect(
      partsProblems('x', { ...mixed, parts: [people, people], keptApartBy: by }).length
    ).toBeGreaterThanOrEqual(1);
    expect(
      partsProblems('x', {
        ...mixed,
        parts: [people, { ...horses, whose: 'mixed' }],
        keptApartBy: by,
      }).length
    ).toBeGreaterThanOrEqual(1);
    expect(partsProblems('x', { ...mixed, keptApartBy: by }).length).toBeGreaterThanOrEqual(1);
    // a mixed table that says nothing of its parts stays where it was: pooled until it says otherwise
    expect(poolsTwoPopulations(mixed)).toBe(true);
    expect(populationProblems('x', mixed, none, undefined, options)).toHaveLength(1);
  });

  it('F: a field total is its own kind, held to the two tables that are one', () => {
    const tables = measuredTableRecords();
    const files = serverSources();
    const kind = Object.entries(tables).filter(([, rec]) => rec.whose === 'field-total');
    expect(kind.map(([path]) => path).sort()).toEqual(Object.keys(FIELD_TOTALS).sort());
    for (const [path, rec] of kind) {
      expect(fieldTotalLawProblems(path, rec, FIELD_TOTALS, files), path).toEqual([]);
      // the old rule: the same table as a pooled one, with nothing said, is an untested pooling
      const none = { untested: [], refuted: [] };
      expect(
        populationProblems(path, { ...rec, whose: 'pooled' }, none, undefined, options)
      ).toHaveLength(1);
      expect(registry.populationPoolings.untestedFrozen, path).not.toContain(path);
      expect(POPULATION_UNTESTED, path).not.toContain(path);
      expect(fieldTotalProblems(path, { ...rec, whose: 'pooled' })).toHaveLength(1);
      expect(fieldTotalProblems(path, { ...rec, fieldTotal: undefined })).toHaveLength(1);
    }
  });

  it('F: a priced per-player table declared as a field total fails, however it is dressed', () => {
    const path = 'src/engine/HorseTournamentFinalAddOnShare.data.ts';
    const real = measuredTableRecords()[path]!;
    const files = serverSources();
    const problems = (
      rec: TableRecord,
      cells: Readonly<Record<string, { se?: number }>> = FIELD_TOTALS[path]!,
      code = files,
      at = path
    ) => fieldTotalLawProblems(at, rec, { [at]: cells }, code).join('\n');
    const cellsAs = (keys: readonly string[]): TableRecord => ({
      ...real,
      fieldTotal: {
        ...real.fieldTotal,
        test: {
          ...real.fieldTotal!.test,
          cells: Object.fromEntries(keys.map((k) => [k, real.fieldTotal!.test!.cells!.paid_all!])),
        },
      },
    });
    // 1. a real one: the re-shove answers (a player's fold by role and chips to add, people 0.26 against Horses 0.51)
    const reshove = 'src/engine/HorseHoldemTournamentShortStackReshove.data.ts';
    const dressed = cellsAs(Object.keys(RESHOVE_RESPONSE));
    expect(fieldTotalLawProblems(reshove, dressed, FIELD_TOTALS, files).join('\n')).toContain(
      'not ruled a field total by name'
    );
    // ... and with its name let in, on its keys and on its readers
    const se = Object.fromEntries(Object.keys(RESHOVE_RESPONSE).map((k) => [k, { se: 0.0046 }]));
    const letIn = problems(dressed, se, files, reshove);
    expect(letIn).toContain("is not keyed by the event's class");
    expect(letIn).toContain('imports the table past');
    // 2. a player's rate keyed by the event's class: the keys pass, the reader does not
    const file = real.fieldTotal!.readBy!.file!;
    const swap = (from: string | RegExp, to: string) => {
      const next = files.map((x) =>
        x.file === file ? { ...x, text: x.text.replace(from, to) } : x
      );
      expect(next.find((x) => x.file === file)!.text).not.toBe(
        files.find((x) => x.file === file)!.text
      );
      return next;
    };
    const product = 'measured.share * (entries + recoveries)';
    expect(problems(real, undefined, swap(product, 'measured.share'))).toContain(
      'as a rate of its own'
    );
    // ... beside a product that is kept, handed to another count, or to a stack
    expect(
      problems(real, undefined, swap(product, `${product} + (measured.share > 0.5 ? 1 : 0)`))
    ).toContain('as a rate of its own');
    expect(problems(real, undefined, swap(product, 'measured.share * heroStack'))).toContain(
      'as a rate of its own'
    );
    // ... read by another module, through the function or past it
    const other = (text: string) => [...files, { file: 'engine/HorseSomethingNew.ts', text }];
    expect(
      problems(real, undefined, other('const p = measuredFinalAddOnShare(t);\nreturn p.share;\n}'))
    ).toContain('HorseSomethingNew.ts reads');
    expect(
      problems(real, undefined, other("import { measuredFinalAddOnShare } from './x.js';"))
    ).toContain('hands measuredFinalAddOnShare on');
    expect(
      problems(
        real,
        undefined,
        other("import { X } from './HorseTournamentFinalAddOnShare.data.js';")
      )
    ).toContain('imports the table past');
    // 3. a total that people do move is a pooled table again: at the table's own error, not one the record invents
    const moved = (over: object): TableRecord => {
      const cells = real.fieldTotal!.test!.cells!;
      return {
        ...real,
        fieldTotal: {
          ...real.fieldTotal,
          test: {
            ...real.fieldTotal!.test,
            cells: { ...cells, paid_all: { ...cells.paid_all!, ...over } },
          },
        },
      };
    };
    expect(problems(moved({ withoutPeople: 0.2104 }))).toContain('needs the populations test');
    expect(problems(moved({ withoutPeople: 0.2104, cellSe: 0.02 }))).toContain(
      "is not the table's own"
    );
    // 4. a cell left out, a bare claim, a third table
    const some = Object.keys(real.fieldTotal!.test!.cells!).slice(1);
    expect(problems(cellsAs(some))).toContain('are not the cells of the table');
    expect(problems({ ...real, fieldTotal: {} })).toContain('fieldTotal.why');
    expect(
      fieldTotalLawProblems('src/engine/HorseNewTotal.data.ts', real, FIELD_TOTALS, files).join()
    ).toContain('not ruled a field total by name');
  });

  it('F: a refuted pooling of people and Horses is on record, and its options are not switched on', () => {
    const pp = registry.populationPoolings;
    const tables = measuredTableRecords();
    const state = JSON.parse(
      readFileSync(join(ROOT, 'docs/horse-option-switch-state.json'), 'utf8')
    ) as { rows: Record<string, { state: string }> };
    expect(Object.keys(pp.refuted).sort()).toEqual(
      [...POPULATION_REFUTED, ...STATED_REFUTED].sort()
    );
    const notHeld = new Set<string>();
    for (const [path, r] of Object.entries(pp.refuted)) {
      expect(r.found && r.closes, path).toBeTruthy();
      expect(r.pools.length, path).toBeGreaterThan(0);
      for (const x of r.pools) {
        expect(x.pooled && x.refuted, x.what).toBe(true);
        expect(x.replacedBy, x.what).toBeUndefined();
        if (STATED_REFUTED.includes(path)) {
          // a stated number: people alone, 40 answers or more, 3 standard errors away from it
          expect(statedProblems(x), x.what).toEqual([]);
          continue;
        }
        expect(x.stated, x.what).toBeUndefined();
        expect(namesBoth(x), x.what).toBe(true);
        expect(sameMean(x.groups), x.what).toBeLessThan(0.05);
      }
      // every option that reads the table is named
      if (!STATED_REFUTED.includes(path))
        expect([...(tables[path]?.options ?? [])].sort(), path).toEqual([...r.options].sort());
      for (const [name, why] of Object.entries(r.readButNotHeld ?? {})) {
        expect(READ_BUT_NOT_HELD, `${name}: no new option reads a refuted number`).toContain(name);
        expect(r.options, `${name}: held or not held, not both`).not.toContain(name);
        expect(why.length, `${name}: why it is not held`).toBeGreaterThan(80);
        notHeld.add(name);
      }
      for (const name of r.options) {
        const accepted = r.acceptedOn?.[name];
        if (accepted !== undefined) {
          expect(
            POPULATION_ACCEPTED_ON,
            `${name}: no new option goes on over a refuted pooling`
          ).toContain(name);
          expect(accepted.length, `${name}: the reason it is on`).toBeGreaterThan(80);
          continue;
        }
        expect(
          ['off', 'shadow'],
          `${name} reads ${path}: off or watch-only until ${r.closes}`
        ).toContain(state.rows[name]?.state ?? 'off');
      }
      for (const name of Object.keys(r.acceptedOn ?? {})) expect(r.options, path).toContain(name);
    }
    expect([...notHeld].sort()).toEqual([...READ_BUT_NOT_HELD].sort());
  });

  it('F: a stated number is refuted by people alone, and only when they are far from it', () => {
    const people = { name: 'people', n: 362, mean: 0.102, se: 0.015 };
    const x: Pool = { what: 'x', unit: 'player', stated: 0.035, groups: [people], pooled: true };
    expect(statedProblems(x)).toEqual([]);
    expect(statedProblems({ ...x, stated: 0.09 })).toHaveLength(1);
    expect(statedProblems({ ...x, stated: undefined })).toHaveLength(1);
    expect(statedProblems({ ...x, groups: [{ ...people, n: 14 }] })).toHaveLength(1);
    expect(statedProblems({ ...x, groups: [{ ...people, name: 'Horses' }] })).toHaveLength(1);
    expect(statedProblems({ ...x, groups: [people, people] })).toHaveLength(1);
  });

  it('F: the check refuses an undeclared pooling, a refuted one and groups that do not name the two', () => {
    const none = { untested: [], refuted: [] };
    const rec = { whose: 'pooled', options: [] };
    const alike: Pool = {
      what: 'who acts',
      unit: 'player',
      groups: [
        { name: 'people', n: 400, mean: 0.31, se: 0.02 },
        { name: 'Horses', n: 9000, mean: 0.3, se: 0.004 },
      ],
      pooled: true,
    };
    // the old code: the two tables as they were fitted, with nothing said
    for (const t of POPULATION_REFUTED)
      expect(
        populationProblems(t, measuredTableRecords()[t]!, none, undefined, options)
      ).toHaveLength(1);
    expect(populationProblems('x', rec, none, undefined, options)).toHaveLength(1);
    expect(populationProblems('x', rec, none, [], options)).toHaveLength(1);
    expect(populationProblems('x', rec, none, [alike], options)).toEqual([]);
    expect(populationProblems('x', { ...rec, whose: 'mixed' }, none, [alike], options)).toEqual([]);
    // the re-jam range as it stands: people 19% premium, Horses 37%
    const rejam = registry.populationPoolings.refuted[POPULATION_REFUTED[0]!]!.pools[0]!;
    expect(
      populationProblems('x', rec, none, [{ ...rejam, refuted: undefined }], options)
    ).toHaveLength(1);
    expect(
      populationProblems('x', rec, none, [{ ...alike, pooled: false }], options).length
    ).toBeGreaterThanOrEqual(1);
    const unnamed = {
      ...alike,
      groups: alike.groups.map((g, i) => ({ ...g, name: `group ${i}` })),
    };
    expect(populationProblems('x', rec, none, [unnamed], options)).toHaveLength(1);
    // a people table, a Horse table and a file that holds no measured play are not bound
    for (const whose of ['people', 'people-answering', 'horses'])
      expect(populationProblems('x', { whose }, none, undefined, options)).toEqual([]);
    expect(
      populationProblems('x', { whose: 'pooled', notMeasured: 'a chart' }, none, undefined, options)
    ).toEqual([]);
    // the frozen and the refuted lists stand a table aside, and only by name
    expect(
      populationProblems('x', rec, { untested: ['x'], refuted: [] }, undefined, options)
    ).toEqual([]);
    expect(
      populationProblems('y', rec, { untested: ['x'], refuted: [] }, undefined, options)
    ).toHaveLength(1);
  });

  it('D: the check refuses a refuted pooling, a false p, a split without evidence and a missing test', () => {
    const v66 = registry.shades.V66_RAISE_SHADE!.pools![0]!;
    expect(sameMean(v66.groups)).toBeLessThan(0.05);
    expect(poolProblems('x', [{ ...v66, replacedBy: undefined }], options)).toHaveLength(1);
    expect(poolProblems('x', [{ ...v66, p: 0.5 }], options)).toHaveLength(1);
    // the further apart the groups, the smaller p: never 1 again however far
    let last = 1;
    for (const gap of [0, 1, 2, 5, 10, 19, 21, 40, 100, 1000]) {
      const p = sameMean([
        { name: 'a', n: 9, mean: 0, se: 1 },
        { name: 'b', n: 9, mean: gap, se: 1 },
      ]);
      expect(p, `gap ${gap}`).toBeLessThanOrEqual(last);
      last = p;
    }
    expect(last).toBe(0);
    const alike = v66.groups.map((g) => ({ ...g, mean: 5 }));
    expect(poolProblems('x', [{ ...v66, groups: alike, pooled: false }], options)).toHaveLength(1);
    expect(
      poolProblems(
        'x',
        [
          {
            ...v66,
            groups: [
              { name: 'a', n: 9 },
              { name: 'b', n: 9 },
            ],
          },
        ],
        options
      )
    ).toHaveLength(1);
    expect(poolProblems('x', undefined, options)).toHaveLength(1);
  });
});

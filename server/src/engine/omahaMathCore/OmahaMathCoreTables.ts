/**
 * omahaMathCore measured tables. LEAD RULING: live inputs are PUBLIC INFORMATION ONLY. Every table the core
 * loads carries a `provenance` in OMAHA_MATH_CORE_ALLOWED_PROVENANCE (law test); nothing built from hole cards
 * that were never shown is shipped.
 *
 * peopleTables.v1.json (PLO lead-26 worker sweepH, 2026-12-25): the prior of every opponent the core prices is what
 * PEOPLE did at that spot, never a cell that pools people and Horses. The pooled tables this file read before
 * (publicTables.v4-pooled.json and its companions, lane CORE-POOLED, Nov 20) held every player in one cell and were
 * about 83% Horse play; measured apart in their own keys people and Horses differ (PLO4 fold to a postflop wager
 * 0.412 v 0.532, preflop fold 0.288 v 0.671, fold to a preflop raise 0.300 v 0.661;
 * docs/horse-root-causes.d/the-math-core-priced-people-on-pooled-cells-that-were-horse-play.md). The fit
 * (server/scripts/omaha-math-core-people-fit.ts) counts people's decisions only into this file (a cell exists only when
 * it is measured: 40+ opportunities, 8+ people, nobody over a third); the Horses' own play at the same keys is written
 * to a record outside the engine (docs/horse-measured-table-records/omaha-math-core-horses.v1.json) that no engine
 * module loads. A people cell is read for every opponent with no label: nothing in the engine knows or derives who is
 * a person (law OmahaMathCoreIdentityFree; the owner's rule: stats are measured on people and applied to every
 * bettor). PLO4 and PLO5 are apart: there is no pooled-game cell.
 *
 * Where no people cell is measured (every PLO5 spot but two today: one person gave about 80% of its rows) the lookup returns
 * null or the EQUILIBRIUM REFERENCE of HorseEquilibriumAnchor.ts, and the caller prices on the indifference point of
 * the wager, the break-even non-value share and the reference frequencies. Each lookup returns its key and n for the
 * receipt.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUD_EQUILIBRIUM_ANCHOR, anchorFold } from '../HorseEquilibriumAnchor.js';
import type { Band, Line } from './MeasuredRanges.js';

export function omahaMathCoreTable(name: string): unknown {
  const at = `src/engine/omahaMathCore/${name}`;
  const here = String(import.meta.url);
  const candidates = [
    ...(here.startsWith('file:') ? [fileURLToPath(new URL(`../../../${at}`, here).href)] : []),
    join(process.cwd(), at),
    join(process.cwd(), 'server', at),
  ];
  const found = candidates.find((path) => existsSync(path));
  if (!found)
    throw new Error(
      `omahaMathCore: table ${name} is not beside the engine (${candidates.join(', ')})`
    );
  return JSON.parse(readFileSync(found, 'utf8'));
}
export const OMAHA_MATH_CORE_PUBLIC_TABLE_FILE = 'peopleTables.v1.json';

export const OMAHA_MATH_CORE_ALLOWED_PROVENANCE: ReadonlySet<string> = new Set([
  'public_actions',
  'showdown_only',
  'own_cards_history',
  'population_all_cards_capped',
]);
export type PeopleSection = 'resp' | 'bet' | 'nv' | 'pf' | 'pfresp' | 'tex';
export interface PeopleCell {
  n: number;
  people: number;
  top: number;
  fold?: number;
  call?: number;
  raise?: number;
  check?: number;
  b?: number;
  nv?: number;
  bands?: Record<string, number>;
}
interface PeopleTables {
  version: string;
  fitWindow: { from: string; to: string };
  provenance: Record<PeopleSection, string>;
  rule: { minN: number; minPeople: number; maxOnePersonShare: number };
  people: Record<PeopleSection, Record<string, PeopleCell>>;
}
const RAW = omahaMathCoreTable(OMAHA_MATH_CORE_PUBLIC_TABLE_FILE) as PeopleTables;

/** Every table the core loads, by name, with the provenance of its cells (law: each in the allowed set). */
export const OMAHA_MATH_CORE_TABLES: ReadonlyArray<{ name: string; provenance: string }> = [
  ...new Set(Object.values(RAW.provenance)),
]
  .sort()
  .map((provenance) => ({ name: OMAHA_MATH_CORE_PUBLIC_TABLE_FILE, provenance }));
for (const t of OMAHA_MATH_CORE_TABLES)
  if (!OMAHA_MATH_CORE_ALLOWED_PROVENANCE.has(t.provenance))
    throw new Error('omahaMathCore: a table cell without public provenance cannot load');
export const OMAHA_MATH_CORE_TABLE_VERSION = `${RAW.version}@${RAW.fitWindow.from.slice(0, 10)}..${RAW.fitWindow.to.slice(0, 10)}`;
export const OMAHA_MATH_CORE_PEOPLE_RULE = RAW.rule;
export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type Mode = 'table' | 'lightning';
export type PreflopPosition = 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB';
export type PreflopLevel = 'open' | '3bet' | '4bet' | '5bet+';

export interface FoldCell {
  p: number;
  n: number;
  source: string;
}

/**
 * The first MEASURED people cell among `keys` (each `game|...` in the section's key format), or null. A cell under the
 * rule's floor is refused even if a table holds one (the fit writes none).
 */
export function peopleCell(
  section: PeopleSection,
  keys: readonly string[]
): { key: string; cell: PeopleCell } | null {
  const t = RAW.people[section];
  if (!t) return null;
  for (const key of keys) {
    const cell = t[key];
    if (
      cell &&
      cell.n >= RAW.rule.minN &&
      cell.people >= RAW.rule.minPeople &&
      cell.top <= RAW.rule.maxOnePersonShare + 1e-9
    )
      return { key, cell };
  }
  return null;
}
const RAISE_LINES: ReadonlySet<string> = new Set(['raise', 'check_raise']);

/**
 * People's answer to a wager on this spot (each player's first action after it). A first wager never borrows another
 * size (people fold 0.22 to a small flop bet and 0.44 to a pot bet): its own line, then every first wager of that
 * size. A raise: its own line and size, every raise of that size, then the line and every raise at any size.
 * `source` keeps the old shape `game|people|street|line|band|players (n=N)`; mode is not a key of the people cells.
 */
export function responseTo(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  street: Exclude<Street, 'preflop'>;
  line: Line;
  band: Band;
  players: 'hu' | 'mw';
}): { fold: number; raise: number; n: number; source: string } | null {
  const at = (line: string, band: string) => `${k.game}|${k.street}|${line}|${band}|${k.players}`;
  const keys = RAISE_LINES.has(k.line)
    ? [at(k.line, k.band), at('reraise', k.band), at(k.line, 'all'), at('reraise', 'all')]
    : k.line === 'all'
      ? [at('bet', k.band)]
      : [at(k.line, k.band), at('bet', k.band)];
  const hit = peopleCell('resp', keys);
  if (!hit) return null;
  const [g, st, ln, b, pl] = hit.key.split('|');
  return {
    fold: hit.cell.fold ?? 0,
    raise: hit.cell.raise ?? 0,
    n: hit.cell.n,
    source: `${g}|people|${st}|${ln}|${b}|${pl} (n=${hit.cell.n})`,
  };
}

const PF_LEVELS = ['unopened', 'facing_open', 'facing_3bet', 'facing_4bet+'] as const;
export type PreflopNode = (typeof PF_LEVELS)[number] | 'limped';
const A = HUD_EQUILIBRIUM_ANCHOR;
const refPos = (p: string) => (p === 'UTG' || p === 'HJ' ? 'EP' : p);
/** Share of the hands that do not raise which still call, at the indifference point of a wager of pot share s. */
const callShare = (s: number) => 1 - anchorFold(s);
/** What a call before the flop faces, as a share of the pot: the big blind over the small blind; over the blinds and one
 *  limp; a pot-size open. */
const CALL_PRICE = { unopened: 1 / 0.5, limped: 1 / 2.5, facing_open: 1 } as const;
/**
 * THE EQUILIBRIUM REFERENCE of a preflop node (HorseEquilibriumAnchor.ts, the same rows the lifetime HUD shrinks to):
 * what the core prices where no people cell is measured. The raise share is the reference's (raise first in by position,
 * the 3-bet share); facing a 3-bet or more, the indifference fold with the continuing part split by the reference raise
 * share. A CALL is read from its price, never from the reference's own calling frequency: that reference almost never
 * limps (1% of hands in early position), so reading a player who did limp as that 1% slice gave him a handful of
 * holdings, several limpers collided on every draw, and the core priced itself against random hands (found on the
 * package's first dry run, 2026-12-25: 34 of 305 PLO5 preflop decisions). Of the hands that do not raise, the share that
 * calls is the one that makes the wager indifferent.
 */
export function preflopReference(
  position: string,
  node: PreflopNode
): { fold: number; call: number; raise: number; check: number } {
  if (node === 'unopened' || node === 'limped' || node === 'facing_open') {
    const raise =
      node === 'facing_open' ? A['pf.3bet'] : (A[`pf.pfr@${refPos(position)}`] ?? A['pf.pfr']);
    const call = (1 - raise) * callShare(CALL_PRICE[node]);
    return { fold: 1 - raise - call, call, raise, check: 0 };
  }
  const fold = node === 'facing_3bet' ? A['pf.f3bet'] : A['pf.f4bet'];
  const call = A['pf.c4bet'];
  return { fold, call, raise: Math.max(0, 1 - fold - call), check: 0 };
}
export const OMAHA_MATH_CORE_REFERENCE_SOURCE = 'equilibrium reference (no measured people cell)';

/** People's preflop action frequencies at a node: the position's cell, then every position; else the reference. */
export function preflopNodeFreq(k: { game: string; position: string | null; node: PreflopNode }): {
  fold: number;
  call: number;
  raise: number;
  check: number;
  n: number;
  source: string;
} {
  const pos = k.position ?? 'all';
  const hit = peopleCell('pf', [`${k.game}|${pos}|${k.node}`, `${k.game}|all|${k.node}`]);
  if (hit)
    return {
      fold: hit.cell.fold ?? 0,
      call: hit.cell.call ?? 0,
      raise: hit.cell.raise ?? 0,
      check: hit.cell.check ?? 0,
      n: hit.cell.n,
      source: `people ${hit.key} (n=${hit.cell.n})`,
    };
  return {
    ...preflopReference(pos, k.node),
    n: 0,
    source: `${OMAHA_MATH_CORE_REFERENCE_SOURCE}: ${pos} ${k.node}`,
  };
}

/** Preflop action frequencies (fold/call/raise/check) at a position and raise level: people's, else the reference. */
export function preflopFreq(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  position: PreflopPosition | 'all';
  lvl: 0 | 1 | 2 | 3;
}): { fold: number; call: number; raise: number; check: number; n: number; source: string } | null {
  return preflopNodeFreq({ game: k.game, position: k.position, node: PF_LEVELS[k.lvl] });
}

/** Fold rate facing a preflop raise (open / 3-bet / 4-bet+): people's at that position, else the reference. */
export function preflopFoldToRaise(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  position: PreflopPosition | 'all';
  facing: 'facing_open' | 'facing_3bet' | 'facing_4bet+';
}): FoldCell | null {
  const c = preflopNodeFreq({ game: k.game, position: k.position, node: k.facing });
  return { p: c.fold, n: c.n, source: c.source };
}

/** How often a person wagers on this line when he can (his turn, no wager yet on the street). */
export function betRate(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  street: Exclude<Street, 'preflop'>;
  line: Line;
  players: 'hu' | 'mw';
}): { b: number; n: number; source: string; size: number } | null {
  const at = (line: string) => `${k.game}|${k.street}|${line}|${k.players}`;
  const hit = peopleCell('bet', k.line === 'all' ? [at('all')] : [at(k.line), at('all')]);
  if (!hit) return null;
  return {
    b: hit.cell.b ?? 0,
    n: hit.cell.n,
    size: typicalSize(hit.cell.bands),
    source: `people ${hit.key} (n=${hit.cell.n})`,
  };
}

/** Wager sizes of a street's first wagers (people's measured size bands). */
export function betBands(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  street: Exclude<Street, 'preflop'>;
  players: 'hu' | 'mw';
}): { bands: Record<string, number>; key: string } | null {
  const hit = peopleCell('bet', [`${k.game}|${k.street}|all|${k.players}`]);
  return hit && hit.cell.bands ? { bands: hit.cell.bands, key: `people ${hit.key}` } : null;
}

/** The non-value share of a first wager on this line, from the hands people showed at showdown. */
export function wagerNonValue(k: {
  game: 'plo4' | 'plo5';
  mode: Mode;
  street: Exclude<Street, 'preflop'>;
  line: Line;
  band: Band;
  players: 'hu' | 'mw';
}): { nv: number; n: number; source: string } | null {
  const at = (line: string) => `${k.game}|${k.street}|${line}`;
  const hit = peopleCell(
    'nv',
    k.line === 'all' || RAISE_LINES.has(k.line) ? [at(k.line)] : [at(k.line), at('all')]
  );
  if (!hit || typeof hit.cell.nv !== 'number') return null;
  return { nv: hit.cell.nv, n: hit.cell.n, source: `people ${hit.key} shown (n=${hit.cell.n})` };
}

/** The median wager size (share of the pot) of a line's measured size bands. */
function typicalSize(bands: Record<string, number> | undefined): number {
  const mid: Record<string, number> = { small: 0.33, half: 0.5, twothirds: 0.7, pot: 1, allin: 1 };
  const order = ['small', 'half', 'twothirds', 'pot', 'allin'];
  const total = bands ? order.reduce((x, k) => x + (bands[k] ?? 0), 0) : 0;
  if (!bands || !(total > 0)) return 0.66;
  let acc = 0;
  for (const k of order) {
    acc += bands[k] ?? 0;
    if (acc >= total / 2) return mid[k];
  }
  return 0.66;
}

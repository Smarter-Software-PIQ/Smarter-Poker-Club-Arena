/**
 * HOW PEOPLE PLAY, AS THE FIRST GUESS ABOUT A STRANGER (PLO lead-26 worker pooled42, 2026-12-25). Writes
 * src/engine/HorseOpponentPeopleAveragesHoldem.json (--game holdem) or HorseOpponentPeopleAveragesOmaha.json (--game omaha),
 * read by HorseOpponentPeopleAverages.ts under the three OpponentAveragesComeFromPeople options (default OFF).
 * Root cause: docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md.
 *
 *   tsx scripts/opponent-people-averages-fit.ts --game <holdem|omaha> --in <rows.ndjson[.gz]> --out <json> --version <label>
 *        [--from <iso>] [--to <iso>]
 *
 * THE ROWS: every hand with a person seated (pull kinds nlh-shown and plo-raw). No card is read. All-In-Or-Fold,
 * satellites and bomb pots are left out. One hand is counted by exploitHandIncrements, the live counters' own code, so a
 * fold the clock made is nobody's; the table size is the engine's readScopeOf.
 *
 * ONLY PEOPLE ARE IN A CELL. NO PERSON CARRIES ONE: his answers weigh at most a fifth of the cell. A cell is read at 40
 * answers and 8 people; one that is not carries the first broader people cell that is (`from` names it): the same game
 * and format at every size, the same game in every format, PLO4 and PLO5 together. There is no Horse cell to fall to.
 */
import { createReadStream, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';
import {
  EXPLOIT_STATS,
  exploitHandIncrements,
  type ExploitCounters,
  type ExploitHandAction,
  type ExploitStat,
} from '../src/engine/HorseOpponentExploit.js';
import { readScopeOf } from '../src/engine/HorseMind.js';
// @ts-expect-error untyped pure ops library
import { sameMean } from '../../scripts/ops/holdem-tournament-raise-defence-people-fit.mjs';

export const GATES = Object.freeze({ minN: 40, minPeople: 8, personShareMax: 0.2 });
export const SIZES = ['hu', 'short', 'full'] as const;
/** Each statistic's successes and opportunities in the live counters. */
export const COUNTED: Readonly<Record<ExploitStat, readonly [string, string]>> = {
  vpip: ['vpip', 'hands'],
  pfr: ['pfr', 'hands'],
  rfi: ['rfi', 'rfiOpp'],
  threeBet: ['threeBet', 'threeBetOpp'],
  foldTo3Bet: ['foldTo3Bet', 'foldTo3BetOpp'],
  betCheckedTo: ['betCheckedTo', 'betCheckedToOpp'],
  foldToBet: ['foldToBet', 'foldToBetOpp'],
  riverCall: ['riverCall', 'riverCallOpp'],
};
type Row = Record<string, any>;
export interface FitHand {
  id: string;
  game: 'nlh' | 'plo4' | 'plo5';
  format: 'cash' | 'tournament';
  size: (typeof SIZES)[number];
  ts: string;
  people: Set<string>;
  acts: ExploitHandAction[];
}
const fullRaise = (action: string, amount: unknown, toCall: unknown): boolean | undefined =>
  action === 'all_in' ? Number(amount) > Number(toCall ?? 0) : undefined;
const iso = (x: unknown): string => String(x ?? '').replace(' ', 'T');

/** A row of either pull kind as one hand, or null when it is not a hand these cells count. */
export function handOf(r: Row): FitHand | null {
  if (r.taof || r.stage?.satellite || r.bomb_pot) return null;
  const holdem = Array.isArray(r.acts);
  const game = holdem ? 'nlh' : String(r.gv ?? '').toLowerCase();
  if (game !== 'nlh' && game !== 'plo4' && game !== 'plo5') return null;
  const players: [number, string, boolean][] = (r.pl ?? []).map((p: any) =>
    holdem ? [Number(p[0]), String(p[1]), !!p[4]] : [Number(p.seat), String(p.userId), !!p.isHorse]
  );
  const at = new Map(players.map(([seat, id]) => [seat, id]));
  const acts: ExploitHandAction[] = holdem
    ? r.acts.map((a: any[]) => ({
        userId: at.get(Number(a[0])),
        stage: a[1],
        action: a[2],
        amount: Number(a[3] ?? 0),
        origin: a[4] ?? undefined,
        isFullRaise: fullRaise(a[2], a[3], a[6]),
      }))
    : (r.ba ?? []).map((a: any) => ({
        userId: at.get(Number(a.seat)),
        stage: a.stage,
        action: a.action,
        amount: Number(a.amount ?? 0),
        origin: a.origin ?? undefined,
        isFullRaise: fullRaise(a.action, a.amount, a.toCall),
      }));
  return {
    id: String(r.id ?? r.hid ?? ''),
    game,
    format: (holdem ? r.tid : r.tournament_id) ? 'tournament' : 'cash',
    size: readScopeOf(game, players.length).split(':')[1] as FitHand['size'],
    ts: iso(r.ts ?? r.created_at),
    people: new Set(players.filter(([, , horse]) => !horse).map(([, id]) => id)),
    acts,
  };
}

/** The largest number of answers one person may weigh so that nobody holds over a fifth; null with under five people. */
export function personCap(counts: readonly number[], share = GATES.personShareMax): number | null {
  if (counts.length * share < 1 - 1e-12) return null;
  const max = Math.max(...counts);
  const holds = (c: number) =>
    Math.min(max, c) <= share * counts.reduce((a, n) => a + Math.min(n, c), 0) + 1e-9;
  if (holds(max)) return max;
  let lo = 0;
  let hi = max;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (holds(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}
export interface PeopleCell {
  mean: number;
  se: number;
  n: number;
  players: number;
  topWeight: number;
}
const round = (x: number, d = 4): number => Math.round(x * 10 ** d) / 10 ** d;
/** One cell from each person's [successes, opportunities]; null when it is not measured. */
export function peopleCell(rows: readonly (readonly [number, number])[]): PeopleCell | null {
  const used = rows.filter(([, n]) => n > 0);
  const n = used.reduce((a, [, x]) => a + x, 0);
  const cap = personCap(used.map(([, x]) => x));
  if (n < GATES.minN || used.length < GATES.minPeople || cap === null || !(cap > 0)) return null;
  const w = used.map(([, x]) => Math.min(x, cap));
  const W = w.reduce((a, x) => a + x, 0);
  const mean = used.reduce((a, [s, x], i) => a + (w[i]! * s) / x, 0) / W;
  const v = used.reduce((a, [s, x], i) => a + (w[i]! * (s / x - mean)) ** 2, 0);
  const k = used.length;
  return {
    mean: round(mean),
    se: round(Math.sqrt((k / (k - 1)) * v) / W, 6),
    n,
    players: k,
    topWeight: round(Math.max(...w) / W),
  };
}

type Tally = Map<string, Map<string, [number, number]>>;
/** One hand's people into `t`; its Horses, when `beside` is given, into that: never into a cell. */
export function countHand(people: Tally, h: FitHand, beside?: Tally): void {
  for (const [id, c] of exploitHandIncrements(h.acts)) {
    const t = h.people.has(id) ? people : beside;
    if (!t) continue;
    const row = c as unknown as Partial<Record<keyof ExploitCounters, number>> &
      Record<string, number>;
    const family = h.game === 'nlh' ? [] : ['omaha:all:all'];
    for (const key of [
      `${h.game}:${h.format}:${h.size}`,
      `${h.game}:${h.format}:all`,
      `${h.game}:all:all`,
      ...family,
    ])
      for (const stat of EXPLOIT_STATS) {
        const [s, o] = COUNTED[stat];
        const n = Number(row[o] ?? 0);
        if (!(n > 0)) continue;
        const cell = `${key}|${stat}`;
        let players = t.get(cell);
        if (!players) t.set(cell, (players = new Map()));
        const x = players.get(id) ?? [0, 0];
        players.set(id, [x[0] + Number(row[s] ?? 0), x[1] + n]);
      }
  }
}
/** Where an unmeasured cell looks, narrow to broad: people cells only. */
export const broaderOf = (game: string, format: string): string[] => [
  `${game}:${format}:all`,
  `${game}:all:all`,
  ...(game === 'nlh' ? [] : ['omaha:all:all']),
];
/** The table: every cell of every game, format and size, measured or carried from a broader people cell. */
export function tableOf(t: Tally, columns: readonly (readonly [string, string])[]) {
  const cells: Record<string, PeopleCell & { from: string }> = {};
  for (const [game, format] of columns)
    for (const size of SIZES)
      for (const stat of EXPLOIT_STATS) {
        const own = `${game}:${format}:${size}`;
        const from = [own, ...broaderOf(game, format)].find((k) =>
          peopleCell([...(t.get(`${k}|${stat}`)?.values() ?? [])])
        );
        if (!from) throw new Error(`no people cell for ${own} ${stat}`);
        cells[`${own}:${stat}`] = {
          ...peopleCell([...t.get(`${from}|${stat}`)!.values()])!,
          from,
        };
      }
  return cells;
}

/**
 * What the table keeps apart and what it puts together, each with its test. People and the Horses at the same tables are
 * kept apart (hands played, every size). Fold to a 3-bet is put together over the table sizes where one size is thin.
 */
export function poolsOf(
  people: Tally,
  horses: Tally,
  columns: readonly (readonly [string, string])[]
) {
  const group = (name: string, rows?: Map<string, [number, number]>) => {
    const c = peopleCell([...(rows?.values() ?? [])]);
    return c && c.se > 0
      ? { name, n: c.n, players: c.players, mean: c.mean, se: round(c.se, 6) }
      : null;
  };
  const unit = 'rate, a player at most a fifth of the weight, standard error over players';
  const pool = (what: string, pooled: boolean, all: (ReturnType<typeof group> | null)[]) => {
    const groups = all.filter((g) => g !== null);
    return groups.length < 2
      ? []
      : [{ what, unit, groups, p: round(sameMean(groups) as number), pooled }];
  };
  return columns.flatMap(([game, format]) => {
    const all = `${game}:${format}:all`;
    return [
      ...pool(
        `${game} ${format}, hands played: people and Horses, kept apart (no Horse is in a cell)`,
        false,
        [
          group('people', people.get(`${all}|vpip`)),
          group('Horses at the same tables', horses.get(`${all}|vpip`)),
        ]
      ),
      ...pool(
        `${game} ${format}, fold to a 3-bet: people at each table size, put together for a size that is thin`,
        true,
        SIZES.map((z) => group(z, people.get(`${game}:${format}:${z}|foldTo3Bet`)))
      ),
    ];
  });
}

async function main(argv: string[]): Promise<void> {
  const f: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) f[argv[i]!.replace(/^--/, '')] = argv[i + 1]!;
  if (!f.in || !f.out || !f.version || !['holdem', 'omaha'].includes(f.game ?? ''))
    throw new Error('--game holdem|omaha --in <rows.ndjson[.gz]> --out <json> --version <label>');
  const raw = createReadStream(f.in);
  const lines = createInterface({
    input: f.in.endsWith('.gz') ? raw.pipe(createGunzip()) : raw,
    crlfDelay: Infinity,
  });
  const from = f.from ? Date.parse(f.from) : -Infinity;
  const to = f.to ? Date.parse(f.to) : Infinity;
  const t: Tally = new Map();
  const horses: Tally = new Map();
  const seen = new Set<string>();
  const people = new Set<string>();
  let hands = 0;
  let first = '';
  let last = '';
  for await (const line of lines) {
    if (!line) continue;
    const h = handOf(JSON.parse(line));
    if (!h || (h.game === 'nlh') !== (f.game === 'holdem') || !h.people.size) continue;
    const ms = Date.parse(h.ts);
    if (!(ms >= from && ms < to) || seen.has(h.id)) continue;
    if (h.id) seen.add(h.id);
    hands += 1;
    if (!first || h.ts < first) first = h.ts;
    if (h.ts > last) last = h.ts;
    for (const id of h.people) people.add(id);
    countHand(t, h, horses);
  }
  const columns =
    f.game === 'holdem'
      ? ([
          ['nlh', 'cash'],
          ['nlh', 'tournament'],
        ] as const)
      : ([
          ['plo4', 'cash'],
          ['plo5', 'cash'],
        ] as const);
  const table = {
    schema: 'horse-opponent-people-averages/v1',
    version: f.version,
    whose: 'people',
    source: { from: first, to: last, hands, people: people.size },
    gates: GATES,
    cells: tableOf(t, columns),
    pools: poolsOf(t, horses, columns),
  };
  writeFileSync(f.out, `${JSON.stringify(table, null, 2)}\n`);
  console.log(JSON.stringify({ hands, people: people.size, first, last }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main(process.argv.slice(2));

#!/usr/bin/env node
/**
 * THE FIT OF HorseSatOutSeatFoldShare.json (PLO lead-26 worker seat37, 2026-12-25; option
 * horseBetsWhenEveryOpponentIsSatOut). READ-ONLY pull, offline fit.
 *
 * WHAT IT COUNTS. No Limit Hold'em tournament hands with a person seated. A SEAT-HAND is a person's seat that was sat
 * out with chips behind when a Horse decision of the hand was asked, and that then faced a bet in that hand. It folded
 * (the engine folding for it, or the person back in time and folding) or it put chips in (the person came back). One
 * count per seat and hand: the seat's first action after the first Horse decision that saw it sat out, when that
 * action faced a bet. Public actions only: no card is selected or read.
 *
 * HOW A DECISION SAYS A SEAT WAS SAT OUT.
 *   - the decision record's `so` (the sat-out opponents still in the hand, one number with a bit per seat; from the
 *     build that carries this option);
 *   - before it, only for hands created before 2026-12-25T14:20:00Z (#14409 merged then; from its release on the
 *     record's `or` counts a sat-out seat like any opponent) and only on decisions that name their view (`om`): a
 *     dealt seat that has not folded and is missing from `or`, which until then listed every opponent that was not
 *     folded and not sat out.
 *   A hand between the two (a build with #14409 and without `so`) says nothing and is not counted.
 *
 *   node scripts/ops/sat-out-seat-fold-share-fit.mjs fit --in <rows.ndjson.gz> --out <table.json> --from <ISO> --to <ISO>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

/** Before this instant (and only on decisions that name their view) a seat missing from `or` was sat out. */
export const OR_LISTS_SAT_OUT_SEATS_FROM = '2026-12-25T14:20:00Z';
export const SAT_OUT_FOLD_SHARE_MIN_N = 1000;

/** One row per No Limit Hold'em tournament hand with a person seated and a Horse decision record. SELECT only. */
export function pullSql(from, to) {
  return `with r as materialized (
  select d.hand_id, d.decisions from public.ca_horse_decision_records d
  where d.played_at >= '${from}'::timestamptz - interval '30 minutes' and d.played_at < '${to}'::timestamptz
    and d.tournament and d.game_variant = 'nlh'),
h as materialized (
  select hh.id, hh.created_at, hh.players, hh.actions from public.hand_history hh
  where hh.id = any (array(select hand_id from r)) and hh.created_at >= '${from}' and hh.created_at < '${to}'
    and hh.has_human and hh.game_variant = 'nlh' and hh.tournament_id is not null)
select jsonb_build_object(
 'id', h.id, 't', h.created_at,
 'aof', coalesce((select bool_or((a#>>'{publicNode,allInOrFold}')::boolean) from jsonb_array_elements(h.actions) a where a ? 'publicNode'), false),
 'pl', (select jsonb_agg(jsonb_build_object('s', (pl->>'seat')::int, 'u', pl->>'userId',
          'h', coalesce((select p.is_horse from public.profiles p
                         where p.id = case when pl->>'userId' ~ '^[0-9a-f-]{36}$' then (pl->>'userId')::uuid end), true))
          order by (pl->>'seat')::int)
        from jsonb_array_elements(h.players) pl),
 'dec', (select jsonb_agg(jsonb_build_object('o', (x->>'o')::int, 's', (x->>'s')::int, 'so', x->'so', 'v', x ? 'om',
          'or', (select jsonb_agg((q->>0)::int) from jsonb_array_elements(case when jsonb_typeof(x->'or') = 'array' then x->'or' else '[]'::jsonb end) q))
          order by (x->>'o')::int)
        from jsonb_array_elements(r.decisions) x where x ? 'o' and x ? 's'),
 'ac', (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', coalesce((a#>>'{publicNode,toCall}')::numeric, 0), a->>'origin') order by o)
        from jsonb_array_elements(h.actions) with ordinality x(a, o))
) as j
from h join r on r.hand_id = h.id
order by h.created_at`;
}

/** The seat-hands of one pulled hand: [{ seat, user, fold, origin }]. Pure. */
export function seatHandsOf(row) {
  const players = Array.isArray(row?.pl) ? row.pl : [];
  const actions = Array.isArray(row?.ac) ? row.ac : [];
  const decisions = Array.isArray(row?.dec) ? row.dec : [];
  const person = new Map(players.filter((p) => p && p.h === false).map((p) => [p.s, p.u]));
  const orSaysIt = Date.parse(row?.t) < Date.parse(OR_LISTS_SAT_OUT_SEATS_FROM);
  const first = new Map(); // seat -> ordinal of the first Horse decision that saw it sat out
  for (const d of decisions) {
    if (!d || !Number.isInteger(d.o) || !Number.isInteger(d.s)) continue;
    let sat = null;
    if (Number.isInteger(d.so) && d.so > 0)
      // the stored `so` is one number, a bit per seat (HorseDecisionRecord.ts)
      sat = players.map((p) => p.s).filter((s) => (d.so >> s) & 1);
    else if (orSaysIt && d.v === true) {
      const counted = new Set(Array.isArray(d.or) ? d.or : []);
      const folded = new Set(
        actions
          .slice(0, d.o)
          .filter((a) => a[1] === 'fold')
          .map((a) => a[0])
      );
      sat = players.map((p) => p.s).filter((s) => s !== d.s && !folded.has(s) && !counted.has(s));
    }
    if (!sat) continue;
    for (const s of sat) if (!first.has(s) || first.get(s) > d.o) first.set(s, d.o);
  }
  const out = [];
  for (const [seat, o] of first) {
    if (!person.has(seat)) continue; // a person's seat only: the table measures people
    const next = actions.slice(o + 1).find((a) => a[0] === seat && a[1] !== 'return');
    if (!next || !(Number(next[2]) > 0)) continue; // no further action, or it was free to check
    out.push({ seat, user: person.get(seat), fold: next[1] === 'fold', origin: next[3] ?? null });
  }
  return out;
}

/** Share with its error clustered by person (a ratio of sums over people). */
function clustered(events) {
  const by = new Map();
  for (const e of events) {
    const c = by.get(e.user) ?? { n: 0, f: 0 };
    c.n++;
    if (e.fold) c.f++;
    by.set(e.user, c);
  }
  const n = events.length;
  const folds = events.filter((e) => e.fold).length;
  const share = n ? folds / n : 0;
  const k = by.size;
  let ss = 0;
  for (const c of by.values()) ss += (c.f - share * c.n) ** 2;
  // never read a cell with no observed non-fold as certain: at least the error of half a miss in n
  const se = n ? Math.max(k > 1 ? Math.sqrt((k / (k - 1)) * ss) / n : 0, 0.5 / n) : null;
  const top = Math.max(0, ...[...by.values()].map((c) => c.n));
  const personMean = k ? [...by.values()].reduce((a, c) => a + c.f / c.n, 0) / k : null;
  return { n, folds, share, se, people: k, topShare: n ? top / n : null, personMean };
}
const r6 = (x) => (x === null ? null : Math.round(x * 1e6) / 1e6);
const cell = (c) => ({
  n: c.n,
  folds: c.folds,
  share: r6(c.share),
  se: r6(c.se),
  people: c.people,
  topShare: r6(c.topShare),
  personMean: r6(c.personMean),
});

/** Upper tail of a chi-square with one degree of freedom for two groups (the law recomputes it from the groups). */
function pTwo(a, b) {
  const wa = 1 / a.se ** 2;
  const wb = 1 / b.se ** 2;
  const mu = (wa * a.share + wb * b.share) / (wa + wb);
  const x = wa * (a.share - mu) ** 2 + wb * (b.share - mu) ** 2;
  // erfc(sqrt(x / 2)) by a continued-fraction-free series good to 1e-7
  const z = Math.sqrt(x / 2);
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return Math.min(1, Math.max(0, poly * Math.exp(-z * z)));
}

/** The table from pulled rows. Pure and deterministic. */
export function fitRows(rows, { from, to }) {
  const events = [];
  let hands = 0;
  for (const row of rows) {
    hands++;
    for (const e of seatHandsOf(row))
      events.push({ ...e, t: Date.parse(row.t), id: row.id, aof: row.aof === true });
  }
  events.sort((a, b) => a.t - b.t || String(a.id).localeCompare(String(b.id)) || a.seat - b.seat);
  const all = clustered(events);
  const half = Math.floor(events.length / 2);
  const first = clustered(events.slice(0, half));
  const second = clustered(events.slice(half));
  const group = (name, c) => ({ name, n: c.n, players: c.people, mean: r6(c.share), se: r6(c.se) });
  const p = first.n && second.n ? pTwo(first, second) : null;
  // the table pools All-In-Or-Fold tables with every other table: said and tested
  const aofTables = clustered(events.filter((e) => e.aof));
  const otherTables = clustered(events.filter((e) => !e.aof));
  const pTables = aofTables.n && otherTables.n ? pTwo(aofTables, otherTables) : null;
  return {
    version: 1,
    what: "No Limit Hold'em tournament hands with a person seated: a person's seat that was sat out with chips behind when a Horse decision was asked and then faced a bet in that hand (a seat-hand, counted once); folds = it folded (the engine for it, or the person back in time), n - folds = the person came back and put chips in; share = folds / n with its error clustered by person (se), people = the accounts, topShare = the largest account's share of n, personMean = the mean of the accounts' own shares. Public actions only; no card.",
    fitWindow: { from, to },
    source: {
      hands,
      seatHands: all.n,
      people: all.people,
      allInOrFoldSeatHands: aofTables.n,
      otherSeatHands: otherTables.n,
    },
    minN: SAT_OUT_FOLD_SHARE_MIN_N,
    cells: { nlh_tournament: cell(all) },
    pools: [
      {
        what: 'the first and the second half of the window (seat-hands in the order they were played)',
        unit: 'share of sat-out seats facing a bet that folded; a seat-hand counted once; error clustered by person',
        groups: [group('first half', first), group('second half', second)],
        ...(p === null ? {} : { p: Math.round(p * 1e4) / 1e4 }),
        pooled: true,
      },
      ...(pTables === null
        ? []
        : [
            {
              what: 'All-In-Or-Fold tables and every other table',
              unit: 'share of sat-out seats facing a bet that folded; a seat-hand counted once; error clustered by person',
              groups: [
                group('All-In-Or-Fold tables', aofTables),
                group('other tables', otherTables),
              ],
              p: Math.round(pTables * 1e4) / 1e4,
              pooled: true,
            },
          ]),
    ],
  };
}

/** The table's cells as one number each (scripts/ops/horse-measured-table-fits.mjs). */
export const satOutFoldShareCells = (t) =>
  Object.fromEntries(
    Object.entries(t?.cells ?? {}).map(([k, c]) => [`cells:${k}`, { value: c.share, n: c.n }])
  );
/** The per-cell error of a refit: clustered by person, as the table stores it. */
export const satOutFoldShareRecent = (cells, refit) =>
  Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const t = refit?.cells?.[k.replace(/^cells:/, '')] ?? {};
      return [
        k,
        {
          n: c.n,
          players: t.people ?? 0,
          value: c.value,
          se: t.se ?? null,
          topShare: t.topShare ?? null,
          unit: 'person',
        },
      ];
    })
  );

function main(argv) {
  const [cmd, ...rest] = argv;
  const arg = (k) => {
    const i = rest.indexOf(k);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (cmd !== 'fit' || !arg('--in') || !arg('--out') || !arg('--from') || !arg('--to')) {
    process.stderr.write(
      'usage: sat-out-seat-fold-share-fit.mjs fit --in <rows.ndjson.gz> --out <table.json> --from <ISO> --to <ISO>\n'
    );
    return 64;
  }
  const rows = gunzipSync(readFileSync(arg('--in')))
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const table = fitRows(rows, { from: arg('--from'), to: arg('--to') });
  writeFileSync(arg('--out'), JSON.stringify(table, null, 2) + '\n');
  process.stdout.write(
    `${table.source.hands} hands, ${table.cells.nlh_tournament.n} seat-hands, ${table.cells.nlh_tournament.folds} folds\n`
  );
  return 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(main(process.argv.slice(2)));

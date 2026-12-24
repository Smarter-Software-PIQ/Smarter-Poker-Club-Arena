/**
 * WHAT LOOSE PLAYERS HOLD WHEN THEY MOVE ALL IN BEFORE THE FLOP, NLH CASH (PLO/NLH lane worker cashjam24, 2026-12-22).
 * Feeds server/src/engine/HorseHoldemCashPreflopJamRanges.json, read by holdemCashPreflopAllInCallIsPriced
 * (HorseHoldemCashPreflopAllInCall.ts). Root cause: docs/horse-root-causes.d/the-cash-preflop-all-in-call-never-read-the-price.md.
 *
 * From server/:  node --import tsx ../scripts/ops/holdem-cash-preflop-jam-fit.mjs fit --in <hands.ndjson[.gz]> --out <json> --version <label>
 *
 * The pull (kind nlh-cash-preflop of horse-measured-table-pull.mjs) selects, for every NLH cash hand with a person seated,
 * the preflop PUBLIC actions with their public nodes and the cards of showdown entries with mucked = false. No unshown card.
 *
 * A counted jam: a full raise that puts its maker all in, by a person, 3 or more dealt in, no bomb pot, no straddle, no
 * All-In-Or-Fold; his cards tabled at showdown. Role = the full raises before it: open (0), rejam (1), over3 (2), over4
 * (3 or more). Loose = the option's own rule on his record over the window (looseOf below, the same arithmetic the engine
 * reads from horse_exact_profiles.long_counters: hands and VPIP hands at a 120-hand half-life, this ring size plus the
 * other one, 16 hands of the table size's starting guess, 0.38 or more on 20 straight hands of evidence).
 * EACH PERSON COUNTS ONCE: his jams of a cell average to one distribution. A role cell is his role's people pulled toward
 * the same people's jams of every read role with POOL_PEOPLE people of weight. A role with fewer than MIN_PEOPLE people is
 * refused (listed, never read). eq[h] = the equity of hand class h against the cell (engine class table, card removal left
 * out); se[h] = its standard error by a bootstrap over people (400 resamples, fixed seed).
 */
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export const HALF_LIFE_HANDS = 120;
export const DECAY = Math.pow(0.5, 1 / HALF_LIFE_HANDS);
/** The decayed count of 20 straight hands. */
export const MIN_EVIDENCE = (1 - Math.pow(DECAY, 20)) / (1 - DECAY);
export const PRIOR_HANDS = 16;
/** SCOPED_SHRINK_PRIOR['holdem:full' | 'holdem:short'].vpip of HorseMind.ts (the law checks they agree). */
export const STARTING_VPIP = Object.freeze({ full: 0.2238, short: 0.3633 });
export const LOOSE_VPIP = 0.38;
export const POOL_PEOPLE = 6;
export const MIN_PEOPLE = 5;
export const ROLES = Object.freeze(['open', 'rejam', 'over3', 'over4']);
export const READ_ROLES = Object.freeze(['open', 'rejam', 'over3']);
/** The hand classes the drift read compares (one number each per role). */
export const REFERENCE_CLASSES = Object.freeze([
  'QQ',
  'TT',
  '77',
  'AKo',
  'AQo',
  'ATs',
  'KQs',
  'A5s',
]);

export function cashPreflopSql(from, to) {
  return `select jsonb_build_object('id', h.id, 'ca', h.created_at, 'bb', h.big_blind, 'bomb', h.bomb_pot is not null, 'speed', h.public_memory_domain->>'speed',
 'pl', (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', coalesce((select pr.is_horse from public.profiles pr where pr.id::text = p->>'userId'), false))) from jsonb_array_elements(h.players) p),
 'act', (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'origin', a->'isFullRaise', a->'publicNode'->'currentBet', a->'publicNode'->'seats', a->'publicNode'->'allInOrFold') order by o)
   from jsonb_array_elements(h.actions) with ordinality t(a, o) where a->>'stage' = 'preflop'),
 'shown', (select jsonb_object_agg(s->>'user_id', h.hole_cards -> (s->>'user_id'))
   from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) s
   where coalesce((s->>'mucked')::boolean, false) = false and jsonb_typeof(h.hole_cards) = 'object' and jsonb_typeof(h.hole_cards -> (s->>'user_id')) = 'array')) as hand
 from public.hand_history h where h.has_human and h.tournament_id is null and h.game_variant = 'nlh' and h.created_at >= '${from}' and h.created_at < '${to}' order by h.created_at, h.id`;
}

const VOLUNTARY = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
const RANKS = 'AKQJT98765432';
/** 'AKs' / 'AKo' / 'AA' of two stored cards, or null. */
export function handClassOf(cards) {
  if (!Array.isArray(cards) || cards.length !== 2) return null;
  const r = cards.map((c) => RANKS.indexOf(String(c?.rank) === '10' ? 'T' : String(c?.rank)));
  if (r.some((x) => x < 0)) return null;
  const [a, b] = r[0] <= r[1] ? r : [r[1], r[0]];
  if (a === b) return RANKS[a] + RANKS[b];
  return RANKS[a] + RANKS[b] + (cards[0].suit === cards[1].suit ? 's' : 'o');
}

/**
 * One pulled hand: { size, domain, dealt, acted: [{ user, horse, vpip }], jams: [{ user, horse, role, cls }] }, or null
 * when it is outside the scope (bomb pot, straddle, All-In-Or-Fold, no public node). Pure.
 */
export function cashPreflopHand(h) {
  if (!h || h.bomb || !Array.isArray(h.act)) return null;
  if (h.act.some((a) => a[1] === 'straddle')) return null;
  const first = h.act.find((a) => Array.isArray(a[6]));
  if (!first || h.act.some((a) => a[7] === true)) return null;
  const dealt = first[6].length;
  const who = new Map((h.pl ?? []).map((p) => [p[0], { user: p[1], horse: p[2] === true }]));
  const acted = new Map();
  const jams = [];
  let raises = 0;
  for (const [seat, action, amount, origin, isFullRaise, currentBet, seats] of h.act) {
    const p = who.get(seat);
    if (!p?.user || !VOLUNTARY.has(action) || origin === 'forced') continue;
    // the learner's own rule: a fold with no public origin (a timeout, a disconnect) is no evidence
    if (action === 'fold' && !['player', 'pre_action', 'horse_policy'].includes(origin)) continue;
    const row = acted.get(p.user) ?? { user: p.user, horse: p.horse, vpip: 0 };
    if (action !== 'fold' && action !== 'check') row.vpip = 1;
    acted.set(p.user, row);
    if (!Array.isArray(seats)) continue;
    const full =
      action === 'raise' || action === 'bet' || (action === 'all_in' && isFullRaise === true);
    if (!full) continue;
    const me = seats.find((s) => s[0] === seat);
    const reach = me ? Number(me[1]) + Number(me[2]) : NaN;
    const to = action === 'all_in' ? reach : Number(amount);
    if (Number.isFinite(reach) && reach > Number(currentBet) && to >= reach - 1e-9)
      jams.push({
        user: p.user,
        horse: p.horse,
        role: ROLES[Math.min(raises, 3)],
        cls: handClassOf(h.shown?.[p.user]),
      });
    raises += 1;
  }
  return {
    size: dealt <= 2 ? 'hu' : dealt <= 5 ? 'short' : 'full',
    domain: h.speed === 'lightning' ? 'lightning' : 'table',
    dealt,
    acted: [...acted.values()],
    jams,
  };
}

/** A record of decayed hands and VPIP hands per (player, domain, size), one hand at a time: the learner's arithmetic. */
export class LooseRecord {
  rows = new Map();
  key = (user, domain, size) => `${user}|${domain}|${size}`;
  learn(hand) {
    for (const a of hand.acted) {
      const k = this.key(a.user, hand.domain, hand.size);
      const r = this.rows.get(k) ?? { hands: 0, vpip: 0 };
      this.rows.set(k, { hands: r.hands * DECAY + 1, vpip: r.vpip * DECAY + a.vpip });
    }
  }
  of(user, domain, size) {
    if (size !== 'full' && size !== 'short') return null;
    const z = { hands: 0, vpip: 0 };
    const a = this.rows.get(this.key(user, domain, size)) ?? z;
    const b = this.rows.get(this.key(user, domain, size === 'full' ? 'short' : 'full')) ?? z;
    return { hands: a.hands + b.hands, vpip: a.vpip + b.vpip };
  }
}

/** The looseness the option reads: null below 20 straight hands of evidence or heads-up. */
export function looseOf(record, size) {
  if (!record || !STARTING_VPIP[size] || !(record.hands >= MIN_EVIDENCE - 1e-9)) return null;
  return (record.vpip + PRIOR_HANDS * STARTING_VPIP[size]) / (record.hands + PRIOR_HANDS);
}

/** Every loose person's shown jam of the window: [{ user, role, cls }]. hands: parsed hands in time order. */
export function looseShownJams(hands) {
  const rec = new LooseRecord();
  for (const h of hands) rec.learn(h);
  const out = [];
  for (const h of hands)
    for (const j of h.jams) {
      if (j.horse || !j.cls) continue;
      const v = looseOf(rec.of(j.user, h.domain, h.size), h.size);
      if (v !== null && v >= LOOSE_VPIP) out.push({ user: j.user, role: j.role, cls: j.cls });
    }
  return out;
}

const meanOf = (people, size) => {
  const v = new Float64Array(size);
  for (const idx of people) for (const c of idx) v[c] += 1 / idx.length / people.length;
  return v;
};

/** The role cells of a list of loose shown jams. equity(h, v): class equity; classes: the engine's class order. */
export function jamCells(jams, classes, equity, { resamples = 400, seed = 12345 } = {}) {
  const at = new Map(classes.map((c, i) => [c, i]));
  const n = classes.length;
  const users = [
    ...new Set(jams.filter((j) => READ_ROLES.includes(j.role)).map((j) => j.user)),
  ].sort();
  const by = Object.fromEntries(ROLES.map((r) => [r, new Map()]));
  const all = new Map();
  for (const j of jams) {
    const c = at.get(j.cls);
    if (c === undefined) continue;
    by[j.role].set(j.user, [...(by[j.role].get(j.user) ?? []), c]);
    if (READ_ROLES.includes(j.role)) all.set(j.user, [...(all.get(j.user) ?? []), c]);
  }
  const eqOf = (shares) => {
    const out = new Float64Array(n);
    for (let h = 0; h < n; h++)
      for (let c = 0; c < n; c++) if (shares[c] > 0) out[h] += shares[c] * equity(h, c);
    return out;
  };
  const cellOf = (role, list) => {
    const own = list.map((u) => by[role].get(u)).filter(Boolean);
    const pool = meanOf(list.map((u) => all.get(u)).filter(Boolean), n);
    const o = own.length ? meanOf(own, n) : new Float64Array(n);
    return pool.map((p, i) => (own.length * o[i] + POOL_PEOPLE * p) / (own.length + POOL_PEOPLE));
  };
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  const cells = {};
  const refused = {};
  for (const role of ROLES) {
    const people = by[role].size;
    const count = [...by[role].values()].reduce((a, l) => a + l.length, 0);
    if (!READ_ROLES.includes(role) || people < MIN_PEOPLE) {
      refused[role] = {
        players: people,
        jams: count,
        why: READ_ROLES.includes(role)
          ? `fewer than ${MIN_PEOPLE} people`
          : 'a 5-bet or later is not read',
      };
      continue;
    }
    const shares = cellOf(role, users);
    const eq = eqOf(shares);
    const m = new Float64Array(n);
    const q = new Float64Array(n);
    for (let b = 0; b < resamples; b++) {
      const e = eqOf(
        cellOf(
          role,
          users.map(() => users[Math.floor(rand() * users.length)])
        )
      );
      for (let h = 0; h < n; h++) {
        m[h] += e[h] / resamples;
        q[h] += (e[h] * e[h]) / resamples;
      }
    }
    cells[role] = {
      players: people,
      jams: count,
      pooledPlayers: users.length,
      topShare: r6((1 + POOL_PEOPLE / users.length) / (people + POOL_PEOPLE)),
      shares: [...shares].map(r6),
      eq: [...eq].map(r6),
      se: [...q].map((x, h) => r6(Math.sqrt(Math.max(0, x - m[h] * m[h])))),
    };
  }
  return { cells, refused };
}

/**
 * WHAT THE TABLE POOLS, AND THE TEST THAT IT MAY (aFittedShadeDeclaresWhatItPools.law.test.ts; engine27, 2026-12-23).
 * A role cell is pulled toward the same people's jams of every read role (POOL_PEOPLE), so the read roles are pooled.
 * strength(c) = the equity of class c against a random hand. Each person counts once in a role (his jams of it average);
 * a person who jammed in two roles is in both groups, so the groups are not fully independent. `detects` = the smallest
 * difference between two of the groups this test would find 4 times in 5 (2.8 standard errors): with few people it is
 * large, and a passed test says only that no difference of that size was seen.
 */
export function jamPools(jams, strength) {
  const groups = READ_ROLES.map((role) => {
    const by = new Map();
    for (const j of jams)
      if (j.role === role) by.set(j.user, [...(by.get(j.user) ?? []), strength(j.cls)]);
    const v = [...by.values()].map((x) => x.reduce((a, b) => a + b, 0) / x.length);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const se = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1) / v.length);
    return {
      name: role,
      n: jams.filter((j) => j.role === role).length,
      players: v.length,
      mean: Math.round(mean * 1e4) / 1e4,
      se: Math.round(se * 1e4) / 1e4,
    };
  });
  const w = groups.map((g) => 1 / g.se ** 2);
  const mu = groups.reduce((a, g, i) => a + w[i] * g.mean, 0) / w.reduce((a, b) => a + b, 0);
  const chi2 = groups.reduce((a, g, i) => a + w[i] * (g.mean - mu) ** 2, 0);
  const pairs = groups.flatMap((a, i) => groups.slice(i + 1).map((b) => Math.hypot(a.se, b.se)));
  return [
    {
      what: 'role of the all in (the full raises before it): open, re-raise, over a 3-bet',
      unit: 'equity of the shown hand class against a random hand, each person one number',
      groups,
      chi2: Math.round(chi2 * 100) / 100,
      df: groups.length - 1,
      // three groups, two degrees of freedom: the upper tail of the chi-square is exp(-x / 2)
      p: Math.round(Math.exp(-chi2 / 2) * 1e4) / 1e4,
      detects: Math.round(2.8 * Math.min(...pairs) * 1e4) / 1e4,
      pooled: true,
    },
  ];
}

/** The stored table's cells as one number each: the equity of each reference class against each role. */
export function jamReferenceCells(t) {
  const out = {};
  for (const [role, c] of Object.entries(t.cells ?? {}))
    for (const cls of REFERENCE_CLASSES)
      out[`${role}:${cls}`] = { value: c.eq[t.classes.indexOf(cls)], n: c.jams };
  return out;
}
/** Their error by person, recorded by the fit itself. */
export function jamReferenceRecent(cells, t) {
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const [role, cls] = k.split(':');
      const r = t.cells[role];
      return [
        k,
        {
          n: c.n,
          players: r.players,
          value: c.value,
          se: r.se[t.classes.indexOf(cls)],
          topShare: r.topShare,
          dominated: r.topShare > 1 / 3,
          unit: 'person',
        },
      ];
    })
  );
}

async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const file = arg('in');
  if (argv[0] !== 'fit' || !file || !arg('out')) {
    console.error(
      'usage: fit --in <hands.ndjson[.gz]> --out <json> --version <label> (from server/, node --import tsx)'
    );
    return 64;
  }
  const { HOLDEM_CLASSES } =
    await import('../../server/src/engine/HorseHoldemTournamentAllInCall.ts');
  const { classVsClassEquity } =
    await import('../../server/src/engine/HorseHoldemTournamentRaiseDefence.ts');
  const rows = new Map();
  const src = createReadStream(file);
  for await (const line of createInterface({
    input: file.endsWith('.gz') ? src.pipe(createGunzip()) : src,
  }))
    if (line.trim()) {
      const h = JSON.parse(line);
      rows.set(h.id, h);
    }
  const sorted = [...rows.values()].sort((a, b) =>
    a.ca < b.ca ? -1 : a.ca > b.ca ? 1 : a.id < b.id ? -1 : 1
  );
  const hands = sorted.map(cashPreflopHand).filter(Boolean);
  const jams = looseShownJams(hands);
  const { cells, refused } = jamCells(jams, HOLDEM_CLASSES, classVsClassEquity);
  const combos = HOLDEM_CLASSES.map((c) => (c.length === 2 ? 6 : c.endsWith('s') ? 4 : 12));
  const strength = (cls) =>
    HOLDEM_CLASSES.reduce(
      (a, _, v) => a + (combos[v] / 1326) * classVsClassEquity(HOLDEM_CLASSES.indexOf(cls), v),
      0
    );
  const out = {
    version: arg('version') ?? 'v1',
    note: 'What loose people (public VPIP 0.38 or more on 20+ hands) showed after an all-in raise before the flop in NLH cash, 3+ dealt, by role; each person counted once. GENERATED by scripts/ops/holdem-cash-preflop-jam-fit.mjs. Do not edit by hand.',
    source: {
      from: sorted[0]?.ca ?? null,
      to: sorted.at(-1)?.ca ?? null,
      handsRead: sorted.length,
      handsUsed: hands.length,
      loosePeople: new Set(jams.map((j) => j.user)).size,
      looseShownJams: jams.length,
    },
    rule: {
      looseVpip: LOOSE_VPIP,
      minEvidence: Math.round(MIN_EVIDENCE * 1e6) / 1e6,
      priorHands: PRIOR_HANDS,
      startingVpip: STARTING_VPIP,
      poolPeople: POOL_PEOPLE,
      minPeople: MIN_PEOPLE,
    },
    classes: [...HOLDEM_CLASSES],
    refused,
    pools: jamPools(jams, strength),
    cells,
  };
  writeFileSync(arg('out'), JSON.stringify(out) + '\n');
  console.log(
    JSON.stringify({
      ...out.source,
      refused,
      cells: Object.fromEntries(Object.entries(cells).map(([k, c]) => [k, [c.players, c.jams]])),
      ref: jamReferenceCells(out),
    })
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await main(process.argv.slice(2));

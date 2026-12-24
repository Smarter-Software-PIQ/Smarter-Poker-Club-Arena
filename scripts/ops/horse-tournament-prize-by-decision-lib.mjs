/**
 * What Horses' preflop all-in decisions near the money are worth in PRIZE money, by kind of decision, stage and depth
 * (READ-ONLY; PLO lead-24 worker shortcalls24, 2026-12-21). Method and how to read it:
 * docs/ops/horse-tournament-prize-by-decision.md. Root cause it guards against:
 * docs/horse-root-causes.d/the-all-in-call-price-read-no-prize-and-no-over-callers.md.
 *
 * Every hand played near the money of a completed No Limit Hold'em event is replayed from its public record: the field's
 * stacks (each living player's latest), the event's real prizes, the exact Malmuth-Harville value of a stack (own
 * quadrature, not the engine's module). A Horse's decision is worth the value of what really happened after it (all in
 * preflop against one player: his recorded equity, so the runout is no luck) minus the value of having folded, less the
 * share of an orbit that waiting costs. Units: hundredths of a percent of the prizes paid (bp). Each Horse is one cluster.
 */
export const DEFAULT_DAYS = 7;
export const CELL_MIN = 40;
export const ACT_MIN = 100;
/** The share of an orbit's forced bets a folding stack of 18 bb or less really loses over the next orbit (Dec 4-21). */
export const WAITING_SHARE = 0.14;
export const WAITING_MAX_BB = 18;
export const STAGES = ['within 5%', 'within 2%', 'bubble'];
export const DEPTHS = ['<=15 bb', '15-40 bb'];
export const KINDS = [
  'open all in',
  're-raise all in',
  'cold call of an all in',
  'call after own raise or call',
];

const esc = (x) => String(x).replace(/'/g, "''");
/** Completed regular NLH tournaments of the window with their entrants [user, is Horse, place, prize, out at]. */
export const eventsSql = (from, to) => `select jsonb_build_object('id', t.id, 'ent', (
  select jsonb_agg(jsonb_build_array(p.user_id, coalesce(r.is_horse, false), p.position, p.prize, p.eliminated_at))
  from public.tournament_players p left join public.profiles r on r.id = p.user_id where p.tournament_id = t.id)) as j
from public.tournaments t
where t.game_type = 'NLH' and t.tournament_type = 'MTT' and t.status = 'COMPLETED' and coalesce(t.satellite_seats, 0) = 0
  and not coalesce(t.all_in_or_fold, false) and t.ended_at >= '${esc(from)}'::timestamptz and t.ended_at < '${esc(to)}'::timestamptz
order by t.ended_at, t.id`;
/** The hands of one event since the time given: end stacks, preflop actions, the stage, invested chips and all-in equity.
 *  No hole card is selected. */
export const handsSql = (
  tid,
  since
) => `select jsonb_build_object('id', h.id, 't', h.created_at, 'bb', h.big_blind,
 'pl', (select jsonb_agg(jsonb_build_array(p->'seat', p->'userId', p->'stack')) from jsonb_array_elements(h.players) p),
 'acts', (select jsonb_agg(jsonb_build_array(a->'seat', a->>'action', a->'amount', a->>'origin' = 'forced') order by o)
          from jsonb_array_elements(h.actions) with ordinality x(a, o) where a->>'stage' = 'preflop'),
 'st', (select jsonb_build_array(n #> '{tournamentStage,playersLeft}', n #> '{tournamentStage,spotsPaid}', n #> '{tournamentStage,entrants}', n->'seats',
          coalesce((n #>> '{tournamentStage,lateRegistrationOpen}')::boolean, false) or coalesce((n #>> '{tournamentStage,reentryOpen}')::boolean, false)
          or coalesce((n #>> '{tournamentStage,rebuyOpen}')::boolean, false), n->'smallBlind', n->'ante', n->'anteType')
        from (select jsonb_path_query_first(h.actions, '$[*] ? (exists (@.publicNode)).publicNode') n) q),
 'facts', (select jsonb_object_agg(f.user_id, jsonb_build_array(f.invested, f.all_in_street, f.all_in_equity)) from public.ca_hand_facts f where f.hand_id = h.id)) as j
from public.hand_history h
where h.tournament_id = '${esc(tid)}' and h.created_at >= '${esc(since)}'::timestamptz
order by h.created_at, h.id`;

/** The prize equity of a stack: exponential finishing keys with rate = stack, integrated over the player's own key. */
export function prizeCurve(others, pay, total) {
  const step = 0.2;
  const paid = pay.length;
  const live = others.filter((v) => v > 0);
  const nodes = [];
  for (let x = Math.log(1e-3 / total); x < Math.log(3e5 / total); x += step) {
    const t = Math.exp(x);
    const p = new Float64Array(paid + 1);
    p[0] = 1;
    for (const s of live) {
      const q = Math.exp(-s * t);
      for (let k = paid; k > 0; k--) p[k] = p[k] * (k === paid ? 1 : q) + p[k - 1] * (1 - q);
      p[0] *= q;
    }
    let g = 0;
    for (let k = 0; k < paid; k++) g += p[k] * pay[k];
    nodes.push([t, g]);
    if (p[paid] > 1 - 1e-12) break;
  }
  return (chips) => {
    if (!(chips > 0)) return pay[live.length] ?? 0;
    let v = 0;
    for (const [t, g] of nodes) v += t * Math.exp(-chips * t) * g;
    return (
      v * chips * step + (1 - Math.exp(-chips * nodes[0][0] * Math.exp(-step / 2))) * (pay[0] ?? 0)
    );
  };
}

export const stageOf = (left, paid, entrants) => {
  if (!(left > paid) || !(entrants > 0)) return null;
  if (left === paid + 1) return 'bubble';
  const d = (left - paid) / entrants;
  return d <= 0.02 ? 'within 2%' : d <= 0.05 ? 'within 5%' : null;
};
const depthOf = (bb) => (bb <= 15 ? DEPTHS[0] : bb <= 40 ? DEPTHS[1] : null);

/** Every Horse all-in decision near the money of one event, valued. event: { id, ent }; hands in time order. */
export function decisionsOf(event, hands) {
  const prizes = (event.ent ?? [])
    .filter((e) => e[2] && Number(e[3]) > 0)
    .sort((a, b) => a[2] - b[2])
    .map((e) => Number(e[3]));
  const sum = prizes.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return [];
  const pay = prizes.map((x) => (x / sum) * 1e4);
  const horse = new Map(event.ent.map((e) => [e[0], e[1] === true]));
  const outAt = new Map(event.ent.map((e) => [e[0], e[4] ? Date.parse(e[4]) : Infinity]));
  const last = new Map();
  const out = [];
  for (const h of hands) {
    const end = new Map((h.pl ?? []).map((p) => [p[1], Number(p[2]) || 0]));
    const [left, paid0, entrants0, seats, open, sb0, ante0, anteType] = h.st ?? [];
    const users = new Map((h.pl ?? []).map((p) => [p[0], p[1]]));
    const now = Date.parse(h.t);
    const field = new Map([...last].filter(([u, v]) => v > 0 && (outAt.get(u) ?? Infinity) > now));
    for (const [u, v] of end) last.set(u, v);
    const bb = Number(h.bb);
    const stage =
      seats && !open ? stageOf(left, paid0 || pay.length, entrants0 || event.ent.length) : null;
    if (!stage || !(bb > 0)) continue;
    const start = new Map();
    const dead = new Map();
    const bet = new Map();
    for (const s of seats) {
      const u = users.get(s[0]);
      if (!u) continue;
      const put = Number(s[3]) || 0;
      start.set(u, Number(s[1]) + put);
      bet.set(u, Number(s[2]) || 0);
      dead.set(u, put - (Number(s[2]) || 0));
    }
    for (const u of start.keys()) field.delete(u);
    const missing = left - field.size - start.size;
    if (missing > Math.max(2, 0.12 * left) || missing < -Math.max(1, 0.03 * left)) continue;
    const rest = [...field.values()];
    const known = [...rest, ...start.values()];
    const mean = known.reduce((a, b) => a + b, 0) / known.length;
    for (let i = 0; i < missing; i++) rest.push(mean);
    const total = [...rest, ...start.values()].reduce((a, b) => a + b, 0);
    const value = (chips, table) => prizeCurve([...rest, ...table], pay, total)(chips);
    const facts = h.facts ?? {};
    const invested = (u) => Number(facts[u]?.[0]) || 0;
    const acts = (h.acts ?? []).filter((a) => !a[3] && a[1] !== 'return' && users.has(a[0]));
    const foldedAtAll = new Set(acts.filter((a) => a[1] === 'fold').map((a) => users.get(a[0])));
    const ante = Number(ante0) || 0;
    const orbit =
      (Number(sb0) || bb / 2) + bb + (anteType === 'big_blind' ? ante : ante * start.size);
    let level = bb;
    let raises = 0;
    const chipsIn = new Set();
    const allIn = new Set();
    for (const [seat, action, amount0] of acts) {
      const u = users.get(seat);
      if (!start.has(u) || !['call', 'raise', 'bet', 'all_in'].includes(action)) continue;
      const full = start.get(u) - dead.get(u);
      // a call's amount is the chips added; every other amount is the street total
      const to =
        action === 'call'
          ? Math.min(level, full)
          : Math.max(bet.get(u), Math.min(Number(amount0) || 0, full));
      const raise = to > level + 1e-9;
      const isAllIn = to >= full - 1e-6;
      const facingAllIn = [...allIn].some((w) => bet.get(w) >= level - 1e-9);
      const kind =
        raise && isAllIn
          ? raises === 0
            ? chipsIn.size === 0
              ? KINDS[0]
              : null
            : KINDS[1]
          : !raise && facingAllIn
            ? chipsIn.has(u)
              ? KINDS[3]
              : KINDS[2]
            : null;
      const depth = depthOf(start.get(u) / bb);
      if (kind && depth && horse.get(u)) {
        const posted = dead.get(u) + bet.get(u);
        const others = [...start.keys()].filter((w) => w !== u);
        const fighters = others.filter((w) => invested(w) > 0 && !foldedAtAll.has(w));
        // folded: the pot goes to one of those who fought for it, by their recorded equities
        const eq = (w) => Number(facts[w]?.[2]) || 0;
        const weight = fighters.reduce((a, w) => a + eq(w), 0);
        const put = (w) => (w === u ? posted : invested(w));
        let fold = 0;
        const foldState = (winner) => {
          if (winner === null) return others.map((w) => start.get(w));
          return others.map((w) =>
            w === winner
              ? start.get(w) +
                [...start.keys()].reduce((a, x) => (x === w ? a : a + Math.min(put(x), put(w))), 0)
              : start.get(w) - Math.min(put(w), put(winner))
          );
        };
        const behind = start.get(u) - posted;
        const waits = start.get(u) / bb <= WAITING_MAX_BB ? WAITING_SHARE : 0;
        for (const w of fighters.length ? fighters : [null]) {
          const share = w === null ? 1 : weight > 0 ? eq(w) / weight : 1 / fighters.length;
          const at = prizeCurve([...rest, ...foldState(w)], pay, total);
          const v = at(behind);
          fold += share * (v - waits * (v - at(Math.max(0, behind - orbit))));
        }
        const f = facts[u];
        let real;
        if (fighters.length === 1 && f?.[1] === 'preflop' && f[2] !== null && f[2] !== undefined) {
          const o = fighters[0];
          const lu = invested(u) - dead.get(u);
          const lo = invested(o) - dead.get(o);
          const c = Math.min(lu, lo);
          const deadMoney = [...start.keys()].reduce((a, w) => a + invested(w), 0) - lu - lo;
          const mine = start.get(u) - dead.get(u) - c;
          const table = (his) => others.map((w) => (w === o ? his : start.get(w) - invested(w)));
          const his = start.get(o) - dead.get(o) - c;
          const p = Number(f[2]);
          real =
            p * value(mine + 2 * c + deadMoney, table(his)) +
            (1 - p) * value(mine, table(his + 2 * c + deadMoney));
        } else
          real = value(
            end.get(u) ?? 0,
            others.map((w) => end.get(w) ?? start.get(w))
          );
        out.push({ player: u, kind, stage, depth, value: real - fold });
      }
      if (raise) {
        raises++;
        level = to;
      }
      chipsIn.add(u);
      bet.set(u, to);
      if (isAllIn) allIn.add(u);
    }
  }
  return out;
}

/** Mean, standard error clustered by player, decisions, players. */
export function clustered(rows) {
  const n = rows.length;
  if (n === 0) return { mean: null, se: null, n: 0, players: 0 };
  const mean = rows.reduce((a, r) => a + r.value, 0) / n;
  const g = new Map();
  for (const r of rows) g.set(r.player, (g.get(r.player) ?? 0) + r.value - mean);
  const se = Math.sqrt([...g.values()].reduce((a, x) => a + x * x, 0)) / n;
  return { mean, se, n, players: g.size };
}

/** LEAK: 100 or more and below zero by 3 standard errors (act). WATCH: 40 or more and below by 2. */
export function verdictOf(c) {
  if (c.n < CELL_MIN) return 'TOO FEW';
  if (c.n >= ACT_MIN && c.mean + 3 * c.se < 0) return 'LEAK';
  if (c.mean + 2 * c.se < 0) return 'WATCH';
  return 'OK';
}

export function prizeReport(rows) {
  const cells = [];
  for (const kind of KINDS)
    for (const depth of DEPTHS) {
      const of = rows.filter((r) => r.kind === kind && r.depth === depth);
      for (const stage of ['near the money', ...STAGES]) {
        const c = clustered(stage === 'near the money' ? of : of.filter((r) => r.stage === stage));
        cells.push({ kind, depth, stage, ...c, verdict: verdictOf(c) });
      }
    }
  return {
    cells,
    act: cells.some((c) => c.verdict === 'LEAK'),
    flags: cells.some((c) => c.verdict === 'WATCH'),
    tooFew: cells.every((c) => c.verdict === 'TOO FEW'),
  };
}

export function formatPrizeReport(rep, { from, to, events, hands }) {
  const num = (x) => (x === null ? '      -' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}`.padStart(7));
  const lines = [
    `Horses' preflop all-in decisions near the money, ${from} to ${to}: ${events} events, ${hands} hands`,
    'worth of the decision against folding, hundredths of a percent of the prizes paid (+/- 1 SE, each Horse one cluster)',
  ];
  let head = '';
  for (const c of rep.cells) {
    const h = `${c.kind}, ${c.depth}`;
    if (h !== head) lines.push('', h);
    head = h;
    lines.push(
      `  ${c.stage.padEnd(15)} ${num(c.mean)} +/- ${c.se === null ? '-' : c.se.toFixed(1)}  (${c.n} by ${c.players})  ${c.verdict}`
    );
  }
  return lines.join('\n');
}

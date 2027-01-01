/**
 * THE MEASURED PRICE of a postflop PLO decision (2026-12-25, sweepC).
 * docs/horse-root-causes.d/the-hand-audit-told-horses-to-call-more.md
 *
 * The hand audit priced a call as `equity x (pot + call) - call`, with an equity read from the opponent's last bet alone.
 * Measured on decisions where every card was known, four things were wrong with it:
 *   1. a call for less than the bet was credited with chips the short stack cannot win (they go back, or to a side pot);
 *   2. what the later streets cost was left out: a hand with 42% equity that calls a flop bet gets back 28% of the pot;
 *   3. the opponent's range forgot his earlier streets, so it was too weak in the big pots;
 *   4. rake and the jackpot fee (a tenth of a small pot) were never charged.
 * Here each is measured, from Horses' own dealt cards (every hand, not only the shown ones), in judge-tables.json
 * (horse-hand-audit-omaha-judge-fit.mjs):
 *   ranges    how strong a live player's hand is on this board, given his own public actions so far (never who he is)
 *   caller    how strong the hand is that goes on after a Horse's bet or raise
 *   equity    logit line from the range equity and the pot to the equity against the cards really held, per street
 *   realise   share of the pot a hand gets back when betting is still to come: a + b x eq + c x eq^2, by street, action,
 *             position and stack depth. All in, or on a river that closes, it is the equity itself, less the rake.
 *   folds     how often everybody folds to a Horse's bet or raise, people and Horses apart
 *   people    what is different with a person in the pot, from results alone (no person's cards): an equity line where the
 *             hand is over, a correction of `realise` where it is not
 *   calibrated  which cells were judged on hands outside the fit (horse-calibration-lib.mjs). No verdict leaves another cell.
 *   judges    false: the prices are an estimate and give no verdict at all (mayJudge)
 */
import { histWeights, holdingPool, poolStrength, rangeEquity, rng } from './omaha.mjs';
import { sizeBucket } from './hand.mjs';
import { differenceHides } from '../horse-calibration-lib.mjs';

export const JUDGE_STREETS = ['flop', 'turn', 'river'];
export const BET_SIZES = [0.33, 0.66, 1.0];
const NB = { flop: 3, turn: 4, river: 5 };
const EPS = 1e-9;
export const RAKE_DEFAULT = Object.freeze({ rate: 0.1, cap: 2.5, fee: 0.6 });

/** What a live player's own public actions say of him at decision di: his line on this street and on the ones before. */
export function stateOf(hand, uid, di) {
  const street = hand.decisions[di].street;
  let now = '-';
  let bets = 0;
  let calls = 0;
  let opened = 'c';
  for (let j = 0; j < di; j++) {
    const e = hand.decisions[j];
    if (e.u !== uid) continue;
    const called = (e.act === 'call' || e.act === 'all_in') && !e.isRaise && e.toCall > 0;
    if (e.street === 'preflop') {
      if (e.isRaise) opened = 'r';
    } else if (e.street === street) {
      if (e.firstWager) now = `b${sizeBucket((e.amt - e.myCom) / Math.max(e.pot, EPS))}`;
      else if (e.isRaise) now = 'r';
      else if (called)
        now = `${e.nStreetRaises > 1 ? 'C' : 'c'}${sizeBucket(e.toCall / Math.max(e.pot - e.toCall, EPS))}`;
      else if (now === '-') now = 'x';
    } else if (e.isRaise) bets++;
    else if (called) calls++;
  }
  const before =
    street === 'flop' ? opened : bets > 0 ? `A${Math.min(bets, 2)}` : calls > 0 ? 'K' : 'N';
  return { now, before };
}
/** How big the pot has grown (bb, a call included): two hands still in a big pot are both strong ones. */
export const sizeOfPot = (v) => {
  const q = v.pot + v.C;
  return q < 15 ? 'q0' : q < 40 ? 'q1' : q < 120 ? 'q2' : 'q3';
};
/** The cells a state is read from, coarse to fine; each is shrunk toward the one before it. */
/** A player who bet or raised his last chip is another player: his jams have cells of their own. */
export const jammed = (state, stack) =>
  stack <= EPS && /^[br]/.test(state.now) ? { ...state, now: `${state.now[0]}J` } : state;
export function rangeKeys(v, s) {
  const a = `${v.gv}|${v.street}|${s.now}`;
  const b = `${a}|${sizeOfPot(v)}`;
  const c = `${b}|${s.before}`;
  return [a, b, c, `${c}|${v.into}`];
}
export function callerKeys(v, kind, frac, s) {
  const a = `${v.gv}|${v.street}|${kind === 'raise' ? 'raise' : sizeBucket(frac)}`;
  const b = `${a}|${sizeOfPot(v)}`;
  const c = `${b}|${s.before}`;
  return [a, b, c, `${c}|${v.into}`];
}
export const finest = (cells, keys) => {
  for (let i = keys.length - 1; i >= 0; i--) if (cells?.[keys[i]]) return cells[keys[i]];
  return null;
};

/** Rake and fee of a final pot of q big blinds. */
export const rakeOf = (q, rake = RAKE_DEFAULT) =>
  Math.min(q, Math.min(rake.rate * q, rake.cap) + rake.fee);
/** The rake a stake really paid, measured on the audited hands (public amounts); too few hands: the house default. */
export function measureRake(hands) {
  const by = new Map();
  for (const h of hands) {
    if (!(h.pot > 0) || h.board.length < 3) continue;
    const x = by.get(h.bb) ?? { cap: [], fee: [] };
    x.cap.push(h.rake / h.bb);
    x.fee.push(h.bbj / h.bb);
    by.set(h.bb, x);
  }
  const at = (xs, q) => xs.sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))];
  const out = new Map();
  for (const [bb, x] of by)
    if (x.cap.length >= 30)
      out.set(bb, { rate: RAKE_DEFAULT.rate, cap: at(x.cap, 0.95), fee: at(x.fee, 0.5) });
  return out;
}

/** Everything public at decision di, in big blinds, plus the deciding Horse's own cards. */
export function viewOf(hand, di, hero = null) {
  const d = hand.decisions[di];
  if (!NB[d.street]) return null;
  const opps = d.liveUids.filter((u) => u !== d.u);
  if (!opps.length) return null;
  const bb = hand.bb;
  const C = Math.min(d.toCall, d.stackLeft);
  return {
    gv: hand.gv,
    street: d.street,
    hero,
    board: hand.board.slice(0, NB[d.street]),
    pot: d.winnable / bb,
    C: C / bb,
    toCall: d.toCall / bb,
    stack: d.stackLeft / bb,
    mine: d.myCom / bb,
    level: d.streetLevel / bb,
    pos: d.oop ? 'oop' : 'ip',
    into: opps.length === 1 ? 'hu' : 'mw',
    rt: opps.some((u) => !hand.byUid.get(u)?.isHorse) ? 'p' : 'h',
    opps: opps.map((u) => ({
      u,
      stack: (d.stacks?.[u] ?? 0) / bb,
      state: jammed(stateOf(hand, u, di), (d.stacks?.[u] ?? 0) / bb),
      facing: u === d.facing,
    })),
  };
}
/** the player a wager is priced against: the one whose bet is faced, else the one with the most chips behind */
export const target = (v) =>
  v.opps.find((o) => o.facing) ?? v.opps.reduce((a, b) => (b.stack > a.stack ? b : a));
export const depthOf = (behind, q) => {
  const r = behind / Math.max(q, EPS);
  return r < 0.5 ? 'd0' : r < 1.5 ? 'd1' : r < 4 ? 'd2' : 'd3';
};
/** The coefficient cells of `realise`, coarse to fine. */
export const realiseKeys = (v, role, depth) => {
  const a = `${v.street}|${role}`;
  return [a, `${a}|${v.pos}`, `${a}|${v.pos}|${depth}`, `${a}|${v.pos}|${depth}|${v.into}`];
};
/**
 * How the pot stands when the Horse has acted and the hand goes on: q = the pot then, paid = the chips he added that
 * stay in, over = nobody can bet again. A wager above what any live opponent can match comes back.
 */
export function reach(v, role, add = 0) {
  if (role === 'check')
    return { q: v.pot, paid: 0, behind: behindOf(v, 0), over: noBets(v, 0, true) };
  if (role === 'call')
    return { q: v.pot + v.C, paid: v.C, behind: behindOf(v, v.C), over: noBets(v, v.C, false) };
  const o = target(v);
  // chips an opponent still owes to match the Horse's new street level
  const most = Math.max(...v.opps.map((x) => (v.toCall > 0 ? v.toCall : 0) + x.stack));
  const paid = Math.min(add, v.stack, most);
  const his = Math.max(0, Math.min(v.mine + paid - v.level, o.stack));
  const q = v.pot + paid + his;
  return {
    q,
    paid,
    behind: Math.min(v.stack - paid, o.stack - his),
    over: v.street === 'river' || v.stack - paid <= EPS || o.stack - his <= EPS,
  };
}
const behindOf = (v, c) => Math.min(v.stack - c, Math.max(...v.opps.map((o) => o.stack)));
const noBets = (v, c, check) =>
  behindOf(v, c) <= EPS || (v.street === 'river' && (!check || v.pos === 'ip'));

/** The cells of `folds`, coarse to fine: the field, the wager, its size (a raise: the pot it is made into), the players. */
export function foldKeys(v, kind, frac) {
  const a = `${v.rt}|${v.street}|${kind}`;
  const b = `${a}|${v.gv}`;
  const c = `${b}|${kind === 'raise' ? sizeOfPot(v) : sizeBucket(frac)}`;
  return [a, b, c, `${c}|${v.into}`];
}
const logit = (p) => Math.log(p / (1 - p));
const clamp = (p) => Math.min(0.995, Math.max(0.005, p));
/** the pot is part of the line: the bigger it has grown, the stronger the hands still in it than one street's bet says */
export const lineAt = (l, p, pot) =>
  l
    ? 1 / (1 + Math.exp(-(l[0] + l[1] * logit(clamp(p)) + l[2] * Math.log(Math.max(pot, 1) / 20))))
    : p;

/** chips (bb) the Horse gets back from a pot reached with this equity */
export function backFrom(v, role, r, eq, tables, rake) {
  const people = v.rt === 'p' ? tables.people : null;
  if (r.over)
    return lineAt(people?.equity?.[`${v.street}|${role}`], eq, r.q) * (r.q - rakeOf(r.q, rake));
  const l = finest(tables.realise, realiseKeys(v, role, depthOf(r.behind, r.q)));
  if (!l) return null;
  // never more than the pot; a losing hand can get back less than nothing (it still puts chips in later)
  const own = people ? finest(people.realise, realiseKeys(v, role, '-').slice(0, 2)) : null;
  const share = (c) => c[0] + c[1] * eq + c[2] * eq * eq;
  return Math.min(r.q, (share(l) + (own ? share(own) : 0)) * r.q);
}

export function makeRanges(v, { M = 1200, N = 1500, seed = 1 } = {}) {
  const r = rng(seed >>> 0);
  const pool = holdingPool([...v.hero, ...v.board], v.hero.length, M, r);
  const strength = poolStrength(pool, v.board);
  return {
    equity: (cells, edges) => {
      const opps = cells.map((c) => {
        // no cell: any two holdings are alike. A cell that weighs nothing here is a fault, never a silent "any hand"
        const w = c ? histWeights(strength, c.hist, edges) : pool.map(() => 1);
        if (!w.every(Number.isFinite) || !w.some((x) => x > 0))
          throw new Error('judge: a range cell gives no weights');
        return { weights: w };
      });
      return rangeEquity(v.hero, v.board, opps, pool, N, r)?.eq ?? null;
    },
    against: (cards) =>
      rangeEquity(
        v.hero,
        v.board,
        cards.map((known) => ({ known })),
        pool,
        N,
        r
      )?.eq ?? null,
  };
}
/** Range equity against everybody live, brought to the equity the cards really held have. */
export function equityNow(v, ranges, tables) {
  const raw = ranges.equity(
    v.opps.map((o) => finest(tables.ranges, rangeKeys(v, o.state))),
    tables.binEdges
  );
  return raw === null
    ? null
    : lineAt(tables.equity?.[`${v.street}|${v.toCall > 0 ? 'facing' : 'free'}`], raw, v.pot + v.C);
}
export function equityCalled(v, kind, add, ranges, tables) {
  const raw = ranges.equity(
    [finest(tables.caller, callerKeys(v, kind, add / Math.max(v.pot, EPS), target(v).state))],
    tables.binEdges
  );
  return raw === null ? null : lineAt(tables.equity?.[`${v.street}|${kind}`], raw, v.pot + v.C);
}

/**
 * Every option of one decision in big blinds from here on (folding = 0), and the taken one.
 * taken: { a: 'fold' | 'check' | 'call' | 'bet' | 'raise', add? (bb) }
 */
export function priceDecision(v, tables, { taken = null, rake = RAKE_DEFAULT, ...opts } = {}) {
  const ranges = makeRanges(v, opts);
  const eq = equityNow(v, ranges, tables);
  if (eq === null) return null;
  // hindsight: the same price with the equity against the cards the opponents showed (never part of a verdict)
  const seen =
    opts.shown?.length === v.opps.length && opts.shown.every(Boolean) ? opts.shown : null;
  const eqHind = seen ? ranges.against(seen) : null;
  const eqHindOne = seen && ranges.against([seen[v.opps.indexOf(target(v))]]);
  const kind = v.toCall > 0 ? 'raise' : 'bet';
  const priced = (role) => {
    const r = reach(v, role);
    const back = backFrom(v, role, r, eq, tables, rake);
    if (back === null) return null;
    const hev = eqHind === null ? null : backFrom(v, role, r, eqHind, tables, rake) - r.paid;
    return { a: role, ev: back - r.paid, hev };
  };
  // one equity sample per size bucket (the caller cells are per bucket; a raise has one cell for every size)
  const called = new Map();
  const wager = (label, add, size) => {
    const r = reach(v, kind, add);
    if (!(r.paid > v.C + EPS)) return null;
    const b = kind === 'raise' ? 'raise' : sizeBucket(r.paid / Math.max(v.pot, EPS));
    if (!called.has(b)) called.set(b, equityCalled(v, kind, r.paid, ranges, tables));
    const eqc = called.get(b);
    const fe = finest(tables.folds, foldKeys(v, kind, r.paid / Math.max(v.pot, EPS)))?.p ?? null;
    const back = eqc === null ? null : backFrom(v, kind, r, eqc, tables, rake);
    if (back === null || fe === null) return null;
    const now = fe * (v.pot - rakeOf(v.pot, rake));
    const hev =
      eqHindOne === null
        ? null
        : now + (1 - fe) * (backFrom(v, kind, r, eqHindOne, tables, rake) - r.paid);
    return { a: label, add: r.paid, ev: now + (1 - fe) * (back - r.paid), hev, fe, eqc, size };
  };
  const options = [];
  // a raise over opponents who are all already all in is a call: nobody can put in another chip
  const canRaise = v.stack > v.C + EPS && v.opps.some((o) => o.stack > EPS);
  if (v.toCall > 0) {
    options.push({ a: 'fold', ev: 0, hev: 0 }, priced('call'));
    if (canRaise) options.push(wager('raise', v.C + v.pot + v.C, null));
  } else {
    options.push(priced('check'));
    if (canRaise)
      for (const f of BET_SIZES) options.push(wager(`bet${Math.round(f * 100)}`, f * v.pot, f));
  }
  if (options.some((o, i) => !o && i < (v.toCall > 0 ? 2 : 1))) return null;
  const all = options.filter(Boolean);
  let took = null;
  if (taken) {
    const wagered = taken.a === 'bet' || taken.a === 'raise';
    if (wagered && canRaise) {
      took = wager(`${taken.a}(taken)`, taken.add, taken.add / Math.max(v.pot, EPS));
      if (took) all.push(took);
    } else took = all.find((o) => o.a === (wagered ? 'call' : taken.a)) ?? null;
  }
  return {
    eq,
    eqHind,
    options: all,
    taken: took,
    at: canRaise ? (add) => wager(kind, add, null) : () => null,
  };
}

// ── WHAT THE JUDGE MAY SAY ──────────────────────────────────────────────────────────────────────────────────────────
/** The calibration cell of an option: who is in the pot, street, and what is done (folding is worth 0 and has none). */
export function calibrationCell(v, option) {
  const role = option.a.startsWith('bet')
    ? 'bet'
    : option.a.startsWith('raise')
      ? 'raise'
      : option.a;
  if (role === 'fold') return null;
  return `${v.rt === 'p' ? 'people' : 'horses'}|${v.street}|${role}`;
}
export const VERDICTS = Object.freeze(['CORRECT', 'MISTAKE', 'CANNOT BE TOLD']);
export const CANNOT_BE_TOLD = VERDICTS[2];
const cellOf = (calibrated, cell) =>
  calibrated?.[cell]?.outcome === 'calibrated' ? calibrated[cell] : null;
/** folding (no cell) is worth 0 and needs no calibration */
export const isJudged = (calibrated, cell) => cell === null || cellOf(calibrated, cell) !== null;
/**
 * The verdict on one decision, from calibrated cells only. Folding is worth 0 and needs none.
 *   MISTAKE         a judged option beats the action taken by more than the tolerance AND by more than the two cells can hide
 *   CORRECT         no judged option beats it by more than the tolerance (`left` names the options nobody can judge)
 *   CANNOT BE TOLD  the action's own cell is not calibrated, nothing is left to compare it with, or the gap is one the
 *                   cells' own hidden error could make
 * options, taken: { a, ev } in one unit; pot and tol in the same unit (tol may be a function of the best option); cellFor(option) -> cell key, null for a fold.
 */
export function verdictOf({ options, taken, pot, tol, calibrated, cellFor }) {
  const judged = (o) => isJudged(calibrated, cellFor(o));
  const others = options.filter((o) => o !== taken);
  const left = [...new Set(others.filter((o) => !judged(o)).map(cellFor))];
  const top = options.reduce((a, b) => (b.ev > a.ev ? b : a));
  const no = (why, best = top) => ({
    verdict: CANNOT_BE_TOLD,
    best,
    cost: best.ev - taken.ev,
    left,
    why,
  });
  if (![taken, ...options].every((o) => Number.isFinite(o.ev))) return no('an option has no price');
  if (!judged(taken)) return no(`${cellFor(taken)} is not calibrated`);
  const field = others.filter(judged);
  if (!field.length) return no('no other option can be judged');
  const best = [taken, ...field].reduce((a, b) => (b.ev > a.ev ? b : a));
  const cost = best.ev - taken.ev;
  if (cost <= (typeof tol === 'function' ? tol(best) : tol))
    return { verdict: 'CORRECT', best, cost, left, why: '' };
  const side = (o) => (cellFor(o) === null ? { error: 0, se: 0 } : cellOf(calibrated, cellFor(o)));
  const hides = differenceHides(side(best), side(taken)) * pot;
  if (!(cost > hides))
    return no(`the gap is inside what the judge can hide (${hides.toFixed(1)})`, best);
  return { verdict: 'MISTAKE', best, cost, left, why: '' };
}
/** The judge of a game: its own tables only, never another game's. */
export const judgeFor = (tables, gv) => tables?.judge?.[gv] ?? null;
/**
 * May these tables judge at all? What a call is worth against other Horses is the ground with the most hands and every card
 * known. A price that is off there has no standing anywhere, whatever a thinner cell reads.
 */
export const mayJudge = (calibrated) =>
  ['flop', 'turn', 'river'].every((s) => cellOf(calibrated, `horses|${s}|call`) !== null);
/** The cells a verdict of this game may use: none while its tables may not judge. */
export const cellsFor = (tables, gv) => {
  const j = judgeFor(tables, gv);
  return j?.judges === true ? (j.calibrated ?? {}) : {};
};

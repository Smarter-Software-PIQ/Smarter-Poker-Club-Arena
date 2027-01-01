/**
 * What a player's action says about his hand, MEASURED on known cards (the Hold'em hand audit's range model for cash).
 *
 * For every public situation the table holds how often a Horse took each action, by the strength of its hand and, on top
 * of that, by the kind of hand (preflop: the 169 starting hands; after the flop: the made hand and the draw). After an
 * action the audit multiplies each hand of the range by that chance (Bayes). It replaces three things at once: hand-drawn
 * bands (top q (1 - beta), bottom q beta), a flat floor for every hand outside them, and bluff shares read only from
 * hands shown at showdown. Fitted by horse-hand-audit-holdem-curves-fit.mjs on Horse-only hands, where every dealt card
 * is on record; a person's cards are never in the fit.
 *
 * A PERSON is read on the same curves, moved (in log odds) until they give his population's own measured frequency of
 * that action in that situation: public actions only, for measurement, as the bluff shares were.
 */
import { drawInfo, handClass } from './horse-hand-audit-holdem-eval.mjs';

export const POST_EDGES = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.87, 0.93, 0.97, 1];
export const PRE_EDGES = [0, 0.2, 0.4, 0.6, 0.7, 0.8, 0.85, 0.9, 0.94, 0.97, 0.985, 1];
/** Weight, in decisions, of the wider situation behind a narrower one, in every strength bin. */
export const SHRINK = 25;
/** Weight, in expected actions, of "this kind of hand plays like any other of its strength". */
export const KIND_SHRINK = 5;
/** How many levels of the situation the kind of hand is measured on. */
export const KIND_LEVELS = 4;
/** Share of actions taken without regard to the hand: spread at the action's own rate, so no hand is ever ruled out. */
export const STRAY = 0.03;
/** Wager sizes (share of the pot). A bet of the whole pot is a size of its own: six in ten of the Horses' river ones are
 *  bluffs, against one in five just under it and one in thirty just over it. */
const SIZE_EDGES = [0.34, 0.67, 0.77, 0.93, 1.01];
/** How far a person follows the Horses' curves (1 = as they do, 0 = his hand says nothing about his action). */
export const PEOPLE_HEED = 0.8;
export const sizeOf = (s) => SIZE_EDGES.filter((e) => s > e).length;
/** The size class that holds a bet of exactly the pot. */
const POT_SIZE = 4;
const potOf = (bb) => (bb < 10 ? 's' : bb < 30 ? 'm' : bb < 80 ? 'l' : 'x');
const ANSWERS = ['fold', 'call', 'raise'];
const OPENS = ['check', ...[0, 1, 2, 3, 4, 5].map((i) => `bet${i}`)];

/**
 * The situation of a decision, widest level first, the action's name and the actions open there.
 * o: { st: 'preflop'|'flop'|'turn'|'river', node, pos, hu, line, faced (to call / pot before it), made (wager / pot),
 *      kind, reraised (two or more raises before the flop), pot (big blinds) }
 */
export function situationOf(o) {
  let parts;
  let action = o.kind;
  let actions = ANSWERS;
  if (o.st === 'preflop') {
    parts = ['p', o.node.replace('-cold', ''), o.node, o.pos];
    if (action === 'bet') action = 'raise';
    actions = ['fold', 'call', 'raise', 'check'];
  } else {
    const s = o.st[0];
    const h = o.hu ? 'hu' : 'mw';
    const r = o.reraised ? '3b' : '1b';
    if (o.node === 'first' || o.node === 'checkedTo') {
      parts = [`${s}open`, h, o.line, o.node, potOf(o.pot), r];
      action = action === 'check' ? 'check' : `bet${sizeOf(o.made)}`;
      actions = OPENS;
    } else {
      if (action === 'bet') action = 'raise';
      parts =
        o.node === 'vsRaise'
          ? [`${s}raised`, h, potOf(o.pot), o.line, r]
          : [`${s}bet`, h, `f${sizeOf(o.faced)}`, potOf(o.pot), o.line, r];
    }
  }
  const keys = parts.map((_, i) => parts.slice(0, i + 1).join('|'));
  return { keys, action, actions, edges: o.st === 'preflop' ? PRE_EDGES : POST_EDGES };
}
export const binOf = (edges, x) => {
  let b = 0;
  while (b < edges.length - 2 && x >= edges[b + 1]) b++;
  return b;
};
/** Kind of a holding after the flop: its made hand and its draw (0 none, 1, 2 eight outs or more). */
export function kindOf(hole, board) {
  const outs = board.length < 5 ? drawInfo(hole, board).outs : 0;
  return `${handClass(hole, board)}|${outs >= 8 ? 2 : outs >= 4 ? 1 : 0}`;
}

/** { by: strength curves' counts, kind: counts of each kind of hand beside what its strength alone expects }. */
export function fitTable(rows) {
  const by = {};
  for (const r of rows) {
    const { keys, action, edges } = situationOf(r);
    const b = binOf(edges, r.x);
    for (const k of keys) {
      const c = (by[k] ??= { n: new Array(edges.length - 1).fill(0), a: {} });
      c.n[b]++;
      (c.a[action] ??= new Array(edges.length - 1).fill(0))[b]++;
    }
  }
  const table = { by, kind: {} };
  const memo = new Map();
  for (const r of rows) {
    const { keys, action, actions } = situationOf(r);
    const at = keys[keys.length - 1];
    const expected = actions.map((a) => {
      const m = `${at}#${a}`;
      if (!memo.has(m))
        memo.set(m, curveOf(table, keys, a, at.startsWith('p|') ? PRE_EDGES : POST_EDGES));
      return chanceAt(memo.get(m), r.x);
    });
    for (const k of keys.slice(0, KIND_LEVELS)) {
      const c = ((table.kind[k] ??= {})[r.c] ??= { n: 0, a: {}, e: {} });
      c.n++;
      c.a[action] = (c.a[action] || 0) + 1;
      actions.forEach((a, i) => (c.e[a] = (c.e[a] || 0) + expected[i]));
    }
  }
  return table;
}
/** P(action | strength) in the narrowest situation, each level resting on the wider one at SHRINK decisions a bin. */
export function curveOf(table, keys, action, edges) {
  const bins = edges.length - 1;
  let p = null;
  let mix = null;
  for (const k of keys) {
    const c = table.by[k];
    if (!c) continue;
    const a = c.a[action];
    const tot = c.n.reduce((u, v) => u + v, 0);
    const all = a ? a.reduce((u, v) => u + v, 0) : 0;
    const base = p ?? new Array(bins).fill((all + 0.5) / (tot + 1));
    p = c.n.map((n, i) => ((a ? a[i] : 0) + SHRINK * base[i]) / (n + SHRINK));
    if (tot >= 200 || !mix) mix = c.n.map((n) => n / tot);
  }
  if (!p) return null;
  const mean = p.reduce((u, v, i) => u + v * mix[i], 0);
  return { p: p.map((v) => (1 - STRAY) * v + STRAY * mean), mix, edges };
}
/** The chance of the action at strength x, straight lines between the middles of the bins. */
export function chanceAt(curve, x) {
  const { p, edges } = curve;
  const mid = (i) => (edges[i] + edges[i + 1]) / 2;
  if (x <= mid(0)) return p[0];
  for (let i = 1; i < p.length; i++)
    if (x <= mid(i))
      return p[i - 1] + ((p[i] - p[i - 1]) * (x - mid(i - 1))) / (mid(i) - mid(i - 1));
  return p[p.length - 1];
}
/** How much more often this kind of hand takes the action than its strength alone says (1 = no different). */
export function kindRatio(table, keys, action, kind) {
  let ratio = 1;
  for (const k of keys.slice(0, KIND_LEVELS)) {
    const c = table.kind[k]?.[kind];
    if (c) ratio = ((c.a[action] || 0) + KIND_SHRINK * ratio) / ((c.e[action] || 0) + KIND_SHRINK);
  }
  return ratio;
}
const logit = (p) => Math.log(p / (1 - p));
const expit = (z) => 1 / (1 + Math.exp(-z));
const inside = (p) => Math.min(0.999, Math.max(0.0005, p));
/** The curve moved in log odds until its mean over the situation's own hands is `freq`. */
export function movedTo(curve, freq) {
  const f = Math.min(0.98, Math.max(0.005, freq));
  const z = curve.p.map((v) => logit(inside(v)));
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 40; i++) {
    const d = (lo + hi) / 2;
    const m = z.reduce((s, v, j) => s + curve.mix[j] * expit(v + d), 0);
    if (m < f) lo = d;
    else hi = d;
  }
  return { ...curve, p: z.map((v) => expit(v + (lo + hi) / 2)) };
}
/** Chance of the action for every holding: x = its strengths, kinds = its kinds; freq (people) moves the curve. */
export function chances(table, o, x, kinds, freq = null, heed = 1) {
  const { keys, action, edges } = situationOf(o);
  let curve = curveOf(table, keys, action, edges);
  if (!curve) return null;
  if (freq !== null) curve = movedTo(curve, freq);
  const ratios = new Map();
  const ratio = (k) => {
    if (!ratios.has(k)) ratios.set(k, kindRatio(table, keys, action, k));
    return ratios.get(k);
  };
  // a person's action says less about his hand: the chance is pulled toward the action's own rate
  const mean = curve.p.reduce((s, v, j) => s + curve.mix[j] * v, 0);
  return (c) => {
    const p = inside(chanceAt(curve, x[c]) * ratio(kinds[c]));
    return heed === 1 ? p : inside(mean * Math.pow(p / mean, heed));
  };
}

/** The situation of a replayed decision (horse-hand-audit-holdem-lib.mjs) at which seat d.seat acted. */
export function decisionSituation(H, d, { lineOf, posGroup }) {
  H.preflopRaises ??= H.decisions.filter(
    (x) => x.street === 'preflop' && x.kind === 'raise'
  ).length;
  const pre = d.street === 'preflop';
  const made = d.inc / Math.max(d.P, 1e-9);
  const horse = H.seats.get(d.seat)?.horse;
  return {
    st: d.street,
    node: d.node,
    kind: d.kind,
    pos: pre ? posGroup(H, d.seat) : null,
    hu: d.hu,
    line: pre ? null : lineOf(d, d.C > 0 ? d.aggr : d.seat),
    faced: d.C > 0 ? d.C / Math.max(d.P - d.C, 1e-9) : 0,
    // the Horses' bluffs gather at exactly the pot; that is their habit, so a person's pot-size bet is read with the bigger ones
    made: !horse && sizeOf(made) === POT_SIZE ? 1.02 : made,
    reraised: H.preflopRaises >= 2,
    pot: d.P / H.bb,
  };
}
/** How often PEOPLE took each action in each situation (public actions of the audited hands; no cards). */
export function measurePeople(hands, helpers) {
  const T = {};
  for (const H of hands)
    for (const d of H.decisions) {
      if (H.tour || H.seats.get(d.seat)?.horse) continue;
      const { keys, action } = situationOf(decisionSituation(H, d, helpers));
      for (const k of keys) {
        const c = (T[k] ??= { n: 0, a: {} });
        c.n++;
        c.a[action] = (c.a[action] || 0) + 1;
      }
    }
  return T;
}
/** People's frequency of the action, level by level: what they do beyond the Horses' rate in the wider situation is
 *  expected in the narrower one, and 30 of their own decisions there weigh as much as that expectation. */
export function peopleFrequency(table, people, o) {
  const { keys, action } = situationOf(o);
  const c01 = (p) => Math.min(0.995, Math.max(0.002, p));
  let shift = 0;
  let f = null;
  for (const k of keys) {
    const c = table.by[k];
    if (!c) continue;
    const tot = c.n.reduce((u, v) => u + v, 0);
    const h = c01(((c.a[action] ?? []).reduce((u, v) => u + v, 0) + 0.5) / (tot + 1));
    const w = people[k];
    f = c01(((w?.a[action] ?? 0) + 30 * expit(logit(h) + shift)) / ((w?.n ?? 0) + 30));
    shift = logit(f) - logit(h);
  }
  return f;
}

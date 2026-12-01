// MEASURED EQUITY REALISATION, used ONLY for its standard error (2026-12-01, PLO-OWNER lead-12 worker SCORER2, job C).
// Job B priced the audit with the measured realisation and FAILED its grading (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md
// P15): no price reads the value R below. The noise-corrected gap (grade.mjs `nc`) reads only `se`: how uncertain the
// realisation a branch assumes is, measured from realised chips.
//
// The one-street price assumes the share of its equity a hand realises (grade.mjs REALISE). This module measures it
// from REALISED chips: for every graded Horse decision the taken branch is priced at realisation x base, where base is
// the equity times the pot the branch plays for (check: eq x pot; call: eq x pot after the call; a bet or raise that
// was NOT folded to: equity when called x pot when called), and what it realised is won minus what the Horse put in
// from that decision on, plus what it paid on the branch. Per cell the realisation is sum(realised + paid) / sum(base):
// the chip-weighted ratio. Cells are game x street x branch x position x
// heads-up/multiway, shrunk (K decisions of the cell's own mean base) toward the street x branch pool, which is shrunk
// the same way toward the audit's assumed share. Folded-to bets are left out (their branch is the fold share, which the
// audit prices on measured fold rates and which agree with what happened). Public results only; the Horse's own cards
// enter only as the hero's cards of its own decision.
export const SHRINK_DECISIONS = 30;

/** the standard error of the measured realisation of a branch (cell with >= SHRINK_DECISIONS samples, else the
 *  street x branch pool; 0 without a table) */
export function realisationSeOf(table, gv, st, branch, pos, into) {
  if (!table) return 0;
  const c = table.cells?.[`${gv}|${st}|${branch}|${pos}|${into}`];
  if (c && c.n >= SHRINK_DECISIONS && Number.isFinite(c.se)) return c.se;
  const p = table.pooled?.[`${st}|${branch}`];
  return p && Number.isFinite(p.se) ? p.se : 0;
}

/** did every opponent fold to the wager at decision di before anyone else put chips in? (null when not a wager) */
export function wagerFoldedTo(hand, di) {
  const d = hand.decisions[di];
  if (!d.isRaise) return null;
  const seen = new Set();
  for (let j = di + 1; j < hand.decisions.length; j++) {
    const e = hand.decisions[j];
    if (e.street !== d.street || e.u === d.u || seen.has(e.u)) break;
    seen.add(e.u);
    if (e.act !== 'fold') return false;
  }
  return true;
}

/** one fit sample (chips) for the taken branch of a graded decision, or null */
export function realisationSample(hand, di, g) {
  const d = hand.decisions[di];
  const inp = g?.realisationInput;
  if (!inp || !(inp.base > 0)) return null;
  if ((inp.branch === 'bet' || inp.branch === 'raise') && wagerFoldedTo(hand, di) !== false)
    return null;
  const p = hand.byUid.get(d.u);
  const realised = p.won - (p.inv - d.totalInBefore);
  return {
    key: `${hand.gv}|${d.street}|${inp.branch}|${g.pos}|${g.into}`,
    pool: `${d.street}|${inp.branch}`,
    num: realised + inp.paid,
    den: inp.base,
  };
}

/** the table from samples; dfltOf(pool key) = the audit's assumed share for that street x branch */
export function fitRealisation(samples, dfltOf, meta = {}) {
  const acc = (m, k, s) => {
    const x = m.get(k) ?? { n: 0, num: 0, den: 0, xs: [] };
    x.n++;
    x.num += s.num;
    x.den += s.den;
    x.xs.push(s);
    m.set(k, x);
  };
  // ratio-estimator SE of sum(num) / sum(den): sqrt(n / (n - 1) * sum((num - R den)^2)) / sum(den)
  const seOf = (x) => {
    if (x.n < 2 || !(x.den > 0)) return null;
    const R = x.num / x.den;
    const ss = x.xs.reduce((a, s) => a + (s.num - R * s.den) ** 2, 0);
    return Math.sqrt((ss * x.n) / (x.n - 1)) / x.den;
  };
  const cells = new Map();
  const pools = new Map();
  const poolOf = new Map();
  for (const s of samples) {
    acc(cells, s.key, s);
    acc(pools, s.pool, s);
    poolOf.set(s.key, s.pool);
  }
  const shrink = (x, prior) => {
    const k = SHRINK_DECISIONS * (x.den / x.n);
    return (x.num + k * prior) / (x.den + k);
  };
  const pooled = {};
  for (const [k, x] of [...pools].sort())
    pooled[k] = { R: +shrink(x, dfltOf(k)).toFixed(4), se: +(seOf(x) ?? 0).toFixed(4), n: x.n };
  const out = {};
  for (const [k, x] of [...cells].sort())
    out[k] = {
      R: +shrink(x, pooled[poolOf.get(k)].R).toFixed(4),
      se: +(seOf(x) ?? 0).toFixed(4),
      n: x.n,
    };
  return { ...meta, shrinkDecisions: SHRINK_DECISIONS, pooled, cells: out };
}

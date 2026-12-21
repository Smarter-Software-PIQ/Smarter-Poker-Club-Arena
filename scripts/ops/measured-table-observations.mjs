// THE PER-UNIT TALLIES OF A MEASURED-TABLE REFIT (PLO lead-24 worker refit24, 2026-12-21).
//
// A refit compares a table's cells with the same cells measured on another window, and a cell only moved when the
// difference is beyond its error. The error of a people cell is the spread BETWEEN PEOPLE (one regular who played 300
// spots is one person, not 300 independent answers); the error of a cell of the Horses' own play is the spread between
// HANDS (one Horse policy, many hands). A fit script that measures shown-strength histograms calls observe(cell, unit,
// p) once per cell entry (p the shown strength, null when not shown; for a rate cell, p is the 0/1 answer and isRate
// is true) and writes the tallies with --observations-out: per cell an array of [entries, shown, y] per unit (y: shown
// hands at strength >= WEAK_EDGE, or rate hits). No identity is written: the units are dropped, only their tallies kept.
export const OBSERVATIONS_SCHEMA = 'measured-table-observations/v1';

export function observationCollector(weakEdge = 0.2) {
  const cells = new Map();
  return {
    observe(cell, unit, p, isRate = false) {
      let c = cells.get(cell);
      if (!c) cells.set(cell, (c = new Map()));
      const t = c.get(unit) ?? [0, 0, 0];
      t[0] += 1;
      if (isRate) {
        t[1] += 1;
        t[2] += p ? 1 : 0;
      } else if (p !== null && p !== undefined) {
        t[1] += 1;
        if (p >= weakEdge) t[2] += 1;
      }
      c.set(unit, t);
    },
    /** { schema, cells: { cell: [[entries, shown, y], ...] } }, units dropped, cells and tallies sorted. */
    toJSON() {
      const out = {};
      for (const k of [...cells.keys()].sort())
        out[k] = [...cells.get(k).values()].sort(
          (a, b) => b[1] - a[1] || b[0] - a[0] || b[2] - a[2]
        );
      return { schema: OBSERVATIONS_SCHEMA, weakEdge, cells: out };
    },
  };
}

/**
 * The clustered value and error of each observed cell: { cell: { n (shown), players (units with a shown entry),
 * value (y / shown), se (cluster-robust by unit, floored at the binomial error of the half-count-smoothed share;
 * null under two units), topShare (largest unit's share of shown) } }.
 */
export function observedCells(obs) {
  const out = {};
  for (const [cell, units] of Object.entries(obs?.cells ?? {})) {
    const us = units.filter((u) => u[1] > 0);
    const N = us.reduce((s, u) => s + u[1], 0);
    if (!N) continue;
    const Y = us.reduce((s, u) => s + u[2], 0);
    const value = Y / N;
    const G = us.length;
    let se = null;
    if (G >= 2) {
      let s = 0;
      for (const u of us) s += (u[2] - value * u[1]) ** 2;
      // floored at the binomial error of a half-count-smoothed share: a cell whose units all answered alike has no
      // spread between them, but is not known exactly (seven weak hands of seven are not a share of 1 +/- 0)
      const v = (Y + 0.5) / (N + 1);
      se = Math.max(Math.sqrt((G / (G - 1)) * s) / N, Math.sqrt((v * (1 - v)) / N));
    }
    out[cell] = { n: N, players: G, value, se, topShare: Math.max(...us.map((u) => u[1])) / N };
  }
  return out;
}

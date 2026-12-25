/**
 * CAN THIS INSTRUMENT TELL? One judge for every calibration of a valuation (sweepD, 2026-12-25; read-only, pure).
 * docs/horse-root-causes.d/the-guards-calibration-could-not-fail.md
 *
 * A valuation is calibrated on known ground: decisions where the line really was played, each PREDICTED ONLY FROM EARLIER
 * DAYS. Until 2026-12-25 the guard measured the play after a line in two halves of the hands and checked each half with the
 * other. Pooled, such a check is zero by arithmetic: it called "three pots for every hand" calibrated. So the check here is
 *   1. forward: a day's decisions are predicted by the days before it (the caller's job: horse-option-guard-v2-lib.mjs), and
 *   2. three-valued: `calibrated`, `biased`, `cannot be told`. Only `calibrated` lets a value through.
 * `calibrated` needs all of: CELL_MIN_N decisions; CELL_MIN_PEOPLE people and nobody over half of them; an error within 2 SE;
 * a LARGEST HIDDEN BIAS (|error| + 2 SE) of at most HIDES_MAX_POT of the pot; and SKILL: within its own cell the estimate must
 * follow what the hands really earned (slope over SKILL_SE standard errors above 0). Without the last rule an estimate that
 * knows nothing of the hand passes as soon as its cell's average has been measured.
 * scripts/ops/horse-hidable-bias.py reports a finished grade's effect against the same hidden bias.
 */
export const CALIBRATION_VERSION = 3;
export const OUTCOMES = Object.freeze(['calibrated', 'biased', 'cannot be told']);
export const CELL_MIN_N = 100;
export const CELL_MIN_PEOPLE = 8;
export const CELL_MAX_TOP = 0.5;
export const BIAS_SE = 2;
export const HIDES_MAX_POT = 0.1;
export const DIFFERENCE_HIDES_MAX_POT = 0.15;
export const SKILL_SE = 3;

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
/** SE of a sum of scores, clustered by key (Infinity under two clusters). */
function clusteredSum(scores, keys) {
  const by = new Map();
  scores.forEach((s, i) => by.set(keys[i], (by.get(keys[i]) ?? 0) + s));
  const g = by.size;
  if (g < 2) return Infinity;
  return Math.sqrt((g / (g - 1)) * sum([...by.values()].map((v) => v * v)));
}
/** The larger of the SEs clustered by hand and by person. */
const widest = (scores, rows, onePerson) =>
  Math.max(
    clusteredSum(
      scores,
      rows.map((r) => r.id)
    ),
    onePerson
      ? 0
      : clusteredSum(
          scores,
          rows.map((r) => r.who)
        )
  );

/**
 * One cell judged. rows: [{ id (hand), who (the opponent), pot (bb), pred, real (bb), info, base, w? }]
 *   info = what the estimate says of THIS hand beyond the average estimate of its cell (bb); base = the cell's average result
 *   for a pot of this size, from earlier days (bb); w = weight (default 1). onePerson: the ground is one person's on purpose.
 * -> { outcome, why, n, people, top, error, se, hides (all in pots), errorBb, seBb, skill: { slope, se } }
 */
export function judgeCalibration(rows, { minN = CELL_MIN_N, onePerson = false } = {}) {
  const n = rows.length;
  const count = new Map();
  for (const r of rows) count.set(r.who, (count.get(r.who) ?? 0) + 1);
  const people = count.size;
  const top = n ? Math.max(...count.values()) / n : 0;
  const out = {
    outcome: 'cannot be told',
    why: '',
    n,
    people,
    top,
    error: null,
    se: null,
    hides: null,
    errorBb: null,
    seBb: null,
    skill: null,
  };
  const w = rows.map((r) => r.w ?? 1);
  const pots = sum(rows.map((r, i) => w[i] * r.pot));
  if (n < 2 || !(pots > 0) || rows.some((r) => ![r.pred, r.real, r.pot].every(Number.isFinite))) {
    out.why = n < 2 ? `${n} known decisions, under ${minN}` : 'a known decision has no number';
    return out;
  }
  const error = sum(rows.map((r, i) => w[i] * (r.pred - r.real))) / pots;
  const se =
    widest(
      rows.map((r, i) => w[i] * (r.pred - r.real - error * r.pot)),
      rows,
      onePerson
    ) / pots;
  const potBb = pots / sum(w);
  Object.assign(out, {
    error,
    se,
    hides: Math.abs(error) + BIAS_SE * se,
    errorBb: error * potBb,
    seBb: se * potBb,
  });
  // skill: hand against hand INSIDE this cell. What the cell as a whole gains or loses is taken out of both sides first, so an
  // estimate that knows only the game, the size or the street shows none
  const inside = (f) => {
    const m = sum(rows.map((r, i) => w[i] * f(r))) / pots;
    return rows.map((r) => f(r) - m * r.pot);
  };
  const x = inside((r) => r.info ?? 0);
  const y = inside((r) => r.real - (r.base ?? 0));
  const xx = sum(x.map((v, i) => w[i] * v * v));
  // what is left of a constant after rounding is not information
  if (xx > 1e-9 * sum(rows.map((r, i) => w[i] * r.pot ** 2))) {
    const slope = sum(x.map((v, i) => w[i] * v * y[i])) / xx;
    const scores = x.map((v, i) => w[i] * v * (y[i] - slope * v));
    out.skill = { slope, se: widest(scores, rows, onePerson) / xx };
  }
  const pct = (x) => (Number.isFinite(x) ? `${x.toFixed(2)} pot` : 'unlimited');
  if (n < minN) out.why = `${n} known decisions, under ${minN}`;
  else if (Math.abs(error) > BIAS_SE * se) {
    out.outcome = 'biased';
    out.why = `${error >= 0 ? '+' : ''}${error.toFixed(2)} +/- ${se.toFixed(2)} pot off (n ${n})`;
  } else if (!onePerson && (people < CELL_MIN_PEOPLE || top > CELL_MAX_TOP))
    out.why = `known against ${people} people, one of them ${Math.round(100 * top)}% (needs ${CELL_MIN_PEOPLE}, nobody over ${100 * CELL_MAX_TOP}%)`;
  else if (!(out.hides <= HIDES_MAX_POT))
    out.why = `it can hide ${pct(out.hides)} (limit ${HIDES_MAX_POT}; n ${n})`;
  else if (!out.skill || !(out.skill.slope > SKILL_SE * out.skill.se))
    out.why = 'it does no better than one average for every hand of the cell';
  else {
    out.outcome = 'calibrated';
    out.why = `hides at most ${pct(out.hides)} (n ${n})`;
  }
  return out;
}

/** The largest bias a difference of two judged lines can hide, in pots; one line: its own; none: 0. */
export function differenceHides(a, b = null) {
  if (!a) return 0;
  if (!b) return a.hides ?? Infinity;
  if (a.error === null || b.error === null) return Infinity;
  return Math.abs(a.error - b.error) + BIAS_SE * Math.hypot(a.se, b.se);
}

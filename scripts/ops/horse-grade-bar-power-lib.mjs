// THE POWER OF A GRADE BAR, STATED BEFORE THE GRADE (PLO lead-25 worker succ27, 2026-12-24).
//
// A bar of the form "mean - k SE > 0" (or "mean + k SE >= 0") fails a RIGHT option whenever the window is too short
// for its standard error. bbcall24's one-day grade failed "realised - 2 SE > 0" at +0.313 +/- 0.211 while seven
// fresh days read +0.751 +/- 0.095: with a one-day standard error of 0.21 to 0.27 that bar passes a true +0.70 about
// four times in five. docs/horse-root-causes.d/a-one-day-bar-failed-a-right-price-one-time-in-five.md.
//
// Pure arithmetic, no data read: a normal mean with the stated standard error.

/** Standard normal cumulative distribution (Abramowitz and Stegun 7.1.26 on erf; absolute error under 1e-7). */
export function normalCdf(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

function positive(name, v) {
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} must be a positive number, got ${v}`);
  return v;
}

/** The chance that "mean - k SE > 0" passes when the true mean is `effect` and the standard error is `se`. */
export function passProbability({ effect, se, k = 2 }) {
  if (!Number.isFinite(effect)) throw new Error(`effect must be a number, got ${effect}`);
  positive('se', se);
  return normalCdf(effect / se - k);
}

/** The standard error of a window of `days` days when one day gives `sePerDay` (independent days). */
export function seOfDays(sePerDay, days) {
  return positive('sePerDay', sePerDay) / Math.sqrt(positive('days', days));
}

/** The fewest whole days at which "mean - k SE > 0" passes a true `effect` with at least `power`. Null above `maxDays`. */
export function daysForPower({ effect, sePerDay, power = 0.95, k = 2, maxDays = 60 }) {
  if (!(power > 0 && power < 1)) throw new Error(`power must be between 0 and 1, got ${power}`);
  for (let d = 1; d <= maxDays; d++)
    if (passProbability({ effect, se: seOfDays(sePerDay, d), k }) >= power) return d;
  return null;
}

/**
 * The statement a bars file carries for one such bar: the chance it passes a right option at the planned window,
 * and whether that meets the floor. `ok` false means the window is too short for the bar: lengthen the window
 * (never loosen the bar).
 */
export function barPowerStatement({ bar, effect, sePerDay, days, k = 2, floor = 0.95 }) {
  const se = seOfDays(sePerDay, days);
  const power = passProbability({ effect, se, k });
  const needed = daysForPower({ effect, sePerDay, power: floor, k });
  return {
    bar,
    effect,
    sePerDay,
    days,
    se,
    power,
    floor,
    ok: power >= floor,
    daysNeeded: needed,
    text: `${bar}: at ${days} day${days === 1 ? '' : 's'} (SE ${se.toFixed(3)}) it passes a true ${effect >= 0 ? '+' : ''}${effect} with chance ${power.toFixed(3)}${power >= floor ? '' : ` (under ${floor}: ${needed === null ? 'no window up to 60 days reaches it' : `${needed} days needed`})`}`,
  };
}

// A BARS FILE STATES THE POWER OF ITS VALUE BARS, AND THE CHECK RECOMPUTES IT (2026-12-24).
//
// A bar "mean - k SE > threshold" fails a RIGHT option when the window is too short for its standard error: bbcall24's
// one-day grade failed such a bar about one time in five against a price that seven fresh days read as right
// (docs/horse-root-causes.d/a-one-day-bar-failed-a-right-price-one-time-in-five.md). horse-grade-bar-power.mjs states
// that chance for one bar; nothing asked a bars file to carry it, so stating it stayed a habit.
//
// This reads a BARS.md written from docs/ops/horse-grade-bars-template.md before it is hashed:
//
//   - Window: days <n>; <why this length>
//   - Minimum: <what is counted> <n>; <why>
//   - Bar <id> (value|count|identity|no-harm|report): <the bar>
//   - Power: bar <id>; effect <true mean of a right option>; se-per-day <one day's standard error>; days <n>;
//     k <k>; [threshold <t>;] chance <as printed by the tool>; from <where effect and se were measured>
//   - Hidable: bar <id>; hide <bb>; from <the known ground it was measured on>; checked by scripts/ops/horse-hidable-bias.py
//
// and flags: a value bar with no Power line; a Power line whose chance, recomputed here, is under the floor (0.90);
// a stated chance that is not what the arithmetic gives; a Power line planned on another window than the file's;
// no Window or no Minimum line; an effect or standard error with no stated source. A file in the older free form
// (no "- Bar" lines) is read by its bar ids: every id that appears on a line with "SE" needs a Power line.
// A value bar also states the largest error its instrument can hide (2026-12-25: the option guard could hide 17.8 bb between
// two preflop lines): no Hidable line, one that does not name the check that is run on a MET, or a planned effect that does
// not exceed it is flagged.
// A file it cannot read is never "clean". Arithmetic and text only; nothing else is read.
import { daysForPower, passProbability, seOfDays } from './horse-grade-bar-power-lib.mjs';

export const BARS_POWER_FLOOR = 0.9;
export const VALUE_KINDS = Object.freeze(['value']);
export const BAR_KINDS = Object.freeze(['value', 'count', 'identity', 'no-harm', 'report']);

export const HIDABLE_CHECK = 'horse-hidable-bias';

const num = (s) => (s === undefined || s === null || String(s).trim() === '' ? NaN : Number(s));

/** `key value; key value` after a prefix, keys lower case; `from` takes the rest of the line. */
function fieldsOf(body) {
  const out = {};
  const from = /(?:^|;)\s*from\s+(.+)$/.exec(body);
  const head = from ? body.slice(0, from.index) : body;
  if (from) out.from = from[1].trim();
  for (const part of head.split(';')) {
    const m = /^\s*([a-z][a-z-]*)\s+(.+?)\s*$/.exec(part);
    if (m && !(m[1] in out)) out[m[1]] = m[2];
  }
  return out;
}

/** The machine-read lines of a bars file. */
export function parseBarsFile(text) {
  const lines = String(text ?? '').split('\n');
  const bars = [];
  const power = [];
  const minimums = [];
  const hidable = [];
  let windowLine = null;
  const malformed = [];
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const at = i + 1;
    let m;
    if ((m = /^- Bar (\S+) \(([a-z-]+)\):\s*(.*)$/.exec(line))) {
      if (!BAR_KINDS.includes(m[2]))
        malformed.push(
          `line ${at}: bar ${m[1]} has kind "${m[2]}" (one of ${BAR_KINDS.join(', ')})`
        );
      else bars.push({ id: m[1], kind: m[2], text: m[3], line: at });
    } else if (/^- Bar\b/.test(line)) {
      malformed.push(`line ${at}: a Bar line is "- Bar <id> (<kind>): <the bar>"`);
    } else if ((m = /^- Power:\s*(.*)$/.exec(line))) {
      const f = fieldsOf(m[1]);
      power.push({
        bar: f.bar ?? '',
        effect: num(f.effect),
        sePerDay: num(f['se-per-day']),
        days: num(f.days),
        k: f.k === undefined ? 2 : num(f.k),
        threshold: f.threshold === undefined ? 0 : num(f.threshold),
        chance: num(f.chance),
        from: f.from ?? '',
        line: at,
      });
    } else if ((m = /^- Hidable:\s*(.*)$/.exec(line))) {
      const f = fieldsOf(m[1]);
      hidable.push({ bar: f.bar ?? '', hide: num(f.hide), from: f.from ?? '', line: at });
    } else if ((m = /^- Window:\s*(.*)$/.exec(line))) {
      const f = fieldsOf(m[1]);
      if (windowLine) malformed.push(`line ${at}: a second Window line`);
      else windowLine = { days: num(f.days), text: m[1], line: at };
    } else if ((m = /^- Minimum:\s*(.*)$/.exec(line))) {
      const n = /(\d[\d,]*)\s*;/.exec(m[1]);
      minimums.push({ text: m[1], count: n ? Number(n[1].replace(/,/g, '')) : NaN, line: at });
    }
  });
  // the older free form: bar ids on a line that speaks of a standard error
  const freeFormValueBars = [];
  if (bars.length === 0)
    lines.forEach((raw) => {
      if (!/\bSE\b|standard error/i.test(raw) || /^\s*- Power:/.test(raw)) return;
      const lead = /^\s*(?:[-*]\s*)?(?:\*\*)?(B\d+[a-z]?)\b/.exec(raw);
      if (lead && !freeFormValueBars.includes(lead[1])) freeFormValueBars.push(lead[1]);
    });
  return { bars, power, hidable, minimums, window: windowLine, malformed, freeFormValueBars };
}

/**
 * The check. Returns { ok, unreadable, flags: [{ code, bar, reason }], statements: [text], valueBars }.
 * `unreadable` true: the file holds nothing this check can read (no Power line and no bar it can name): exit 2.
 */
export function checkBarsFile(text, { floor = BARS_POWER_FLOOR } = {}) {
  if (!(floor > 0 && floor < 1)) throw new Error(`floor must be between 0 and 1, got ${floor}`);
  const p = parseBarsFile(text);
  const flags = [];
  const statements = [];
  const flag = (code, bar, reason) => flags.push({ code, bar, reason });
  for (const m of p.malformed) flag('MALFORMED_LINE', '', m);
  const valueBars = p.bars.length
    ? p.bars.filter((b) => VALUE_KINDS.includes(b.kind)).map((b) => b.id)
    : p.freeFormValueBars;
  if (p.power.length === 0 && valueBars.length === 0)
    return {
      ok: false,
      unreadable: true,
      flags: [
        {
          code: 'NOTHING_TO_READ',
          bar: '',
          reason:
            'no "- Power:" line and no bar this check can name ("- Bar <id> (value): ..." or a line that starts with a bar id and speaks of SE): write the file from docs/ops/horse-grade-bars-template.md',
        },
      ],
      statements,
      valueBars,
    };
  if (!p.window || !(p.window.days >= 1))
    flag('NO_WINDOW', '', 'no "- Window: days <n>; <why>" line: the planned window is not stated');
  if (p.minimums.length === 0)
    flag(
      'NO_MINIMUM',
      '',
      'no "- Minimum: <what> <n>; <why>" line: the job has no stated count below which it refuses to grade'
    );
  for (const m of p.minimums)
    if (!(m.count > 0))
      flag(
        'MALFORMED_LINE',
        '',
        `line ${m.line}: a Minimum line is "- Minimum: <what is counted> <n>; <why>"`
      );
  const byBar = new Map();
  for (const w of p.power) {
    if (!w.bar) {
      flag('MALFORMED_LINE', '', `line ${w.line}: a Power line names its bar ("bar <id>")`);
      continue;
    }
    if (byBar.has(w.bar))
      flag(
        'POWER_TWICE',
        w.bar,
        `bar ${w.bar} has two Power lines (lines ${byBar.get(w.bar).line} and ${w.line})`
      );
    byBar.set(w.bar, w);
    if (
      ![w.effect, w.sePerDay, w.days, w.k, w.threshold].every(Number.isFinite) ||
      !(w.sePerDay > 0) ||
      !(w.days >= 1)
    ) {
      flag(
        'MALFORMED_LINE',
        w.bar,
        `line ${w.line}: a Power line needs effect, se-per-day (> 0) and days (>= 1) as numbers`
      );
      continue;
    }
    const se = seOfDays(w.sePerDay, w.days);
    const chance = passProbability({ effect: w.effect - w.threshold, se, k: w.k });
    const needed = daysForPower({
      effect: w.effect - w.threshold,
      sePerDay: w.sePerDay,
      power: floor,
      k: w.k,
    });
    statements.push(
      `${w.bar}: at ${w.days} day${w.days === 1 ? '' : 's'} (SE ${se.toFixed(3)}) "mean - ${w.k} SE > ${w.threshold}" passes a true ${w.effect} with chance ${chance.toFixed(3)}`
    );
    if (chance < floor)
      flag(
        'UNDER_POWERED',
        w.bar,
        `bar ${w.bar} passes a right option (true ${w.effect}) with chance ${chance.toFixed(3)} at ${w.days} day(s), under ${floor}: ` +
          (needed === null ? 'no window up to 60 days reaches it' : `${needed} days are needed`) +
          '. Lengthen the window; never loosen the bar'
      );
    if (!Number.isFinite(w.chance))
      flag(
        'CHANCE_NOT_STATED',
        w.bar,
        `line ${w.line}: the Power line states no chance (paste the tool's output: node scripts/ops/horse-grade-bar-power.mjs --bar ${w.bar} --effect ${w.effect - w.threshold} --se-per-day ${w.sePerDay} --days ${w.days} --k ${w.k} --floor ${floor})`
      );
    else if (Math.abs(w.chance - chance) > 0.0015)
      flag(
        'CHANCE_NOT_THE_ARITHMETIC',
        w.bar,
        `line ${w.line}: bar ${w.bar} states chance ${w.chance}; effect ${w.effect}, se-per-day ${w.sePerDay}, days ${w.days}, k ${w.k} give ${chance.toFixed(3)}`
      );
    if (p.window && p.window.days >= 1 && w.days !== p.window.days)
      flag(
        'POWER_ON_ANOTHER_WINDOW',
        w.bar,
        `line ${w.line}: bar ${w.bar} is planned on ${w.days} day(s), the file's window is ${p.window.days}`
      );
    if (w.from.length < 10)
      flag(
        'NO_SOURCE',
        w.bar,
        `line ${w.line}: bar ${w.bar} does not say where its effect and one-day standard error were measured ("from <run, days, n>")`
      );
  }
  for (const id of valueBars)
    if (!byBar.has(id))
      flag(
        'NO_POWER_STATED',
        id,
        `bar ${id} is a value bar (mean and standard error) with no "- Power: bar ${id}; ..." line: its chance of passing a right option at the planned window is not stated`
      );
  for (const id of valueBars) {
    const h = p.hidable.find((x) => x.bar === id);
    if (!h || !(h.hide >= 0) || h.from.length < 10) {
      flag(
        'NO_HIDABLE_STATED',
        id,
        `bar ${id} does not say how large an error its instrument can hide: "- Hidable: bar ${id}; hide <bb, 0 when both actions are realised or on known cards>; from <the known ground>; checked by scripts/ops/${HIDABLE_CHECK}.py"`
      );
      continue;
    }
    if (!h.from.includes(HIDABLE_CHECK))
      flag(
        'HIDABLE_NOT_CHECKED',
        id,
        `line ${h.line}: bar ${id}'s Hidable line does not name scripts/ops/${HIDABLE_CHECK}.py, the check run on a MET before its review`
      );
    const w = byBar.get(id);
    if (w && Number.isFinite(w.effect) && !(w.effect - w.threshold > h.hide))
      flag(
        'EFFECT_CAN_BE_HIDDEN',
        id,
        `line ${h.line}: bar ${id} plans on a true effect of ${w.effect} and its instrument can hide ${h.hide}: a MET would be "not shown", watch-only at most. Fix the instrument first`
      );
  }
  if (p.bars.length)
    for (const w of p.power)
      if (w.bar && !p.bars.some((b) => b.id === w.bar))
        flag(
          'POWER_FOR_NO_BAR',
          w.bar,
          `line ${w.line}: a Power line for bar ${w.bar}, which the file does not list`
        );
  return { ok: flags.length === 0, unreadable: false, flags, statements, valueBars };
}

// scripts/ops/horse-trial-report-lib.mjs
// THE TRIAL READER, PURE PART (2026-12-03, PLO-OWNER lead-14 worker TRIAL; a harm check since 2026-12-25; engine
// server/src/engine/HorseOptionTrial.ts, stop rules: the newest migration that defines
// fn_ca_horse_option_trial_stop_reason).
//
// Reads one trial's rows (public.ca_horse_trial_receipts: ONE row per hand, the hand's first decision whose verdict
// differs between the option's two states; `arm` is the option's state in that hand) and says what a trial can say:
//   STOPPED FOR HARM   the database stopped it on the harm rule (S1): which side was harmful, on which ground;
//   NO HARM SEEN       it ran to its planned sample or its last day, on the grounds with enough hands to be looked at,
//                      with the smallest harm each could have seen; a ground without enough hands says so;
//   STOPPED BY COST    the treated hands fell the cost cap behind (S3): the trial ended, and that is no verdict;
//   NO ANSWER          too few hands on both grounds, or stopped for another reason (by hand, a broken split, trips, a
//                      switch change, a check that failed).
// It never says that an option is better, passes, or may be switched: a trial is for catching harm (lead ruling
// 2026-12-25). While a trial runs no estimate is printed, only the counts and the split.
// GROUNDS: `person` (a person was still in the hand; the outcome is the Horses' summed net from the decision on) and
// `horse` (only Horses were left; the outcome is the deciding Horse's own net). A `horse` row can stop a trial; it is
// never evidence that an option is good.
// The estimate is the option's own effect, on minus off, in big blinds per first changed decision, all-in luck removed.
// Pure: no I/O. Never throws on empty input.

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

/** Plain mean and variance of the mean (one row per hand, so the rows are independent hands). */
export function plainMean(values) {
  const n = values.length;
  if (n === 0) return { n: 0, mean: null, variance: null };
  const m = mean(values);
  if (n < 2) return { n, mean: m, variance: null };
  return { n, mean: m, variance: values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) / n };
}

/** On minus off of one ground, all-in luck removed, in big blinds. */
export function effectOf(rows, ground) {
  const of = (arm) =>
    plainMean(
      rows
        .filter((r) => r.ground === ground && r.arm === arm)
        .map((r) => Number(r.luck_free_chips) / Number(r.big_blind))
    );
  const on = of('on');
  const off = of('off');
  if (on.variance === null || off.variance === null) return { on, off, estimate: null, se: null };
  const se = Math.sqrt(on.variance + off.variance);
  return { on, off, estimate: on.mean - off.mean, se };
}

/** The line the last look was held to: the harm line x (planned / seen)^(1/4), never under the harm line (the database's). */
export const lineAt = (harmZ, planned, seen) =>
  Math.abs(Number(harmZ)) * Math.max(1, Number(planned) / Math.max(1, seen)) ** 0.25;

/** The harm a ground would have caught four times in five with the hands it has: its line plus 0.84 SE. */
export const smallestHarmSeen = (se, line) =>
  se === null || se === undefined ? null : (line + 0.84) * se;

const treatedArm = (trial) => (trial.direction === 'turn_off' ? 'off' : 'on');

/** Treated hands against the share: z. */
export function splitCheck(rows, trial) {
  const treated = rows.filter((r) => r.arm === treatedArm(trial)).length;
  const n = rows.length;
  const p = trial.share_bp / 10000;
  const z = n > 0 ? (treated - n * p) / Math.sqrt(n * p * (1 - p)) : null;
  return { treated, untreated: n - treated, expectedShare: p, z };
}

/** The rule looks at a ground from this many hands on each side (the database's min_changed). */
export const MIN_EACH_SIDE = 50;
const enough = (e, trial) => {
  const min = Math.max(2, Number(trial.min_changed ?? MIN_EACH_SIDE));
  return e.on.n >= min && e.off.n >= min;
};

/** What the trial can say: null while it runs. `effects` is per ground, `looked` whether it had enough hands. */
export function trialAnswer(trial, effects) {
  if (trial.status === 'running') return null;
  const why = trial.stop_reason ?? '';
  if (/^S1 /.test(why)) return 'STOPPED FOR HARM';
  if (/^S3 /.test(why)) return 'STOPPED BY COST';
  if (/^S[46] /.test(why) && Object.values(effects).some((e) => e.looked)) return 'NO HARM SEEN';
  return 'NO ANSWER';
}

/** The whole report as data. */
export function trialReport(trial, rows) {
  const count = (ground, arm) => rows.filter((r) => r.ground === ground && r.arm === arm).length;
  const base = {
    trial: { ...trial },
    rows: {
      person: { on: count('person', 'on'), off: count('person', 'off') },
      horse: { on: count('horse', 'on'), off: count('horse', 'off') },
    },
    applied: rows.filter((r) => r.applied).length,
    luckNotRemoved: rows.filter((r) => !r.luck_removed).length,
    split: splitCheck(rows, trial),
  };
  if (trial.status === 'running')
    return { ...base, answer: null, effects: null, withheld: 'the trial is running: counts only' };
  const effects = {};
  for (const ground of ['person', 'horse']) {
    const e = effectOf(rows, ground);
    const planned = ground === 'person' ? trial.sample_person : trial.sample_horse;
    const looked = enough(e, trial);
    effects[ground] = {
      ...e,
      looked,
      smallestHarmSeen: looked
        ? smallestHarmSeen(e.se, lineAt(trial.harm_z, planned, e.on.n + e.off.n))
        : null,
    };
  }
  return { ...base, answer: trialAnswer(trial, effects), effects, withheld: null };
}

const f = (v, d = 2) =>
  v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : v.toFixed(d);

export function formatTrialReport(r) {
  const t = r.trial;
  const out = [
    `HARM TRIAL ${t.trial_id} option ${t.option} game ${t.game} ${t.direction} share ${t.share_bp} bp streets ${(t.streets ?? []).join(', ')}`,
    `  ${t.starts_at} -> ${t.expires_at}  status ${t.status}${t.stop_reason ? ` (${t.stop_reason})` : ''}  question ${t.bars_sha256}`,
    `HANDS (first changed decision each) person on ${r.rows.person.on} / off ${r.rows.person.off} of ${t.sample_person}; Horse-only on ${r.rows.horse.on} / off ${r.rows.horse.off} of ${t.sample_horse}; applied ${r.applied}; all-in luck not removable ${r.luckNotRemoved}`,
    `SPLIT treated ${r.split.treated} / untreated ${r.split.untreated} (expected share ${f(r.split.expectedShare, 4)}), z ${f(r.split.z)}`,
  ];
  if (r.answer === null) {
    out.push(`NO ESTIMATE: ${r.withheld}.`);
    return out.join('\n');
  }
  const name = { person: 'WITH A PERSON', horse: 'HORSE-ONLY' };
  for (const [ground, e] of Object.entries(r.effects))
    out.push(
      e.looked
        ? `${name[ground]}: option on minus off ${f(e.estimate)} +/- ${f(e.se)} bb per first changed decision (on ${e.on.n}, off ${e.off.n}); smallest harm it would catch four times in five: ${f(e.smallestHarmSeen)} bb`
        : `${name[ground]}: NOTHING CAN BE SAID (on ${e.on.n}, off ${e.off.n}: too few hands to be looked at)`
    );
  if (r.answer === 'STOPPED FOR HARM')
    out.push(`ANSWER STOPPED FOR HARM: ${JSON.stringify(t.last_check ?? t.stop_reason)}`);
  else if (r.answer === 'STOPPED BY COST')
    out.push(
      `ANSWER STOPPED BY COST, NO VERDICT: the treated hands were ${f(t.last_check?.figures?.treated_behind_chips)} chips behind (cap ${t.chip_cap}). Luck alone does this too.`
    );
  else if (r.answer === 'NO HARM SEEN')
    out.push(
      `ANSWER NO HARM SEEN on ${Object.entries(r.effects)
        .filter(([, e]) => e.looked)
        .map(([g]) => name[g])
        .join(
          ' and '
        )}, down to the sizes above. Not a gain, not a pass and no reason to change a switch.`
    );
  else
    out.push(
      `ANSWER NO ANSWER: ${/^S[46] /.test(t.stop_reason ?? '') ? 'too few hands on both grounds' : `ended by ${t.stop_reason}`}.`
    );
  return out.join('\n');
}

// scripts/ops/horse-trial-report-lib.mjs
// THE TRIAL READER, PURE PART (2026-12-03, PLO-OWNER lead-14 worker TRIAL; a harm check since 2026-12-25; engine
// server/src/engine/HorseOptionTrial.ts, stop rules: the newest migration that defines
// fn_ca_horse_option_trial_stop_reason).
//
// Reads one trial's rows (public.ca_horse_trial_receipts: ONE row per hand, the hand's first decision whose verdict
// differs between the option's two states; `arm` is the option's state in that hand) and says what a trial can say:
//   STOPPED FOR HARM   the database stopped it on a harm rule (S1 or S3): which side was harmful, on which ground;
//   NO HARM SEEN       it ran to its planned sample or its last day: with the smallest harm it could have seen;
//   NO ANSWER          it was stopped for another reason (by hand, a broken split, trips, a switch change).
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

/** The harm a finished ground would have caught four times in five: the boundary at the end plus 0.84 SE. */
export const smallestHarmSeen = (se, harmZ) =>
  se === null || se === undefined ? null : (Math.abs(Number(harmZ)) + 0.84) * se;

const treatedArm = (trial) => (trial.direction === 'turn_off' ? 'off' : 'on');

/** Treated hands against the share: z. */
export function splitCheck(rows, trial) {
  const treated = rows.filter((r) => r.arm === treatedArm(trial)).length;
  const n = rows.length;
  const p = trial.share_bp / 10000;
  const z = n > 0 ? (treated - n * p) / Math.sqrt(n * p * (1 - p)) : null;
  return { treated, untreated: n - treated, expectedShare: p, z };
}

const HARM_STOP = /^S[13] /;

/** What the trial can say: null while it runs. */
export function trialAnswer(trial) {
  if (trial.status === 'running') return null;
  if (HARM_STOP.test(trial.stop_reason ?? '')) return 'STOPPED FOR HARM';
  if (/^S4 /.test(trial.stop_reason ?? '') || /^S6 /.test(trial.stop_reason ?? ''))
    return 'NO HARM SEEN';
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
  const answer = trialAnswer(trial);
  if (answer === null)
    return { ...base, answer, effects: null, withheld: 'the trial is running: counts only' };
  const effects = {};
  for (const ground of ['person', 'horse']) {
    const e = effectOf(rows, ground);
    effects[ground] = { ...e, smallestHarmSeen: smallestHarmSeen(e.se, trial.harm_z) };
  }
  return { ...base, answer, effects, withheld: null };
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
  for (const [ground, e] of Object.entries(r.effects))
    out.push(
      `${ground === 'person' ? 'WITH A PERSON' : 'HORSE-ONLY   '} option on minus off ${f(e.estimate)} +/- ${f(e.se)} bb per first changed decision (on ${e.on.n}, off ${e.off.n}); smallest harm it would catch four times in five: ${f(e.smallestHarmSeen)} bb`
    );
  if (r.answer === 'STOPPED FOR HARM')
    out.push(`ANSWER STOPPED FOR HARM: ${JSON.stringify(t.last_check ?? t.stop_reason)}`);
  else if (r.answer === 'NO HARM SEEN')
    out.push(
      'ANSWER NO HARM SEEN, down to the sizes above. This is not a gain, not a pass and no reason to change a switch.'
    );
  else out.push(`ANSWER NO ANSWER: ended by ${t.stop_reason}, not by a harm rule or its sample.`);
  return out.join('\n');
}

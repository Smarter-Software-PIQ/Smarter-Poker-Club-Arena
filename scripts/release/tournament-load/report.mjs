#!/usr/bin/env node
/**
 * One verdict, as the commit status the release route reads and as the run's
 * summary for a person.
 *
 * Usage: report.mjs <verdict.json> <candidate sha> <serving sha>   (prints step outputs)
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const STATES = { pass: 'success', slow: 'failure', could_not_tell: 'error' };
const WORDS = { pass: 'as fast', slow: 'SLOWER', could_not_tell: 'could not tell' };
/** GitHub refuses a longer status description. */
const LONGEST = 140;

/** The serving engine is named in full: a verdict counts only against the engine it was measured on. */
export function statusOf(result, serving) {
  const state = STATES[result?.verdict] ?? 'error';
  const words = WORDS[result?.verdict] ?? WORDS.could_not_tell;
  const { candidate: c, serving: s } = result ?? {};
  const froze = result?.reasons?.find((reason) => reason.includes('tables froze'));
  const detail = froze
    ? froze
    : result?.verdict === 'pass' || result?.verdict === 'slow'
      ? `delay ${c?.typicalDelayMs} ms (${s?.typicalDelayMs}), add-on ${c?.addOnSeconds} s (${s?.addOnSeconds}), missed ${c?.addOnUnserved} (${s?.addOnUnserved})`
      : String(result?.reasons?.[0] ?? 'no verdict was written');
  return {
    state,
    description: `${words} vs ${serving}: ${detail}`.replace(/\s+/g, ' ').slice(0, LONGEST),
  };
}

export function summaryOf(result, candidate, serving) {
  const row = (name, field, unit = '') =>
    `| ${name} | ${result.serving?.[field] ?? ''}${unit} | ${result.candidate?.[field] ?? ''}${unit} |`;
  return [
    `### Tournament load check: ${WORDS[result.verdict] ?? result.verdict}`,
    '',
    ...result.reasons.map((reason) => `- ${reason}`),
    ...(result.notRead ?? []).map((what) => `- not read: ${what}`),
    ...(result.firstReading
      ? [`- first reading, played again: ${result.firstReading.join('; ')}`]
      : []),
    '',
    `| | Serving \`${serving.slice(0, 12)}\` | Candidate \`${candidate.slice(0, 12)}\` |`,
    '| --- | --- | --- |',
    row('Hands graded', 'handsGraded'),
    row('Typical unplanned delay', 'typicalDelayMs', ' ms'),
    row('p95 unplanned delay', 'p95DelayMs', ' ms'),
    row('Hands over 250 ms late', 'lateHands'),
    row('Add-on break served in', 'addOnSeconds', ' s'),
    row('Horses who missed the add-on', 'addOnUnserved'),
    row('Tables that froze when answers were lost', 'stallFrozen'),
    row('Longest wait through that stall', 'stallLongestWaitMs', ' ms'),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, candidate, serving] = process.argv.slice(2);
  const result = JSON.parse(readFileSync(path, 'utf8'));
  const { state, description } = statusOf(result, serving);
  process.stdout.write(`verdict=${result.verdict}\nstate=${state}\ndescription=${description}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryOf(result, candidate, serving)}\n`);
  }
}

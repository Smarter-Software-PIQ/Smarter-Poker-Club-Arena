#!/usr/bin/env node
/**
 * DID THE SWAP MAKE HANDS LATE? (2026-12-26)
 *
 * The practice tournament judges a build before it ships. This reads what the
 * same ruler said on production after it shipped: the first half hour of real
 * hands on the new engine beside the last hour on the one it replaced, from
 * ca_hand_gap_watch_history. It is printed on the engine cutover log and turns
 * the run red when the new engine is clearly worse. It changes nothing.
 *
 * Usage: late-hands-after-swap.mjs --due <engine sha> < cutover-log-comments.json
 *          prints true when this swap has dealt long enough and has no reading yet
 *        PGDATABASE=<url> late-hands-after-swap.mjs <engine sha>
 * Exit: 0 fine, 1 worse, 3 could not tell.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scoreboardConnectionEnvironment } from '../horse-human-scoreboard.mjs';

/** Healthy half hours after a swap on December 25 and 26: at most 0.6% late (6 of 1,067). */
export const LIMITS = Object.freeze({ share: 0.02, timesBefore: 3, hands: 200 });

/** The first two windows straddle the break itself, when every table resumes at once. */
export const READING_SQL = `
WITH swap AS (
  SELECT min(created_at) AS at FROM public.hand_history
   WHERE engine_build = :'sha' AND created_at > now() - interval '3 hours'
), w AS (
  SELECT h.kind, h.hands, h.over_budget, h.unintended_p95_ms, h.unintended_p99_ms,
         CASE WHEN h.window_end > s.at THEN 'after' ELSE 'before' END AS side
    FROM swap s JOIN public.ca_hand_gap_watch_history h
      ON h.graded
     AND (h.window_end BETWEEN s.at + interval '10 minutes' AND s.at + interval '40 minutes'
       OR h.window_end BETWEEN s.at - interval '70 minutes' AND s.at - interval '10 minutes')
), g AS (
  SELECT kind, side, sum(hands)::int AS hands, sum(over_budget)::int AS late, max(unintended_p95_ms) AS p95
    FROM w GROUP BY 1, 2
)
SELECT json_build_object('swappedAt', (SELECT at FROM swap),
  'readings', coalesce((SELECT json_agg(g) FROM g), '[]'::json));`;

const share = (r) => (r && r.hands > 0 ? r.late / r.hands : 0);
const percent = (r) => `${(share(r) * 100).toFixed(1)}%`;

const heading = (sha) => `Late hands after the swap to \`${sha.slice(0, 12)}\`:`;

/**
 * The last window read ends 40 minutes after the first hand and is written a
 * minute later; the first hand comes within two minutes of the seal. The windows
 * are read from history, so a later reading says the same thing.
 */
export function isDue(sha, comments, now = Date.now()) {
  const written = (comments ?? []).filter((c) => typeof c?.body === 'string');
  if (written.some((c) => c.body.startsWith(heading(sha)))) return false;
  const sealed = written.filter(
    (c) => /^Result: SEALED\b/m.test(c.body) && c.body.includes(`Sealed SHA: \`${sha}\``)
  );
  const at = Math.max(...sealed.map((c) => Date.parse(c.created_at)));
  return Number.isFinite(at) && now - at >= 45 * 60_000;
}

export function compare(reading) {
  if (!reading?.swappedAt)
    return { verdict: 'could_not_tell', lines: ['No hand of this build was found.'] };
  const of = (kind, side) => reading.readings.find((r) => r.kind === kind && r.side === side);
  const lines = [];
  let worse = false;
  let read = false;
  for (const [kind, name] of [
    ['tournament', 'Tournament'],
    ['cash', 'Cash'],
  ]) {
    const after = of(kind, 'after');
    const before = of(kind, 'before');
    if (!after || after.hands === 0) {
      lines.push(`${name}: no graded hands in the first 40 minutes.`);
      continue;
    }
    const was = before
      ? `${before.late} of ${before.hands} (${percent(before)}) in the hour before`
      : 'nothing to compare with before';
    if (after.hands < LIMITS.hands) {
      lines.push(`${name}: ${after.late} of ${after.hands} hands late, too few to judge; ${was}.`);
      continue;
    }
    read = true;
    const bad = share(after) > LIMITS.share && share(after) > share(before) * LIMITS.timesBefore;
    worse ||= bad;
    lines.push(
      `${name}: ${after.late} of ${after.hands} hands late (${percent(after)}); ${was}${bad ? '. WORSE' : ''}.`
    );
  }
  return { verdict: worse ? 'worse' : read ? 'fine' : 'could_not_tell', lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--due') {
    console.log(isDue(process.argv[3] ?? '', JSON.parse(readFileSync(0, 'utf8'))));
    process.exit(0);
  }
  const sha = process.argv[2] ?? '';
  let result = { verdict: 'could_not_tell', lines: ['The database could not be read.'] };
  if (!/^[0-9a-f]{40}$/.test(sha)) result.lines = ['No engine build was named.'];
  else {
    const read = () => {
      const run = spawnSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', `sha=${sha}`], {
        env: {
          ...scoreboardConnectionEnvironment(process.env),
          PGAPPNAME: 'late-hands-after-swap',
          PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=60000',
        },
        input: READING_SQL,
        encoding: 'utf8',
        timeout: 90_000,
      });
      if (run.status !== 0) throw new Error('the database could not be read');
      return JSON.parse(run.stdout);
    };
    try {
      result = compare(read());
    } catch {
      /* the answer above stands: could not tell */
    }
  }
  const words = { fine: 'no change', worse: 'WORSE', could_not_tell: 'could not tell' }[
    result.verdict
  ];
  const text = [`${heading(sha)} ${words}`, '', ...result.lines.map((l) => `- ${l}`)].join('\n');
  console.log(text);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `text<<END_TEXT\n${text}\nEND_TEXT\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exit({ fine: 0, worse: 1 }[result.verdict] ?? 3);
}

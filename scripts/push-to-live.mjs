#!/usr/bin/env node
/**
 * "How long does push-to-live take now?" (2026-12-25)
 *
 * Prints the last records written by push-to-live-record.yml, one line per
 * pull request, newest last, with the stage that went over its budget. It reads
 * the `push-to-live-records` branch with git only: no GitHub API request, so it
 * costs nothing from the allowance every agent shares (scripts/gh-status.mjs).
 *
 *   node scripts/push-to-live.mjs               the last 20 changes
 *   node scripts/push-to-live.mjs 50            the last 50
 *   node scripts/push-to-live.mjs --kind client only client-only changes
 *   node scripts/push-to-live.mjs --by-day      each day: first tries and minutes
 *   node scripts/push-to-live.mjs --json        the records themselves
 *
 * Minutes. Total is from the push of the merged commit until the origin served
 * it. "n/m" means GitHub gave no instant for that stage (not measured), never
 * zero. exit 0 answered; 3 could not read the store (CLAUDE.md 10.86).
 * docs/ops/push-to-live.md explains every column.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGET_MINUTES } from './ci/push-to-live-budgets.mjs';
import { KINDS, parseStore } from './ci/push-to-live-record.mjs';
import { STORE_BRANCH, fetchStore, readPushTimes, readStore } from './ci/push-to-live-store.mjs';

const chicago = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const cell = (value) => (value === null || value === undefined ? 'n/m' : String(value));
export function median(values) {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : Math.round(((v[mid - 1] + v[mid]) / 2) * 10) / 10;
}

/** The last `count` records, optionally of one kind, oldest first. */
export function lastRecords(records, count, kind) {
  const chosen = kind ? records.filter((r) => r.kind === kind) : records;
  return [...chosen].sort((a, b) => Date.parse(a.live_at) - Date.parse(b.live_at)).slice(-count);
}

/**
 * How many changes went in on one CI run, never started again (2026-12-26). A
 * change that failed costs a whole second round of testing, more than any
 * minute saved inside a round. Records without the count are left out.
 */
export function firstTries(records) {
  const counted = records.filter((r) => typeof r.ci_attempts === 'number' && r.ci_attempts > 0);
  if (!counted.length) return 'first try n/m';
  const once = counted.filter((r) => r.ci_attempts === 1).length;
  return `first try ${once} of ${counted.length} (${Math.round((100 * once) / counted.length)}%)`;
}

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', dateStyle: 'short' });
/** One line a day in Chicago, oldest first. */
export function byDay(records) {
  if (records.length === 0) return 'No push-to-live record yet.\n';
  const days = new Map();
  for (const r of records) {
    const key = day.format(new Date(r.live_at));
    days.set(key, [...(days.get(key) ?? []), r]);
  }
  const lines = [...days]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, of]) => {
      const m = (stage) => cell(median(of.map((r) => r.minutes[stage])));
      return `${key}  ${String(of.length).padStart(3)} changes  ${firstTries(of)}, median CI ${m('ci')}, wait ${m('merge_wait')}, publish ${m('publish')}, total ${m('total')}`;
    });
  return lines.join('\n') + '\n';
}

export function table(records) {
  if (records.length === 0) return 'No push-to-live record yet.\n';
  const rows = [
    [
      'PR',
      'kind',
      'live (Chicago)',
      'CI runs(att)',
      'CI',
      'wait',
      'publish',
      'total',
      'over budget',
    ],
    ...records.map((r) => [
      `#${r.pr}`,
      r.kind,
      chicago.format(new Date(r.live_at)),
      `${cell(r.ci_runs)}(${cell(r.ci_attempts)})`,
      cell(r.minutes.ci),
      cell(r.minutes.merge_wait),
      cell(r.minutes.publish),
      cell(r.minutes.total),
      r.over.join(',') || '-',
    ]),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  const lines = rows.map((row) =>
    row
      .map((text, i) => text.padEnd(widths[i]))
      .join('  ')
      .trimEnd()
  );
  lines.push('');
  for (const kind of KINDS) {
    const of = records.filter((r) => r.kind === kind);
    if (of.length === 0) continue;
    const m = (stage) => cell(median(of.map((r) => r.minutes[stage])));
    lines.push(
      `${kind} (${of.length}): median CI ${m('ci')}, wait ${m('merge_wait')}, publish ${m('publish')}, total ${m('total')}; ${firstTries(of)}`
    );
  }
  lines.push(
    `Budgets: CI ${BUDGET_MINUTES.ci}, publish ${BUDGET_MINUTES.publish}, total ${BUDGET_MINUTES.clientTotal} (client-only). Minutes; n/m = not measured.`
  );
  return lines.join('\n') + '\n';
}

/**
 * What scripts/agent-push.sh wrote on this machine: how long pushes waited for
 * their turn and how long they then took. GitHub never sees either.
 */
export function pushTimes(text, now = Date.now() / 1000, hours = 24) {
  const lines = String(text ?? '')
    .split('\n')
    .flatMap((line) => {
      try {
        const r = JSON.parse(line);
        return [r.at, r.wait_s, r.push_s].every((n) => Number.isFinite(n) && n >= 0) ? [r] : [];
      } catch {
        return [];
      }
    })
    .filter((r) => r.at > now - hours * 3600);
  if (!lines.length)
    return `Pushes from this machine, last ${hours} hours: none recorded (not measured, not zero).\n`;
  const minutes = (seconds) => cell(Math.round(seconds / 6) / 10);
  const landed = lines.filter((r) => r.outcome === 'landed');
  const count = (outcome) => lines.filter((r) => r.outcome === outcome).length;
  const waits = lines.map((r) => r.wait_s);
  const took = landed.length ? minutes(median(landed.map((r) => r.push_s))) : 'n/m';
  const longest = Math.max(...waits);
  return (
    `Pushes from this machine, last ${hours} hours: ${landed.length} landed, ${count('failed')} failed, ${count('refused')} refused; ` +
    `waited median ${minutes(median(waits))}, longest ${minutes(longest)}; then took median ${took}.` +
    (longest > BUDGET_MINUTES.localHook * 60 || count('refused')
      ? ` Over the ${BUDGET_MINUTES.localHook} minute budget: bash scripts/heavy-queue.sh status`
      : '') +
    '\n'
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const count = Number(argv.find((a) => /^[1-9][0-9]*$/.test(a)) ?? 20);
  const kindAt = argv.indexOf('--kind');
  const kind = kindAt === -1 ? undefined : argv[kindAt + 1];
  if (kind !== undefined && !KINDS.includes(kind)) {
    console.error(`--kind is one of: ${KINDS.join(', ')}`);
    process.exit(2);
  }
  let records;
  try {
    const cwd = dirname(dirname(fileURLToPath(import.meta.url)));
    const sha = fetchStore(cwd);
    // Enough months to hold `count` records even across a month's first days.
    records = readStore(cwd, sha, 3).flatMap((f) => parseStore(f.text));
    if (sha === null)
      console.error(
        `The ${STORE_BRANCH} branch does not exist yet: no client publication has been recorded.`
      );
  } catch (error) {
    console.error(`COULD NOT TELL: ${error.message}`);
    process.exit(3);
  }
  if (argv.includes('--by-day')) {
    process.stdout.write(byDay(kind ? records.filter((r) => r.kind === kind) : records));
    process.exit(0);
  }
  const chosen = lastRecords(records, count, kind);
  process.stdout.write(
    argv.includes('--json') ? JSON.stringify(chosen, null, 2) + '\n' : table(chosen)
  );
  if (!argv.includes('--json'))
    process.stdout.write(
      pushTimes(readPushTimes(dirname(dirname(fileURLToPath(import.meta.url)))))
    );
}

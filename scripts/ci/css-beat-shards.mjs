#!/usr/bin/env node
/**
 * THE BROWSER CASES ARE SPLIT BY HOW LONG THEY TAKE (2026-12-25).
 *
 * Playwright's own `--shard=K/N` cuts the case list into equal COUNTS. The
 * cases are not equal: on #14417 general shard 5 ran 122 cases in 55 seconds
 * and shard 8 ran 122 in 811, because all thirty WebKit cases of the live
 * seat scene (24 seconds each) fell into it. That one shard set the finish
 * time of every client pull request.
 *
 * This lists the cases exactly as Playwright does, weighs each by its file and
 * browser (css-beat-weights.json, measured seconds of one machine per case),
 * deals them out longest first to the least loaded machine, and hands
 * Playwright this machine's cases with `--test-list`. Every machine computes
 * the same deal from the same list, so each case is on exactly one of them.
 *
 * The weights decide only the balance, never what runs: a case with no weight
 * gets the default, a stale weight costs time and nothing else. What a machine
 * was dealt and what Playwright then lists for it must be the same cases, or
 * nothing runs and the shard fails.
 *
 * Cases measured with two workers (large image canvases, the whole table in
 * WebKit), and WebKit cases nobody has measured yet, are kept together on the
 * first machines, which use two workers; the rest use Playwright's CI default
 * (playwright.config.ts).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const readWeights = () =>
  JSON.parse(readFileSync(join(HERE, 'css-beat-weights.json'), 'utf8'));

/** The case lines of `playwright test --list`, and the total it states. */
export function parseList(output) {
  const cases = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\[[^\]]+\] › /.test(line));
  const total = /^Total: (\d+) tests? in \d+ files?$/m.exec(output);
  if (!total || Number(total[1]) !== cases.length || new Set(cases).size !== cases.length)
    throw Error('Playwright did not list its cases cleanly');
  return cases;
}

/** "chromium css/a.spec.ts" for "[chromium] › css/a.spec.ts:12:3 › title". */
export function weightKey(line) {
  const match = /^\[([^\]]+)\] › (.+?):\d+:\d+ › /.exec(line);
  if (!match) throw Error(`Unreadable case: ${line}`);
  return `${match[1]} ${match[2].replace(/^tests\/e2e\//, '')}`;
}

/** Deal the cases to `total` machines: `[{ workers, seconds, cases }]`. */
export function deal(cases, total, weights) {
  if (!Number.isInteger(total) || total < 1 || cases.length < total)
    throw RangeError(`Cannot deal ${cases.length} cases to ${total} machines`);
  const weighed = cases.map((line) => {
    const key = weightKey(line);
    const known = weights.cases[key];
    return {
      line,
      seconds: known?.seconds ?? weights.default,
      // A WebKit case nobody has measured runs two at a time until somebody
      // does: at four, WebKit cases that mount a whole table ran out of their
      // time budget (run 51853232702).
      calm: known ? known.workers === 2 : key.startsWith('webkit'),
    };
  });
  const sum = (list) => list.reduce((t, c) => t + c.seconds, 0);
  const calm = weighed.filter((c) => c.calm);
  // Simple table changes run on one machine. Keep the original order and
  // use the safer concurrency if even one case needs it.
  if (total === 1) {
    return [{ workers: calm.length ? 2 : null, seconds: sum(weighed), cases: [...cases] }];
  }
  const rest = weighed.filter((c) => !c.calm);
  // Split the machines between the two kinds so that the later kind ends soonest.
  let calmMachines = calm.length && !rest.length ? total : 0;
  if (calm.length && rest.length) {
    let best = Infinity;
    for (let n = 1; n < total; n++) {
      if (calm.length < n || rest.length < total - n) continue;
      const end = Math.max(sum(calm) / n, sum(rest) / (total - n));
      if (end < best) [best, calmMachines] = [end, n];
    }
    if (best === Infinity) throw RangeError('Too few cases of one kind to deal');
  }
  const machines = Array.from({ length: total }, (_, i) => ({
    workers: i < calmMachines ? 2 : null,
    seconds: 0,
    cases: [],
  }));
  const give = (list, from, to) => {
    const order = [...list].sort(
      (a, b) => b.seconds - a.seconds || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0)
    );
    for (const item of order) {
      let target = from;
      for (let i = from + 1; i < to; i++)
        if (
          machines[i].seconds < machines[target].seconds ||
          (machines[i].seconds === machines[target].seconds &&
            machines[i].cases.length < machines[target].cases.length)
        )
          target = i;
      machines[target].cases.push(item.line);
      machines[target].seconds += item.seconds;
    }
  };
  give(calm, 0, calmMachines);
  give(rest, calmMachines, total);
  const order = new Map(cases.map((line, i) => [line, i]));
  for (const machine of machines) machine.cases.sort((a, b) => order.get(a) - order.get(b));
  return machines;
}

/** About four minutes of browser for a simple change (change-tier.mjs). */
export const SIMPLE_BROWSER_SECONDS = 240;
/**
 * The cases a simple change opens: every case written in a file it changed, then an even spread over
 * the rest, some of each file and browser, until the time is used. The table's geometry alone is
 * sixteen minutes of one machine. The daily run of main opens them all.
 */
export function withinTime(cases, changed, weights, limit = SIMPLE_BROWSER_SECONDS) {
  const seconds = (line) => weights.cases[weightKey(line)]?.seconds ?? weights.default;
  const sum = (list) => list.reduce((total, line) => total + seconds(line), 0);
  const own = cases.filter((line) =>
    changed.includes(`tests/e2e/${weightKey(line).split(' ').slice(1).join(' ')}`)
  );
  const rest = cases.filter((line) => !own.includes(line));
  const left = Math.max(0, limit - sum(own));
  const every = Math.max(1, Math.ceil(sum(rest) / Math.max(left, 1)));
  const seen = {};
  const spread = rest.filter((line) => {
    const key = weightKey(line);
    seen[key] = (seen[key] ?? -1) + 1;
    return seen[key] % every === 0;
  });
  return cases.filter((line) => own.includes(line) || spread.includes(line));
}

/**
 * Run machine `index` of `total`: the cases of `specs`, or of `everySpec` when
 * `specs` holds too few to give every machine one (a machine with nothing to
 * do would be a pass that ran nothing). Returns Playwright's exit status.
 */
export function runBalancedShard(
  root,
  specs,
  everySpec,
  options,
  index,
  total,
  env = process.env,
  simple = null
) {
  if (!Number.isInteger(index) || index < 1 || index > total)
    throw RangeError(`Invalid shard ${index}/${total}`);
  const bin = resolve(root, 'node_modules/.bin/playwright');
  const listOptions = options.filter((arg) => !/^--(?:reporter|retries)(?:=|$)/.test(arg));
  const list = (files, extra = []) => {
    const run = spawnSync(
      bin,
      ['test', ...files, ...listOptions, '--list', '--reporter=list', ...extra],
      { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    if (run.status !== 0) throw Error(`playwright --list failed: ${run.stdout}${run.stderr}`);
    return parseList(run.stdout);
  };
  let files = specs;
  let cases = list(files);
  if (cases.length < total) {
    files = everySpec;
    cases = list(files);
  }
  if (simple) cases = withinTime(cases, simple, readWeights());
  const mine = deal(cases, total, readWeights())[index - 1];
  const file = join(mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'css-beat-')), 'cases.txt');
  writeFileSync(file, mine.cases.join('\n') + '\n');
  const selected = list(files, [`--test-list=${file}`]);
  if ([...selected].sort().join('\n') !== [...mine.cases].sort().join('\n'))
    throw Error(`Playwright selected ${selected.length} cases of the ${mine.cases.length} dealt`);
  console.log(
    `CSS Beat shard ${index}/${total}: ${mine.cases.length} of ${cases.length} cases, ` +
      `about ${Math.round(mine.seconds)} s${mine.workers ? `, ${mine.workers} workers` : ''}`
  );
  const run = spawnSync(
    bin,
    [
      'test',
      ...files,
      ...options,
      `--test-list=${file}`,
      ...(mine.workers ? [`--workers=${mine.workers}`] : []),
    ],
    { cwd: root, env, stdio: 'inherit' }
  );
  if (run.error) throw run.error;
  return run.status ?? 1;
}

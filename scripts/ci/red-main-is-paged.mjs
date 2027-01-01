#!/usr/bin/env node
/**
 * A RED MAIN IS PAGED (2026-12-23).
 *
 * Main broke a law at 7:10 AM Chicago and nothing said so until a person read
 * it at 10:11. Three things that could have said it did not:
 *   - ci.yml has no push trigger; it runs on main only when GitHub's schedule
 *     fires, which that day was 5:30 AM and 8:13 AM. The second run failed at
 *     9:04 on the broken law and told nobody;
 *   - "Laws on current main" checks pull requests. It leaves a law that is red
 *     on main itself out of their verdict, rightly, and reports it nowhere;
 *   - check-main-is-green waits six hours and rides an hourly schedule that ran
 *     at 4:10 AM and 11:22 AM.
 *
 * So two events now end in the production alerts, each fired once and resolved
 * by the next good answer:
 *   laws    every push to main: the laws the push can have broken run on main.
 *           Those are the laws changed since the last good answer and the laws
 *           that name something changed since. Pushes that arrive during a run
 *           share the next one. While main is red the range grows, so the
 *           broken law keeps running until it passes.
 *   ci      a scheduled ci.yml run on main that ends in failure.
 * check-main-is-green stays as it is, for every other workflow.
 *
 * A law counts only when it fails twice on main and does not fail on the last
 * good main in this same job: a law this job cannot run says nothing about main.
 *
 * THE ANSWER IS ALWAYS IN REACH (2026-12-31). From December 27, 11:26 PM Chicago,
 * this workflow gave no answer for more than three days and nobody was told. One
 * run had more laws than one machine finishes in 40 minutes. Nothing moves the
 * last good main but an answer, so the next run had more, and all of them ended
 * at the limit: 487 in a row, the last with 2,574 laws. The laws are now split
 * over as many machines as they need (`plan`), never more than MAX_SHARDS, and
 * that many machines hold every law there is. A share that gave no answer makes
 * the whole run no answer.
 *
 * Run:  node scripts/ci/red-main-is-paged.mjs plan     (counts the laws; runs none)
 *       SHARD=1 SHARDS=4 VERDICT_FILE=v.json node scripts/ci/red-main-is-paged.mjs laws
 *                                                      (runs tests; no token, no database)
 *       node scripts/ci/red-main-is-paged.mjs base     (GitHub read)
 *       DATABASE_URL=... node scripts/ci/red-main-is-paged.mjs record
 * Exit: 0 done, 1 main breaks a law (recorded), 3 COULD NOT TELL.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { definedFunctions } from './check-new-migration-version-collisions.mjs';
import { failingLaws, isLawTest } from './laws-on-current-main.mjs';
import { CLOSED, FLEET_TASK_ID } from './merge-window-watch.mjs';

export const ALERT_NAME = 'MainIsRed';
export const SOURCES = Object.freeze({
  laws: 'club-arena.main-is-red.laws',
  ci: 'club-arena.main-is-red.ci',
});
export const UNKNOWN = 3;
const SHA = /^[0-9a-f]{40}$/;
const MIGRATION = /^supabase\/migrations\/\d{14}_[^/]+\.sql$/;

/** The words that name a changed file: its path, a distinctive file name, the functions a migration defines. */
export function namesOf(path, sql = '') {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const stem = file.replace(/\.(d\.ts|module\.css|[a-z]+)$/i, '');
  const names = [path];
  // `index`, `types` or `README` name nothing; `HorseOptionTrial` and `two-words` do.
  if (stem.length >= 8 && /[a-z][A-Z]|[-_]/.test(stem)) names.push(stem);
  if (MIGRATION.test(path)) for (const fn of definedFunctions(sql)) names.push(fn.split('.')[1]);
  return names;
}

/** The laws a set of changes can have broken: the changed ones, and those that name something changed. */
export function lawsAtRisk({ changed, laws, sqlOf = () => '' }) {
  const words = new Set(changed.flatMap((path) => namesOf(path, sqlOf(path))));
  const touched = new Set(changed);
  return laws
    .filter(({ path, text }) => {
      if (touched.has(path)) return true;
      // Whole words only: looked up, not searched for one by one.
      for (const [token] of text.matchAll(/[A-Za-z0-9_-]{8,}/g)) if (words.has(token)) return true;
      return [...touched].some((p) => p.length >= 8 && text.includes(p));
    })
    .map(({ path }) => path)
    .sort();
}

/**
 * How many laws one machine is given. Measured December 31: 1,493 client laws took
 * 25 minutes; engine laws are slower. So a share this size ends in about ten.
 */
export const LAWS_PER_SHARD = 260;
/** With every law there is (3,675 on December 31) a share is still 230. */
export const MAX_SHARDS = 16;

/** How many machines a set of laws needs. One, for nearly every push. */
export function shardsFor(count) {
  return Math.min(MAX_SHARDS, Math.max(1, Math.ceil(count / LAWS_PER_SHARD)));
}

/** The laws of one share, 1 to `shards`. Neighbours are often alike and slow together, so they are dealt out. */
export function shareOf(laws, shard, shards) {
  if (!(Number.isInteger(shard) && shard >= 1 && shard <= shards))
    throw new Error(`share ${shard} of ${shards} is not a share`);
  return laws.filter((_, i) => i % shards === shard - 1);
}

/** One verdict from every share's. Null when a share is missing, unreadable, or about another main. */
export function combine(texts, shards) {
  if (!(shards >= 1) || texts.length !== shards) return null;
  let all;
  try {
    all = texts.map((text) => JSON.parse(text));
  } catch {
    return null;
  }
  const seen = new Set(all.map((v) => v?.shard));
  if (seen.size !== shards || all.some((v) => v?.shards !== shards)) return null;
  const { main, base } = all[0];
  if (all.some((v) => v.main !== main || v.base !== base || !Array.isArray(v.failing))) return null;
  return { main, base, failing: all.flatMap((v) => v.failing).sort() };
}

/** Run the laws at risk on main; keep the failures that are main's own and new since `base`. */
export function judgeMain({ main, base, laws, runLaws, checkout, existsAt }) {
  const once = laws.length ? runLaws(laws) : [];
  const twice = once.length ? runLaws(once) : [];
  const there = base ? twice.filter((law) => existsAt(base, law)) : [];
  let before = [];
  if (there.length) {
    checkout(base);
    before = runLaws(there);
  }
  return {
    main,
    base,
    ran: laws.length,
    failing: twice.filter((law) => !before.includes(law)),
    cannotRunHere: before,
    flaky: once.filter((law) => !twice.includes(law)),
  };
}

/** What to do about the alert: { action: 'fire' | 'resolve' | 'none', eventKey, payload }. `seen`: { red, key, facts }. */
export function decide(seen, previous) {
  const open = Boolean(
    previous && previous.status === 'firing' && !CLOSED.includes(previous.investigation_status)
  );
  if (seen.red)
    return {
      action: 'fire',
      eventKey: open ? previous.event_key : seen.key,
      payload: { target_task_id: FLEET_TASK_ID, ...seen.facts },
    };
  if (!open) return { action: 'none' };
  return {
    action: 'resolve',
    eventKey: `${previous.event_key}:resolved`,
    payload: { target_task_id: FLEET_TASK_ID, resolves: previous.event_key, ...seen.facts },
  };
}

/** One answer, from the laws job's verdict or from the finished ci.yml run. Null: could not tell. */
export function seenFrom({ kind, verdict, run }) {
  if (kind === 'laws') {
    let v;
    try {
      v = JSON.parse(verdict);
    } catch {
      return null;
    }
    if (!SHA.test(v?.main ?? '') || !Array.isArray(v.failing)) return null;
    const failing = v.failing.filter((p) => typeof p === 'string' && isLawTest(p));
    if (failing.length !== v.failing.length) return null;
    return {
      red: failing.length > 0,
      key: `laws:${v.main}`,
      facts: {
        main: v.main,
        ...(failing.length
          ? {
              failing_laws: failing.slice(0, 20),
              last_good_main: SHA.test(v.base ?? '') ? v.base : null,
              effect:
                'main breaks its own laws: pull requests that merge main go red and no engine release can qualify',
              fix: `git log ${String(v.base ?? '').slice(0, 12)}..${v.main.slice(0, 12)} names the merges; run npx vitest run <law> on main, repair it, merge`,
            }
          : {}),
      },
    };
  }
  if (kind === 'ci') {
    if (!SHA.test(run?.head ?? '') || !/^\d+$/.test(run?.id ?? '')) return null;
    if (run.conclusion !== 'failure' && run.conclusion !== 'success') return null;
    const red = run.conclusion === 'failure';
    return {
      red,
      key: `ci:${run.id}`,
      facts: {
        main: run.head,
        run: run.id,
        ...(red
          ? {
              effect: 'the full check of main failed: main itself is red, not a pull request',
              fix: `gh run view ${run.id} --log-failed`,
            }
          : {}),
      },
    };
  }
  return null;
}

// ── Running ────────────────────────────────────────────────────────────────

const git = (...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 << 20,
  }).trim();

const output = (values) => {
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
  process.stdout.write(text);
};

/** The last main this workflow found good, else the commit before this push. */
async function base(env) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/a-red-main-is-paged.yml/runs?branch=main&event=push&status=success&per_page=1`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) throw new Error(`the last good run could not be read (${response.status})`);
  const good = (await response.json())?.workflow_runs?.[0]?.head_sha;
  output({ base: SHA.test(good ?? '') ? good : (env.PUSH_BEFORE ?? '') });
}

/** The laws at risk on this main since the last good one. Every job of a run works out the same list. */
function atRiskNow(env) {
  const main = git('rev-parse', 'HEAD');
  const isAncestor = (sha) => {
    try {
      git('merge-base', '--is-ancestor', sha, main);
      return true;
    } catch {
      return false;
    }
  };
  const from = [env.BASE_SHA, env.PUSH_BEFORE].find(
    (sha) => SHA.test(sha ?? '') && isAncestor(sha)
  );
  if (!from) throw new Error('no earlier main to compare with');
  const changed = git('diff', '--name-only', '--no-renames', from, main)
    .split('\n')
    .filter(Boolean);
  const here = git('ls-tree', '-r', '--name-only', 'HEAD', 'tests', 'server/src').split('\n');
  const present = new Set(
    git('ls-tree', '-r', '--name-only', 'HEAD', 'supabase/migrations').split('\n')
  );
  const atRisk = lawsAtRisk({
    changed,
    laws: here.filter(isLawTest).map((path) => ({ path, text: readFileSync(path, 'utf8') })),
    sqlOf: (path) => (present.has(path) ? readFileSync(path, 'utf8') : ''),
  });
  console.log(
    `${from.slice(0, 12)}..${main.slice(0, 12)}: ${changed.length} files, ${atRisk.length} laws at risk`
  );
  return { main, from, atRisk };
}

function plan(env) {
  const { atRisk } = atRiskNow(env);
  const shards = shardsFor(atRisk.length);
  output({
    shards,
    list: JSON.stringify(Array.from({ length: shards }, (_, i) => i + 1)),
  });
}

function laws(env) {
  const { main, from, atRisk } = atRiskNow(env);
  const [shard, shards] = [Number(env.SHARD), Number(env.SHARDS)];
  const mine = shareOf(atRisk, shard, shards);
  console.log(`share ${shard} of ${shards}: ${mine.length} laws`);
  const verdict = judgeMain({
    main,
    base: from,
    laws: mine,
    runLaws: failingLaws,
    checkout: (sha) => git('checkout', '--quiet', '--force', '--detach', sha),
    existsAt: (sha, path) => git('ls-tree', '--name-only', sha, '--', path) === path,
  });
  for (const law of verdict.failing) console.log(`RED ON MAIN: ${law}`);
  for (const law of verdict.cannotRunHere)
    console.log(`NOT COUNTED: ${law} fails on ${from.slice(0, 12)} in this job too`);
  for (const law of verdict.flaky) console.log(`NOT COUNTED: ${law} failed once and then passed`);
  const { base: since, failing } = verdict;
  writeFileSync(env.VERDICT_FILE, JSON.stringify({ main, base: since, failing, shard, shards }));
}

async function record(env) {
  const kind = env.KIND;
  const shares =
    kind === 'laws' && env.VERDICTS
      ? readdirSync(env.VERDICTS).map((file) => readFileSync(join(env.VERDICTS, file), 'utf8'))
      : [];
  const seen = seenFrom({
    kind,
    verdict: JSON.stringify(combine(shares, Number(env.SHARDS))),
    run: { id: env.RUN_ID, head: env.RUN_HEAD, conclusion: env.RUN_CONCLUSION },
  });
  if (!seen) throw new Error(`no answer about main from ${kind || 'an unnamed source'}`);
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const db = new Client({
    connectionString: env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '20s'");
    const {
      rows: [previous],
    } = await db.query(
      `SELECT event_key, status, investigation_status FROM public.operational_alert_events
        WHERE source = $1 AND alertname = $2
        ORDER BY last_received_at DESC, id DESC LIMIT 1`,
      [SOURCES[kind], ALERT_NAME]
    );
    const outcome = decide(seen, previous);
    if (outcome.action === 'none') {
      console.log(`main ${seen.facts.main.slice(0, 12)} is good (${kind}); no open alert`);
      return;
    }
    const fire = outcome.action === 'fire';
    const {
      rows: [receipt],
    } = await db.query(
      'SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb) AS id',
      [
        SOURCES[kind],
        outcome.eventKey,
        ALERT_NAME,
        fire ? 'firing' : 'resolved',
        fire ? 'warning' : 'info',
        JSON.stringify(outcome.payload),
      ]
    );
    if (!(Number(receipt?.id) > 0)) throw new Error('operational inbox returned no receipt');
    console.log(`${outcome.action}: operational alert ${receipt.id} (${outcome.eventKey})`);
    // The last good main is this workflow's last green push run, so a broken law makes the run red.
    if (fire && kind === 'laws') process.exitCode = 1;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const modes = { base, plan, laws, record };
  Promise.resolve()
    .then(() => {
      const mode = modes[process.argv[2]];
      if (!mode) throw new Error('usage: red-main-is-paged.mjs base | plan | laws | record');
      return mode(process.env);
    })
    .catch((error) => {
      console.log(`COULD NOT TELL: ${error?.message ?? error}`);
      process.exitCode = UNKNOWN;
    });
}

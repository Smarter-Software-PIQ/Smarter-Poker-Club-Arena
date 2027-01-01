#!/usr/bin/env node
/**
 * THE THREE MIGRATION REHEARSALS, ON A MERGE GROUP (2026-12-31).
 *
 * window-migrations-install-before-merge.yml produces three required checks:
 * "Window migrations install against production's schema", "Ordinary
 * migrations apply, probe and prove on production's schema" and "Production's
 * DDL guards pass before merge". Its capture jobs read production's schema
 * with a secret, so it runs on pull_request_target: main's code, the pull
 * request's migrations as data.
 *
 * A merge group cannot start it that way. A merge_group run executes the
 * queued commit's own copy of the workflow, and the environment that holds the
 * secret admits main alone. So, like the money trigger, the workflow listens
 * for the start of the run that holds nothing (workflow_run), GitHub runs
 * main's copy, and the same jobs rehearse the group's migrations as data.
 *
 * Two things differ from a pull request, and this file is both of them:
 *
 *   scope   which migrations to rehearse. A group is rehearsed only when its
 *           OWN commit (against the entry ahead of it) adds or changes a
 *           migration; then everything the group holds over main is rehearsed,
 *           the entries ahead included, because they install first. Read from
 *           the commits' trees: a file list cut at 300 could hide a migration.
 *
 *   report  where the answer goes. A workflow_run run belongs to main's
 *           commit, so its jobs' own checks land there, not on the queued
 *           commit. The three required names are written on the queued commit
 *           here, by GitHub Actions' own token (the ruleset pins these three to
 *           that app). A name is success only when the group is still queued,
 *           the list was read, and its job passed, or was skipped for the one
 *           reason a pull request's is (the list was read and holds no
 *           migration). Everything else is failure. A report that never arrives
 *           leaves the check missing and the queue's time limit removes the
 *           entry: nothing here can pass by default.
 *
 * NOTHING HERE RUNS UNTIL THE QUEUE IS ON: a merge group is what starts it.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { REHEARSED_MIGRATION, groupBase, liveQueueEntry, migrationTree, readQueuedCommit, treeChanges, trustedGroup } from './merge-group.mjs';

/** The required check each job answers. The names are the jobs' own `name:` (law-tested), so a pull request and a group answer under one name. */
export const GROUP_MIGRATION_CHECKS = [
  { context: "Window migrations install against production's schema", job: 'rehearse' },
  { context: "Ordinary migrations apply, probe and prove on production's schema", job: 'ordinary' },
  { context: "Production's DDL guards pass before merge", job: 'guards' },
];

const defaultGh = (args, input) =>
  execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, timeout: 120_000, stdio: ['pipe', 'pipe', 'pipe'] });

/**
 * What to rehearse for one queued commit: { rehearse, changed, base, parent }.
 * `changed` is every migration the group holds over main that a pull request
 * would rehearse (added or changed, by the installer's own file name shape).
 */
export function groupScope(gh, repo, head) {
  const base = groupBase(gh, repo, head);
  const { parent } = readQueuedCommit(gh, repo, head);
  const headTree = migrationTree(gh, repo, head);
  const parentTree = migrationTree(gh, repo, parent);
  const rehearsed = (from) => treeChanges(from, headTree).changed.filter((p) => REHEARSED_MIGRATION.test(p));
  const own = rehearsed(parentTree);
  if (own.length === 0) return { rehearse: false, changed: [], base, parent };
  const changed = rehearsed(parent === base ? parentTree : migrationTree(gh, repo, base));
  // Its own are among them by construction; anything else means a tree was read wrong.
  if (!own.every((p) => changed.includes(p))) throw new Error('the merge group does not hold its own migrations over main');
  return { rehearse: true, changed, base, parent };
}

/**
 * success or failure for one required name.
 *   needs  the reporting job's `needs` context: { scope: { result, outputs }, rehearse: { result }, ... }
 *   live   the group is still in the queue with this head
 */
export function groupConclusion({ needs, job, live }) {
  if (live !== true) return 'failure';
  const scope = needs?.scope;
  if (scope?.result !== 'success') return 'failure';
  const result = needs?.[job]?.result;
  if (result === 'success') return 'success';
  // GitHub counts a skipped required job as passed, and the workflow skips these three for one answer only.
  if (result === 'skipped' && scope.outputs?.rehearse === 'false') return 'success';
  return 'failure';
}

const SUMMARY = {
  success: 'Answered for this exact queued commit by main\'s copy of the workflow.',
  failure: 'Not passed for this queued commit: the job failed, did not run, the migrations could not be listed, or the group left the queue.',
};

/** Writes the three required names on the queued commit. Every write must succeed. */
export function reportGroup({ gh, repo, head, needs, runUrl, log = console.log }) {
  let live = false;
  try {
    live = liveQueueEntry(gh, repo, head) !== null;
  } catch (e) {
    log(`The queue could not be read, so nothing can pass: ${String(e?.message ?? e).slice(0, 200)}`);
  }
  const written = [];
  for (const { context, job } of GROUP_MIGRATION_CHECKS) {
    const conclusion = groupConclusion({ needs, job, live });
    const body = {
      name: context,
      head_sha: head,
      status: 'completed',
      conclusion,
      ...(runUrl ? { details_url: runUrl } : {}),
      output: { title: context, summary: `${SUMMARY[conclusion]} Job ${job}: ${needs?.[job]?.result ?? 'unknown'}. Still queued: ${live}.` },
    };
    gh(['api', '-X', 'POST', `repos/${repo}/check-runs`, '--input', '-'], JSON.stringify(body));
    log(`${head.slice(0, 12)} ${conclusion}: ${context}`);
    written.push({ context, conclusion });
  }
  return written;
}

function main(argv) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const { head } = trustedGroup();
  if (argv[0] === 'scope') {
    const scope = groupScope(defaultGh, repo, head);
    writeFileSync('changed.txt', scope.changed.map((p) => `${p}\n`).join(''));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `rehearse=${scope.rehearse}\nhead_sha=${head}\nverify=\n`);
    console.log(`Merge group ${head} on ${scope.base.slice(0, 12)}: ${scope.rehearse ? `${scope.changed.length} migration(s) to rehearse` : 'its own commit adds or changes no migration'}`);
  } else if (argv[0] === 'report') {
    const needs = JSON.parse(process.env.NEEDS ?? 'null');
    const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;
    // The jobs that failed are red themselves; this job fails only when it could not write.
    reportGroup({ gh: defaultGh, repo, head, needs, runUrl });
  } else {
    throw new Error('usage: merge-group-migration-checks.mjs scope | report');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[merge-group-migration-checks] ${error?.stack ?? error}`);
    process.exit(1);
  }
}

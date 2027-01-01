#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  apply-main-ruleset — the server-side gate, once GitHub Pro is on
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS EXISTS
 *
 * On 2026-08-21 main was unable to deploy four separate times, every one a red
 * test pushed alongside the feature it was meant to guard, and separately main
 * was force-rewound and four commits already serving in production were dropped
 * from it. `.husky/pre-push` now catches both locally - but a hook is a seatbelt
 * on an unlocked door: `--no-verify` skips it, and a push made through the
 * GitHub API never runs it at all.
 *
 * A ruleset is the lock. It is enforced by GitHub, on the server, for every
 * client, with no way to bypass it from a laptop.
 *
 * Private repos need GitHub Pro for rulesets. Until then the API answers
 * "Upgrade to GitHub Pro or make this repository public to enable this feature."
 *
 * TWO STAGES, because the second one changes how every agent works.
 *
 *   --stage=1   Block force-pushes and deletion of main. Nothing else.
 *               Zero workflow change: agents keep pushing straight to main.
 *               This alone would have prevented the lost-commits incident.
 *
 *   --stage=2   Stage 1, plus: main is reachable only through a pull request,
 *               and only when TypeScript Check and Client Unit Tests (vitest)
 *               have passed. This is the one that makes a red test impossible
 *               to land. It does mean no more direct pushes to main.
 *
 * The two required checks already exist in ci.yml, already run on
 * pull_request, and already use a per-PR concurrency group, so requiring them
 * needs no new workflow and cannot deadlock the way the push-triggered
 * publish workflow did.
 *
 * Usage:
 *   GH_TOKEN=<short-lived administration token> node scripts/ci/apply-main-ruleset.mjs --stage=1
 *   GH_TOKEN=<short-lived administration token> node scripts/ci/apply-main-ruleset.mjs --stage=2
 *   GH_TOKEN=<short-lived administration token> node scripts/ci/apply-main-ruleset.mjs --stage=2 --dry-run
 *
 * The token needs "Administration: Read and write" on the repository. A token
 * that can push code cannot change protection rules - that separation is
 * deliberate, and this script tells you plainly which of the two is missing.
 *
 * THE MERGE QUEUE (2026-12-31)
 *
 *   --merge-queue=on    Stage 2 plus GitHub's merge queue on main, with the rule
 *                       in MERGE_QUEUE_RULE (docs/MERGE-QUEUE-READINESS.md,
 *                       section 7). Refused unless every required check can
 *                       answer on a merge group, proven on this tree, and this
 *                       tree's workflows and CI scripts are main's.
 *   --merge-queue=off   Removes the queue rule. Queued entries return to open
 *                       pull requests. The variable goes to `off` first, and the
 *                       rule is not removed while any open pull request is
 *                       green only from a light run (below).
 *   (neither)           The queue is left exactly as it is live: a live queue
 *                       rule is sent back unchanged, with its live parameters.
 *
 * Before 2026-12-31 this file did not know the rule existed. A ruleset update
 * replaces the whole rule list, so the next `--stage=2` after a switch-on would
 * have switched the queue off without a word: the same silent loss as the three
 * required checks of 2026-12-18 (REQUIRED_CHECKS below). Now every run reads the
 * live ruleset first, and a run that cannot read it sends nothing.
 *
 * Every run prints the exact difference between the live ruleset and what it
 * would send. --dry-run stops there. A dry run reads; it never writes.
 *
 * THE RULE AND THE VARIABLE ARE ONE SWITCH (2026-12-31, later the same day)
 *
 * ci.yml reads the repository variable MAIN_MERGE_QUEUE to know the queue is on
 * (scripts/ci/pull-request-run-mode.mjs): while it is `on` and main really has
 * a merge_queue rule, a finished pull request runs the quick part and is green
 * without the heavy suites, which then run once on the merge-group commit.
 * --merge-queue=on|off moves both, with one token that needs "Variables: Read
 * and write" beside "Administration: Read and write", and "Pull requests: Read"
 * and "Checks: Read" to switch off.
 *
 *   on    1. a variable write that changes nothing CI can read proves the token
 *            can write variables (refused here: nothing is changed);
 *         2. the rule; 3. the variable to `on`.
 *   off   1. the variable to `off`: every run that starts now is complete;
 *         2. every finished open pull request is read. While one is green only
 *            from a light run, or cannot be told yet, the rule STAYS and the run
 *            exits 2, naming each with the command that re-runs it. The variable
 *            is left `off` on purpose: that state is slow, never unsafe, and
 *            putting it back to `on` would make more light heads;
 *         3. only with none left, the rule.
 *   No argument skips step 2 of `off`. A pull request that went green from a
 *   light run must never merge after the queue that tested for it is gone.
 *
 * Exit codes: 0 done (or a dry run), 1 refused or failed with nothing changed
 * unless the message says what is live, 2 held by light pull requests.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DECIDING_CHECK,
  headStateAsync,
  lightHeadsAsync,
  rerunCommand,
} from './light-pull-request-heads.mjs';
import { mergeGroupCoverage } from './merge-group-required-checks.mjs';
import { OFF, ON, SWITCH } from './pull-request-run-mode.mjs';

const OWNER = 'Smarter-Software-PIQ';
const REPO = 'Smarter-Poker-Club-Arena';
const NAME = 'main protection';

/** The checks that must pass, matching live ruleset 21163380 (`main protection`). */
export const REQUIRED_CHECKS = [
  { context: 'TypeScript Check' },
  { context: 'Client Unit Tests (vitest)' },
  { context: 'Server Engine (typecheck + tests)' },
  { context: 'Production Build' },
  { context: 'CSS Beat E2E (multi-table + animations)' },
  // money-trigger-recovery.yml via dedicated GitHub App (scripts/ci/money-trigger-check-report.mjs).
  { context: 'Money trigger declaration authority', integration_id: 4962039 },
  // ci.yml weekly-refusal-cover job, pinned to GitHub Actions (integration 15368).
  { context: 'Weekly refusal receipt cover', integration_id: 15368 },
  // window-migrations-install-before-merge.yml: every PR reports it; a PR with
  // no migration passes in seconds (2026-11-18, incident d2d79c4f), pinned to GitHub Actions.
  { context: "Window migrations install against production's schema", integration_id: 15368 },
  // window-migrations-install-before-merge.yml (guards job): every PR reports it;
  // a PR with no migration passes in seconds, pinned to GitHub Actions.
  { context: "Production's DDL guards pass before merge", integration_id: 15368 },
  // ci.yml promo play-through job. Added to the live ruleset by hand and missing
  // here until 2026-12-18: re-applying this file would have dropped it.
  { context: 'Promo play-through lock ledger and fee meter' },
  // ci.yml incident-class-proofs job, pinned to GitHub Actions. Same history as above.
  { context: 'Incident class proofs', integration_id: 15368 },
  // The migration merge window gate. Same history as above.
  { context: 'Migration merge window' },
  // window-migrations-install-before-merge.yml (ordinary job, 2026-12-18): every
  // PR reports it; a PR with no migration passes in seconds. Main's queued
  // ordinary migrations, then the PR's, each proven on production's schema,
  // and the Lightning prime-time evening. Pinned to GitHub Actions.
  { context: "Ordinary migrations apply, probe and prove on production's schema", integration_id: 15368 },
  // NOT HERE, ON PURPOSE (2026-12-31): 'Laws pass on the merge with current main'.
  // From December 22 this file said it was required; the live ruleset never had it
  // (#13972). Of 879 pull requests merged from December 25 to 31, 419 merged before
  // it had answered. Main gained a law up to 15 times an hour and an answer takes
  // about 10 minutes, so most answers are out of date when they arrive: required,
  // it would send ready pull requests back for as long as others land. It stays a
  // report. A law broken on main is found after the merge by a-red-main-is-paged.yml.
];

/**
 * The merge queue rule this file writes. Parameter names are GitHub's, from the
 * REST reference for repository rules (checked 2026-12-31: all seven are
 * required, grouping_strategy is ALLGREEN or HEADGREEN, merge_method is MERGE,
 * SQUASH or REBASE). Why these values: docs/MERGE-QUEUE-READINESS.md section 7.
 *   SQUASH                     the only merge method the pull_request rule allows;
 *   ALLGREEN                   every queued commit passes its own checks;
 *   max_entries_to_merge 1     main moves one commit at a time, so every consumer
 *                              of a merge sees one event per merged commit;
 *   max_entries_to_build 5     how many queued commits run checks at once;
 *   timeout 60                 above the longest required run and above the
 *                              merge window keeper's 40 minutes.
 */
export const MERGE_QUEUE_RULE = Object.freeze({
  type: 'merge_queue',
  parameters: Object.freeze({
    merge_method: 'SQUASH',
    grouping_strategy: 'ALLGREEN',
    max_entries_to_build: 5,
    min_entries_to_merge: 1,
    max_entries_to_merge: 1,
    min_entries_to_merge_wait_minutes: 0,
    check_response_timeout_minutes: 60,
  }),
});

/**
 * THE REPOSITORY VARIABLE THAT TELLS CI THE QUEUE IS ON.
 *
 * Its name and its two values are not written here. They are the constants the
 * reader exports (scripts/ci/pull-request-run-mode.mjs: SWITCH, ON, OFF), the
 * same ones the law holds ci.yml to, so the writer cannot write a name or a
 * value that ci.yml does not read. Until 2026-12-31 (later the same day) this
 * was null: the writer and the reader were built in parallel and met only at a
 * name in the design, so `--merge-queue=on` wrote the rule alone and
 * `--merge-queue=off` removed it without looking at a single pull request.
 *
 * The rule and the variable change in one operation or not at all
 * (applyQueueAndVariable below), in the order that is safe if the run dies
 * between the two writes:
 *   on    the rule first, then the variable. In between, pull requests still
 *         run everything and the queue runs it again: slow, never unsafe.
 *   off   the variable first, then the rule. The same in-between state.
 * The other order would leave pull requests running light with no queue behind
 * them, which merges untested code. If the second write fails the first is put
 * back; if that fails too the run says exactly what is live.
 */
export const MERGE_QUEUE_VARIABLE = Object.freeze({ name: SWITCH, on: ON, off: OFF });

/**
 * How long `off` waits for a "What changed" that has not finished, before it
 * holds: 8 readings 15 seconds apart. The job takes about a minute.
 */
export const PENDING_WAIT = Object.freeze({ rounds: 8, ms: 15_000 });

/** What the command line asks for. `problems` is non-empty for an argument this file does not understand. */
export function parseArgs(args) {
  const problems = [];
  const stage = Number((args.find((a) => a.startsWith('--stage=')) || '--stage=1').split('=')[1]);
  if (stage !== 1 && stage !== 2)
    problems.push('--stage must be 1 or 2. See the header for what each one does.');
  // RE-APPLYING THIS FILE NEVER DROPS A LIVE CHECK (2026-12-18). Three required
  // checks had been added to live ruleset 21163380 by hand and never here, so
  // one `--stage=2` would have removed them from main's gate in silence. Now a
  // live required check this file does not list refuses the update unless it is
  // named, one flag per check: --allow-drop="<context>".
  const allowDrop = new Set(
    args.filter((a) => a.startsWith('--allow-drop=')).map((a) => a.slice('--allow-drop='.length))
  );
  const queueArgs = args.filter((a) => a === '--merge-queue' || a.startsWith('--merge-queue='));
  let mergeQueue = null;
  if (queueArgs.length > 1) problems.push('--merge-queue is given more than once.');
  else if (queueArgs.length === 1) {
    const value = queueArgs[0].slice('--merge-queue='.length);
    if (value === 'on' || value === 'off') mergeQueue = value;
    else
      problems.push(
        '--merge-queue must be on or off. Leave it out to keep the queue as it is live.'
      );
  }
  return { stage, dryRun: args.includes('--dry-run'), allowDrop, mergeQueue, problems };
}

/** Live required checks this file would remove (context + integration). */
export function droppedChecks(live, wanted) {
  const key = (c) => `${c.context}\u0000${c.integration_id ?? ''}`;
  const keep = new Set(wanted.map(key));
  return (live ?? []).filter((c) => !keep.has(key(c)));
}

/** Rules are additive: stage 2 is stage 1 plus the pull-request gate, plus the queue rule when there is one. */
export function rules(stage, queueRule = null) {
  const base = [
    { type: 'deletion' },
    { type: 'non_fast_forward' }, // blocks force-push, which is how four live commits were lost
  ];
  if (stage === 1) return base;
  return [
    ...base,
    {
      type: 'pull_request',
      parameters: {
        // Solo owner plus a fleet of agents: requiring a human approval would
        // stop everything. The GATE here is the checks, not a reviewer.
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: ['squash'],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false, // do not force a rebase per push; main moves too fast
        required_status_checks: REQUIRED_CHECKS,
      },
    },
    ...(queueRule ? [{ type: 'merge_queue', parameters: { ...queueRule.parameters } }] : []),
  ];
}

export const buildPayload = (stage, queueRule = null) => ({
  name: NAME,
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
  rules: rules(stage, queueRule),
});

/**
 * What happens to the queue rule.
 *   choice    'on' | 'off' | null (the argument was not given)
 *   liveRule  the live merge_queue rule, or null when the live ruleset has none
 * Returns { rule, action } or { refused }. Without the argument the live rule
 * is kept with its LIVE parameters, whatever they are: this file's values are
 * written only by an explicit "on".
 */
export function planMergeQueue({ choice, stage, liveRule }) {
  if (choice === 'off') return { rule: null, action: liveRule ? 'remove' : 'stays off' };
  if (choice === 'on') {
    if (stage !== 2)
      return {
        refused: 'a merge queue needs the pull request gate: use --stage=2 with --merge-queue=on.',
      };
    return { rule: MERGE_QUEUE_RULE, action: liveRule ? "set to this file's values" : 'add' };
  }
  if (!liveRule) return { rule: null, action: 'none live, none sent' };
  if (stage !== 2) {
    return {
      refused:
        'the live ruleset has a merge queue and --stage=1 removes the pull request gate it stands on. ' +
        'Say --merge-queue=off to remove the queue as well, or use --stage=2 to keep it.',
    };
  }
  if (!liveRule.parameters || typeof liveRule.parameters !== 'object') {
    return {
      refused:
        'the live merge queue rule has no readable parameters, so it cannot be sent back unchanged. Say --merge-queue=on or --merge-queue=off.',
    };
  }
  return {
    rule: { type: 'merge_queue', parameters: liveRule.parameters },
    action: 'kept as it is live',
  };
}

const sortKeys = (value) =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, sortKeys(value[k])])
        )
      : value;
const show = (value) => JSON.stringify(sortKeys(value));
const checkKey = (c) =>
  `${c.context}${c.integration_id ? ` (integration ${c.integration_id})` : ''}`;

/**
 * The exact difference between the live ruleset and what would be sent, as
 * lines. `live` is null when the ruleset does not exist yet.
 *   +  sent and not live        -  live and not sent (it would be removed)
 *   ~  both, with another value
 * `unsent` lists what the live ruleset holds that this file never sends
 * (values GitHub filled in itself); they are reported, not counted as changes.
 */
export function rulesetDiff(live, payload) {
  const changes = [];
  const unsent = [];
  if (!live) {
    changes.push(`+ ruleset "${payload.name}" (it does not exist yet)`);
    for (const r of payload.rules)
      changes.push(`+ rule ${r.type}${r.parameters ? ` ${show(r.parameters)}` : ''}`);
    return { changes, unsent };
  }
  for (const key of ['name', 'target', 'enforcement', 'conditions']) {
    if (show(live[key]) !== show(payload[key]))
      changes.push(`~ ${key}: ${show(live[key])} -> ${show(payload[key])}`);
  }
  const byType = (list) => new Map((list ?? []).map((r) => [r.type, r]));
  const [was, will] = [byType(live.rules), byType(payload.rules)];
  for (const type of [...new Set([...was.keys(), ...will.keys()])].sort()) {
    const [a, b] = [was.get(type), will.get(type)];
    if (!a) changes.push(`+ rule ${type}${b.parameters ? ` ${show(b.parameters)}` : ''}`);
    else if (!b) changes.push(`- rule ${type}${a.parameters ? ` ${show(a.parameters)}` : ''}`);
    else {
      const [pa, pb] = [a.parameters ?? {}, b.parameters ?? {}];
      for (const key of [...new Set([...Object.keys(pa), ...Object.keys(pb)])].sort()) {
        if (!(key in pb)) unsent.push(`rule ${type}.${key}: ${show(pa[key])}`);
        else if (type === 'required_status_checks' && key === 'required_status_checks') {
          const [la, lb] = [pa[key] ?? [], pb[key] ?? []];
          for (const c of droppedChecks(la, lb)) changes.push(`- required check ${checkKey(c)}`);
          for (const c of droppedChecks(lb, la)) changes.push(`+ required check ${checkKey(c)}`);
        } else if (!(key in pa)) changes.push(`+ rule ${type}.${key}: ${show(pb[key])}`);
        else if (show(pa[key]) !== show(pb[key]))
          changes.push(`~ rule ${type}.${key}: ${show(pa[key])} -> ${show(pb[key])}`);
      }
    }
  }
  return { changes, unsent };
}

const explain = (status, body, err) => {
  const msg = body?.message || '';
  if (/Upgrade to GitHub Pro/i.test(msg)) {
    err('\n  BLOCKED BY PLAN: rulesets need GitHub Pro on a private repo.');
    err('  github.com/settings/billing -> Upgrade -> Pro ($4/month), then re-run.\n');
  } else if (status === 403) {
    err('\n  BLOCKED BY TOKEN PERMISSION: this token can push code but not change');
    err('  protection rules. Add "Administration: Read and write" to the fine-grained');
    err('  PAT at github.com/settings/tokens, then re-run.\n');
  } else {
    err(`\n  HTTP ${status}: ${msg || JSON.stringify(body)}\n`);
  }
};

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The files the merge-group law reads. `on` is proven on them, so they must be main's. */
const LAW_READS = ['.github/workflows', 'scripts/ci'];

/**
 * The repository's own law "every required check answers on a merge group"
 * (tests/every-required-check-answers-on-a-merge-group.law.test.ts), run on
 * this tree with the same function the law test runs. Returns its problems;
 * throws when it cannot be evaluated, which is never a pass.
 */
export async function mergeGroupLawOnThisTree(root = REPO_ROOT) {
  const { parse } = await import('yaml');
  const text = (path) =>
    existsSync(resolve(root, path)) ? readFileSync(resolve(root, path), 'utf8') : null;
  const workflow = (path) => {
    const raw = text(path);
    return raw === null ? null : parse(raw);
  };
  return mergeGroupCoverage({ required: REQUIRED_CHECKS, workflow, text });
}

/**
 * Whether the files the law reads are, in this working tree, exactly those of
 * `mainSha`. Returns null when they are, else why not. Proving the law on a
 * branch or a stale checkout proves nothing about what main will run.
 */
export function treeDiffersFromMain(mainSha, root = REPO_ROOT) {
  const git = (args) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    git(['cat-file', '-e', `${mainSha}^{commit}`]);
  } catch {
    return `this clone does not have main's commit ${mainSha.slice(0, 12)}: run "git fetch origin main" and check out main first.`;
  }
  let changed;
  try {
    changed = git(['diff', '--name-only', mainSha, '--', ...LAW_READS])
      .split('\n')
      .filter(Boolean);
    changed.push(
      ...git(['ls-files', '--others', '--exclude-standard', '--', ...LAW_READS])
        .split('\n')
        .filter(Boolean)
    );
  } catch (error) {
    return `this tree could not be compared with main (${String(error?.message ?? error).split('\n')[0]}).`;
  }
  if (changed.length === 0) return null;
  return `these files differ from main ${mainSha.slice(0, 12)}: ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? `, and ${changed.length - 8} more` : ''}.`;
}

const ok = (res) => res.status >= 200 && res.status < 300;

/**
 * The rule and the variable, changed together or not at all. `variable` is
 * MERGE_QUEUE_VARIABLE; `before` is the variable's value read at the start
 * (null when it did not exist). `holdForLightHeads({ reread })` answers true
 * when the rule must stay because a pull request is green only from a light
 * run; it is asked after the variable is off and before the rule is touched.
 * Returns the exit code.
 */
export async function applyQueueAndVariable({
  api,
  choice,
  variable,
  before,
  writeRuleset,
  restoreRuleset,
  holdForLightHeads = async () => false,
  log,
  err,
}) {
  const want = choice === 'on' ? variable.on : variable.off;
  const path = `/actions/variables/${variable.name}`;
  const create = (value) =>
    api('/actions/variables', {
      method: 'POST',
      body: JSON.stringify({ name: variable.name, value }),
    });
  const patch = (value) =>
    api(path, { method: 'PATCH', body: JSON.stringify({ name: variable.name, value }) });
  const restoreVariable = () => (before === null ? api(path, { method: 'DELETE' }) : patch(before));
  const variableMoves = before !== want;
  const said = (res) => `HTTP ${res.status}: ${res.body?.message ?? 'no message'}`;

  if (choice === 'on') {
    if (variableMoves) {
      // THE TOKEN MUST BE ABLE TO WRITE VARIABLES BEFORE THE RULE IS TOUCHED.
      // GitHub has no question "may this token write a variable", so the proof
      // is a write that changes nothing CI can read: the value it already has,
      // or, when it does not exist, `off`, which ci.yml reads exactly as unset.
      const proof = before === null ? await create(variable.off) : await patch(before);
      if (!ok(proof)) {
        err(
          `\n  REFUSED: this token cannot write the repository variable ${variable.name} (${said(proof)}).`
        );
        err(
          '  The queue is switched on with the rule and the variable together, so the token needs "Variables: Read and write"'
        );
        err(
          '  beside "Administration: Read and write". The ruleset was not touched. Nothing is changed.\n'
        );
        return 1;
      }
    }
    const rule = await writeRuleset();
    if (!rule.ok) {
      if (variableMoves && before === null) {
        const back = await restoreVariable();
        if (ok(back))
          err(
            `  The variable ${variable.name} made to prove the token was removed again. Nothing is changed.\n`
          );
        else
          err(
            `  REMOVING THE VARIABLE AGAIN FAILED (HTTP ${back.status}). LIVE NOW: the ruleset is as it was and ${variable.name} is "${variable.off}", which CI reads exactly as not set. Nothing else is changed.\n`
          );
      }
      return 1;
    }
    if (!variableMoves) return 0;
    const res = await patch(want);
    if (ok(res)) {
      log(`  Repository variable ${variable.name} is now "${want}".`);
      return 0;
    }
    err(`\n  The queue rule was written but the variable ${variable.name} was not (${said(res)}).`);
    const back = await restoreRuleset();
    const holds = before === null ? variable.off : before;
    if (!back.ok) {
      err(
        `  PUTTING THE RULESET BACK FAILED TOO (HTTP ${back.status}). LIVE NOW: the merge queue rule is ON and ${variable.name} is "${holds}". Pull requests still run everything, so this is slow, not unsafe. Run --merge-queue=off, or run --merge-queue=on again.\n`
      );
      return 1;
    }
    if (before === null) {
      const gone = await restoreVariable();
      if (!ok(gone)) {
        err(
          `  The ruleset was put back as it was. REMOVING THE VARIABLE AGAIN FAILED (HTTP ${gone.status}). LIVE NOW: the queue is as it was before this run and ${variable.name} is "${variable.off}", which CI reads exactly as not set.\n`
        );
        return 1;
      }
    }
    err(
      '  The ruleset was put back as it was. Nothing is changed: the queue is as it was before this run.\n'
    );
    return 1;
  }

  if (variableMoves) {
    const res = before === null ? await create(want) : await patch(want);
    if (!ok(res)) {
      err(
        `\n  The variable ${variable.name} could not be set to "${want}" (${said(res)}). The ruleset was not touched. Nothing is changed.\n`
      );
      return 1;
    }
    log(`  Repository variable ${variable.name} is now "${want}".`);
  }
  // The variable is off. The rule goes only when no pull request is green from a light run.
  if (await holdForLightHeads({ reread: variableMoves })) return 2;
  const rule = await writeRuleset();
  if (rule.ok) return 0;
  if (!variableMoves) return 1;
  const back = await restoreVariable();
  if (ok(back))
    err(
      `  The variable ${variable.name} was put back as it was. Nothing is changed: the queue is as it was before this run.\n`
    );
  else
    err(
      `  PUTTING THE VARIABLE BACK FAILED TOO (HTTP ${back.status}). LIVE NOW: the merge queue rule is still ON and ${variable.name} is "${want}". Pull requests run everything and the queue runs it again: slow, not unsafe. Run --merge-queue=off again.\n`
    );
  return 1;
}

/**
 * One run. Everything it touches is passed in, so tests drive it against a
 * simulated GitHub; the defaults are the real ones. Returns the exit code.
 */
export async function run({
  args = process.argv.slice(2),
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
  fetchImpl = fetch,
  log = console.log,
  err = console.error,
  law = mergeGroupLawOnThisTree,
  differsFromMain = treeDiffersFromMain,
  variable = MERGE_QUEUE_VARIABLE,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  pendingWait = PENDING_WAIT,
} = {}) {
  const { stage, dryRun, allowDrop, mergeQueue, problems } = parseArgs(args);
  if (!token) {
    err(
      'No token. Authenticate gh or provide a short-lived repository administration token without writing it to an env file.'
    );
    return 1;
  }
  if (problems.length > 0) {
    for (const problem of problems) err(problem);
    return 1;
  }

  const api = async (path, init = {}) => {
    const res = await fetchImpl(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* empty body is fine on some responses */
    }
    return { status: res.status, body };
  };
  const unread = (what, res) => {
    err(
      `\n  REFUSED: ${what} could not be read (HTTP ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}).`
    );
    err(
      '  Without the live state this run cannot tell whether a merge queue is on, or which required checks are live,'
    );
    err('  and an update replaces the whole rule list. Nothing was sent.\n');
    return 1;
  };

  // 1. The live state, before anything is decided. A dry run reads it too.
  let list;
  try {
    list = await api('/rulesets');
  } catch (error) {
    return unread('the list of rulesets', {
      status: 'no answer',
      body: { message: String(error?.message ?? error) },
    });
  }
  if (!Array.isArray(list.body)) {
    explain(list.status, list.body, err);
    return unread('the list of rulesets', list);
  }
  const existing = list.body.find((r) => r.name === NAME);
  let live = null;
  if (existing) {
    let res;
    try {
      res = await api(`/rulesets/${existing.id}`);
    } catch (error) {
      return unread(`ruleset ${existing.id}`, {
        status: 'no answer',
        body: { message: String(error?.message ?? error) },
      });
    }
    if (!ok(res) || !Array.isArray(res.body?.rules)) return unread(`ruleset ${existing.id}`, res);
    live = res.body;
  }
  const liveQueue = live?.rules.find((r) => r.type === 'merge_queue') ?? null;

  // 2. What happens to the queue.
  const plan = planMergeQueue({ choice: mergeQueue, stage, liveRule: liveQueue });
  if (plan.refused) {
    err(`\n  REFUSED: ${plan.refused} Nothing was sent.\n`);
    return 1;
  }
  if (mergeQueue === 'on') {
    if (!live) {
      err(
        '\n  REFUSED: the ruleset does not exist yet. Create it first (--stage=2), then switch the queue on in a second run. Nothing was sent.\n'
      );
      return 1;
    }
    // The law is proven on this tree, so this tree has to be what main runs.
    let main;
    try {
      main = await api('/git/ref/heads/main');
    } catch (error) {
      main = { status: 'no answer', body: { message: String(error?.message ?? error) } };
    }
    const mainSha = main.body?.object?.sha;
    if (!ok(main) || !/^[0-9a-f]{40}$/.test(mainSha ?? '')) return unread("main's head", main);
    const differs = differsFromMain(mainSha);
    if (differs) {
      err(
        "\n  REFUSED: the merge queue is switched on only from a tree whose workflows and CI scripts are main's,"
      );
      err(
        `  because that is where "every required check answers on a merge group" is proven: ${differs}`
      );
      err('  Nothing was sent.\n');
      return 1;
    }
    let unanswered;
    try {
      unanswered = await law();
    } catch (error) {
      err(
        '\n  REFUSED: the law "every required check answers on a merge group" could not be run on this tree'
      );
      err(
        `  (${String(error?.message ?? error).split('\n')[0]}). Run "npm ci" first. A law that did not run is not a law that passed. Nothing was sent.\n`
      );
      return 1;
    }
    if (!Array.isArray(unanswered) || unanswered.length > 0) {
      err(
        '\n  REFUSED: with the merge queue on, these required checks would never answer on a queued commit,'
      );
      err('  and every merge would wait for them until GitHub removed it from the queue:');
      for (const problem of Array.isArray(unanswered) ? unanswered : ['the law gave no list'])
        err(`    - ${problem}`);
      err(
        '  Fix them first (tests/every-required-check-answers-on-a-merge-group.law.test.ts). Nothing was sent.\n'
      );
      return 1;
    }
  }

  // 3. No live required check is dropped in silence.
  const payload = buildPayload(stage, plan.rule);
  if (live) {
    const liveChecks =
      live.rules.find((r) => r.type === 'required_status_checks')?.parameters
        ?.required_status_checks ?? [];
    const dropped = droppedChecks(liveChecks, stage === 2 ? REQUIRED_CHECKS : []).filter(
      (c) => !allowDrop.has(c.context)
    );
    if (dropped.length > 0) {
      err('\n  REFUSED: this update would remove live required checks this file does not list:');
      for (const c of dropped)
        err(`    - ${c.context}${c.integration_id ? ` (integration ${c.integration_id})` : ''}`);
      err(
        '  Add them to REQUIRED_CHECKS, or name each one you mean to remove with --allow-drop="<context>".\n'
      );
      return 1;
    }
  }

  // 4. The variable that tells CI the queue is on, read before anything is written.
  const touchesVariable = Boolean(variable) && mergeQueue !== null;
  let variableBefore = null;
  if (touchesVariable) {
    let res;
    try {
      res = await api(`/actions/variables/${variable.name}`);
    } catch (error) {
      res = { status: 'no answer', body: { message: String(error?.message ?? error) } };
    }
    if (res.status === 404) variableBefore = null;
    else if (ok(res) && typeof res.body?.value === 'string') variableBefore = res.body.value;
    else return unread(`repository variable ${variable.name}`, res);
  }

  // 4b. Switching off: the pull requests that are green only from a light run,
  // read before anything is written. A token that cannot read them is refused
  // here, not after the variable has moved.
  const removesLiveQueue = mergeQueue === 'off' && Boolean(liveQueue);
  const repository = `${OWNER}/${REPO}`;
  const ask = async (path) => {
    if (!path.startsWith(`repos/${repository}/`)) return null;
    try {
      const res = await api(path.slice(`repos/${repository}`.length));
      return ok(res) ? res.body : null;
    } catch {
      return null;
    }
  };
  const readLightHeads = () => lightHeadsAsync({ repository }, ask);
  const of = (reading, state) => reading.heads.filter((head) => head.state === state);
  let lightNow = null;
  if (removesLiveQueue) {
    lightNow = await readLightHeads();
    if (!lightNow.listRead || of(lightNow, 'unread').length > 0) {
      err(
        '\n  REFUSED: the open pull requests and their "What changed" checks could not all be read, so this run cannot tell'
      );
      err(
        '  whether one is green only from a light run. The queue is not removed on "could not tell". The token needs'
      );
      err('  "Pull requests: Read" and "Checks: Read" to switch off.');
      for (const head of of(lightNow, 'unread'))
        err(`    UNREAD #${head.number ?? '?'} ${head.sha ?? ''}`);
      err('  Nothing was sent.\n');
      return 1;
    }
  }

  // 5. Say exactly what would change.
  log(`Ruleset "${NAME}" on ${OWNER}/${REPO}, stage ${stage}:`);
  for (const r of payload.rules) log(`  - ${r.type}`);
  if (stage === 2) log(`  required checks: ${REQUIRED_CHECKS.map((c) => c.context).join(', ')}`);
  log(
    `  merge queue: ${liveQueue ? 'ON live' : 'off live'}; this run: ${plan.action}${mergeQueue === null ? ' (no --merge-queue argument)' : ` (--merge-queue=${mergeQueue})`}`
  );
  const { changes, unsent } = rulesetDiff(live, payload);
  log(
    `\nDifference between the live ruleset${live ? ` ${live.id ?? existing.id}` : ''} and what this run sends:`
  );
  if (changes.length === 0)
    log('  none: the live ruleset already holds everything this run sends.');
  for (const line of changes) log(`  ${line}`);
  if (unsent.length > 0) {
    log('Live values this file does not send (GitHub keeps or fills them in; not a change):');
    for (const line of unsent) log(`  ${line}`);
  }
  if (touchesVariable) {
    const want = mergeQueue === 'on' ? variable.on : variable.off;
    log(
      `Repository variable ${variable.name}: ${variableBefore === null ? 'not set' : `"${variableBefore}"`} -> "${want}"${variableBefore === want ? ' (no change)' : ''}, in the same operation as the rule${mergeQueue === 'on' ? ' (the rule first, then the variable)' : ' (the variable first, then the rule)'}.`
    );
  } else if (!variable) {
    log('No repository variable is tied to the queue in this run: only the rule is written.');
  } else {
    log(`Repository variable ${variable.name}: not touched (no --merge-queue argument).`);
  }
  if (lightNow) {
    const [light, pending] = [of(lightNow, 'light'), of(lightNow, 'pending')];
    log(
      `Open pull requests green only from a light run, read just now (${lightNow.heads.length} finished open pull request(s)): ${light.length === 0 ? 'none' : light.length}${pending.length > 0 ? `; ${pending.length} with a "${DECIDING_CHECK}" that has not finished` : ''}.`
    );
    for (const head of light) log(`  #${head.number} ${head.sha}  re-run: ${rerunCommand(head)}`);
    for (const head of pending)
      log(`  #${head.number} ${head.sha}  not finished: ${head.url ?? ''}`);
    log(
      '  The rule is removed only when none is left. They are read again once the variable is off, and that reading decides.'
    );
  }
  if (dryRun) {
    log('\n--dry-run: nothing sent.\n');
    log(JSON.stringify(payload, null, 2));
    return 0;
  }

  // 6. Send.
  const writeRuleset = async () => {
    const res = existing
      ? await api(`/rulesets/${existing.id}`, { method: 'PUT', body: JSON.stringify(payload) })
      : await api('/rulesets', { method: 'POST', body: JSON.stringify(payload) });
    if (!ok(res)) {
      explain(res.status, res.body, err);
      return { ok: false, status: res.status };
    }
    // GitHub answers with the ruleset as it now is: the queue must be what was asked for.
    const after = Array.isArray(res.body?.rules)
      ? res.body.rules.some((r) => r.type === 'merge_queue')
      : null;
    if (after !== null && after !== Boolean(plan.rule)) {
      err(
        `\n  GitHub accepted the update but its answer shows the merge queue ${after ? 'ON' : 'off'}, and this run sent it ${plan.rule ? 'ON' : 'off'}. Read the live ruleset before doing anything else.\n`
      );
      return { ok: false, status: res.status };
    }
    log(
      `\n  ${existing ? 'Updated' : 'Created'} ruleset id ${res.body?.id ?? existing?.id}. main is protected. Merge queue: ${plan.rule ? 'ON' : 'off'}.\n`
    );
    return { ok: true, status: res.status };
  };
  /**
   * True when the rule must stay: an open pull request is green only from a
   * light run, or it cannot be told yet. `reread` is true when the variable was
   * just set to off, so the reading made before that write no longer decides.
   */
  const holdForLightHeads = async ({ reread }) => {
    if (!removesLiveQueue) return false;
    let reading = reread ? await readLightHeads() : lightNow;
    const settled = () => of(reading, 'pending').length === 0;
    const waitable = () =>
      reading.listRead && of(reading, 'light').length === 0 && of(reading, 'unread').length === 0;
    let waited = 0;
    // A "What changed" that is queued or running says nothing yet. It takes about a minute: wait for it.
    for (let round = 0; round < pendingWait.rounds && !settled() && waitable(); round++) {
      await sleep(pendingWait.ms);
      waited += pendingWait.ms;
      const heads = [];
      for (const head of reading.heads)
        heads.push(
          head.state === 'pending'
            ? { ...head, ...(await headStateAsync({ repository, sha: head.sha }, ask)) }
            : head
        );
      reading = { ...reading, heads };
    }
    const [light, pending, unread] = ['light', 'pending', 'unread'].map((s) => of(reading, s));
    if (reading.listRead && light.length + pending.length + unread.length === 0) {
      log(
        `  No open pull request is green only from a light run (${reading.heads.length} finished open pull request(s) read${reread ? ' after the variable was set' : ''}).`
      );
      return false;
    }
    const wrote = reread && touchesVariable;
    err(`\n  ${wrote ? 'HELD' : 'REFUSED'}: the merge queue rule was NOT removed.`);
    if (light.length > 0) {
      err(
        `  ${light.length} open pull request(s) are green only from a light run. With the queue gone each could merge on checks that never ran its tests:`
      );
      for (const head of light)
        err(`    #${head.number} ${head.sha}  re-run: ${rerunCommand(head)}`);
      const runs = light.map((head) => head.run).filter(Boolean);
      if (runs.length > 1)
        err(
          `  All of them: for run in ${runs.join(' ')}; do env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun "$run"; done`
        );
    }
    if (pending.length > 0) {
      err(
        `  ${pending.length} open pull request(s) have a "${DECIDING_CHECK}" that has not finished${waited ? ` after ${Math.round(waited / 1000)} seconds` : ''}, so it cannot be told yet whether they are light:`
      );
      for (const head of pending) err(`    #${head.number} ${head.sha}  ${head.url ?? ''}`);
    }
    if (!reading.listRead || unread.length > 0) {
      err(
        '  The open pull requests or their checks could not all be read. Could not tell is not "none":'
      );
      for (const head of unread) err(`    UNREAD #${head.number ?? '?'} ${head.sha ?? ''}`);
    }
    err(
      `  LIVE NOW: the merge queue rule is ON${touchesVariable ? ` and ${variable.name} is "${variable.off}"${wrote ? ' (set by this run and left there on purpose)' : ''}` : ''}. Every run that starts now is complete and the queue still tests every merge: slow, never unsafe.`
    );
    err(
      `  Re-run each run named above, give its "${DECIDING_CHECK}" a minute to finish, then run this same command again. No argument skips this.\n`
    );
    return true;
  };
  if (!touchesVariable) {
    if (await holdForLightHeads({ reread: false })) return 2;
    return (await writeRuleset()).ok ? 0 : 1;
  }
  // Put the ruleset back as it was read: the same fields this file sends, with the live rules.
  const restoreRuleset = async () => {
    const res = await api(`/rulesets/${existing.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: live.name,
        target: live.target,
        enforcement: live.enforcement,
        conditions: live.conditions,
        rules: live.rules,
      }),
    });
    return { ok: ok(res), status: res.status };
  };
  return applyQueueAndVariable({
    api,
    choice: mergeQueue,
    variable,
    before: variableBefore,
    writeRuleset,
    restoreRuleset,
    holdForLightHeads,
    log,
    err,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error(e?.message || e);
      process.exit(1);
    });
}

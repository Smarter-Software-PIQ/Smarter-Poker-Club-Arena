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
 */

import { pathToFileURL } from 'node:url';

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

const args = process.argv.slice(2);
const stage = Number((args.find((a) => a.startsWith('--stage=')) || '--stage=1').split('=')[1]);
const dryRun = args.includes('--dry-run');
// RE-APPLYING THIS FILE NEVER DROPS A LIVE CHECK (2026-12-18). Three required
// checks had been added to live ruleset 21163380 by hand and never here, so
// one `--stage=2` would have removed them from main's gate in silence. Now a
// live required check this file does not list refuses the update unless it is
// named, one flag per check: --allow-drop="<context>".
const allowDrop = new Set(
  args.filter((a) => a.startsWith('--allow-drop=')).map((a) => a.slice('--allow-drop='.length))
);

/** Live required checks this file would remove (context + integration). */
export function droppedChecks(live, wanted) {
  const key = (c) => `${c.context}\u0000${c.integration_id ?? ''}`;
  const keep = new Set(wanted.map(key));
  return (live ?? []).filter((c) => !keep.has(key(c)));
}
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;


const api = async (path, init = {}) => {
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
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

/** Rules are additive: stage 2 is stage 1 plus the pull-request gate. */
function rules() {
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
  ];
}

const payload = {
  name: NAME,
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
  rules: rules(),
};

const explain = (status, body) => {
  const msg = body?.message || '';
  if (/Upgrade to GitHub Pro/i.test(msg)) {
    console.error('\n  BLOCKED BY PLAN: rulesets need GitHub Pro on a private repo.');
    console.error('  github.com/settings/billing -> Upgrade -> Pro ($4/month), then re-run.\n');
  } else if (status === 403) {
    console.error('\n  BLOCKED BY TOKEN PERMISSION: this token can push code but not change');
    console.error('  protection rules. Add "Administration: Read and write" to the fine-grained');
    console.error('  PAT at github.com/settings/tokens, then re-run.\n');
  } else {
    console.error(`\n  HTTP ${status}: ${msg || JSON.stringify(body)}\n`);
  }
};

const run = async () => {
  if (!token) {
    console.error('No token. Authenticate gh or provide a short-lived repository administration token without writing it to an env file.');
    process.exit(1);
  }
  if (stage !== 1 && stage !== 2) {
    console.error('--stage must be 1 or 2. See the header for what each one does.');
    process.exit(1);
  }
  console.log(`Ruleset "${NAME}" on ${OWNER}/${REPO}, stage ${stage}:`);
  for (const r of payload.rules) console.log(`  - ${r.type}`);
  if (stage === 2) console.log(`  required checks: ${REQUIRED_CHECKS.map((c) => c.context).join(', ')}`);
  if (dryRun) {
    console.log('\n--dry-run: nothing sent.\n');
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const list = await api('/rulesets');
  if (!Array.isArray(list.body)) {
    explain(list.status, list.body);
    process.exit(1);
  }

  const existing = list.body.find((r) => r.name === NAME);
  if (existing) {
    const live = await api(`/rulesets/${existing.id}`);
    const liveChecks =
      (live.body?.rules ?? []).find((r) => r.type === 'required_status_checks')?.parameters
        ?.required_status_checks ?? [];
    const dropped = droppedChecks(liveChecks, stage === 2 ? REQUIRED_CHECKS : []).filter(
      (c) => !allowDrop.has(c.context)
    );
    if (dropped.length > 0) {
      console.error('\n  REFUSED: this update would remove live required checks this file does not list:');
      for (const c of dropped) console.error(`    - ${c.context}${c.integration_id ? ` (integration ${c.integration_id})` : ''}`);
      console.error('  Add them to REQUIRED_CHECKS, or name each one you mean to remove with --allow-drop="<context>".\n');
      process.exit(1);
    }
  }
  const res = existing
    ? await api(`/rulesets/${existing.id}`, { method: 'PUT', body: JSON.stringify(payload) })
    : await api('/rulesets', { method: 'POST', body: JSON.stringify(payload) });

  if (res.status >= 200 && res.status < 300) {
    console.log(`\n  ${existing ? 'Updated' : 'Created'} ruleset id ${res.body.id}. main is protected.\n`);
    return;
  }
  explain(res.status, res.body);
  process.exit(1);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
}

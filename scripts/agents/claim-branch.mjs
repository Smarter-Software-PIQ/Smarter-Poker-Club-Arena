#!/usr/bin/env node
/**
 * Claim a branch (and the feature on it) before you work on it, so two agent
 * sessions do not race on the same branch or build the same feature twice.
 * Rules and examples: docs/BRANCH-CLAIMS.md.
 *
 *   claim   --branch B --feature "F" [--holder H] [--hours 4] [--pr N] [--note T]
 *   release --branch B [--holder H]
 *   check   --branch B [--holder H]        exit 0 free or yours, 3 claimed by another
 *   list                                   live claims
 *
 * --holder defaults to AGENT_CLAIM_HOLDER. --remote defaults to origin.
 * Exit codes: 0 done, 2 usage, 3 refused (claimed by another), 4 store unreadable.
 */
import {
  decideClaim,
  decideRelease,
  isLive,
  pushWarning,
  readStore,
  writeStore,
} from './branch-claims-lib.mjs';

function parse(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    if (key === 'warn-only') opts.warnOnly = true;
    else opts[key] = rest[++i];
  }
  return opts;
}

const opts = parse(process.argv.slice(2));
const remote = opts.remote ?? 'origin';
const holder = opts.holder ?? process.env.AGENT_CLAIM_HOLDER ?? '';
const cwd = process.cwd();
const say = (s) => console.log(`[claim-branch] ${s}`);
const describe = (c) =>
  `${c.holder} holds ${c.branch} for "${c.feature}" until ${c.expiresAt}${c.pr ? ` (PR ${c.pr})` : ''}`;

function load() {
  try {
    return readStore(cwd, remote, { timeout: opts.warnOnly ? 15_000 : 30_000 });
  } catch (e) {
    say(`could not read the claim store: ${e.message}`);
    process.exit(opts.warnOnly ? 0 : 4);
  }
}

function mutate(decide, messageFor) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const { tip, claims } = load();
    const d = decide(claims);
    if (d.action === 'refuse') {
      say(
        `REFUSED (${d.reason}): ${describe(d.conflict)}. Do not start a second copy of this work; coordinate through that PR, or pick another branch or feature.`
      );
      process.exit(3);
    }
    if (d.action === 'none') {
      say(`${opts.branch} has no claim`);
      return;
    }
    const r = writeStore(
      cwd,
      remote,
      tip,
      opts.branch,
      d.action === 'release' ? null : d.claim,
      messageFor(d)
    );
    if (r.ok) {
      if (d.action === 'release') say(`released ${opts.branch}`);
      else
        say(
          `${d.action}: ${describe(d.claim)}${d.claim.previous ? ` (took over from ${d.claim.previous.holder}, expired ${d.claim.previous.expiresAt})` : ''}`
        );
      return;
    }
    say(`the store moved while claiming (attempt ${attempt}); deciding again`);
  }
  say('the store kept moving; try again');
  process.exit(4);
}

switch (opts.cmd) {
  case 'claim': {
    if (!opts.branch || !opts.feature || !holder) {
      say('claim needs --branch, --feature and --holder (or AGENT_CLAIM_HOLDER)');
      process.exit(2);
    }
    mutate(
      (claims) =>
        decideClaim(claims, {
          branch: opts.branch,
          feature: opts.feature,
          holder,
          hours: opts.hours,
          pr: opts.pr,
          note: opts.note,
        }),
      (d) => `${d.action} ${opts.branch}: ${opts.feature} (${holder})`
    );
    break;
  }
  case 'release': {
    if (!opts.branch || !holder) {
      say('release needs --branch and --holder (or AGENT_CLAIM_HOLDER)');
      process.exit(2);
    }
    mutate(
      (claims) => decideRelease(claims, { branch: opts.branch, holder }),
      () => `release ${opts.branch} (${holder})`
    );
    break;
  }
  case 'check': {
    if (!opts.branch) {
      say('check needs --branch');
      process.exit(2);
    }
    const { claims } = load();
    const w = pushWarning(claims, { branch: opts.branch, holder });
    if (w) {
      say(`WARNING: ${w}`);
      process.exit(opts.warnOnly ? 0 : 3);
    }
    break;
  }
  case 'list': {
    const now = new Date();
    const live = load().claims.filter((c) => isLive(c, now));
    if (!live.length) say('no live claims');
    for (const c of live.sort((a, b) => a.branch.localeCompare(b.branch))) say(describe(c));
    break;
  }
  default:
    say('usage: claim-branch.mjs claim|release|check|list --branch B --feature F [--holder H]');
    process.exit(2);
}

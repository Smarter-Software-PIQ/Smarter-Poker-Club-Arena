#!/usr/bin/env node
import { gitEnvironmentForCwd } from './classify-ci-changes.mjs';
import { publisherJobKey } from './publisher-job-identity.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  conservativeClientInput,
  separateComponentPath,
  qualifiesRuntimeInputs,
} from './client-runtime-inputs.mjs';
import { verifyFontInputs } from './client-runtime-font-inputs.mjs';
import { readPublisherArtifactSha } from './production-e2e-provenance.mjs';

const SHA = /^[0-9a-f]{40}$/;
const ID = /^[1-9][0-9]*$/;
const ORIGINS = ['https://ca-static.smarter.poker', 'https://smarter.poker/hub/club-arena'];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const gh = (...args) =>
  execFileSync('gh', args, { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }).toString();
const json = (value) => JSON.parse(value);
const validPath = (path) =>
  path &&
  !path.startsWith('/') &&
  !path.includes('\\') &&
  !path.split('/').some((part) => !part || part === '.' || part === '..');

export function compareClientBacklog(base, target, cwd = process.cwd()) {
  if (!SHA.test(base) || !SHA.test(target))
    throw new Error('Client comparison requires full SHAs.');
  const run = (...args) =>
    execFileSync('git', ['-C', cwd, ...args], {
      env: gitEnvironmentForCwd(),
      maxBuffer: 32 * 1024 * 1024,
    });
  run('cat-file', '-e', `${base}^{commit}`);
  run('cat-file', '-e', `${target}^{commit}`);
  run('merge-base', '--is-ancestor', base, target);
  const bytes = run('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, target);
  if (!bytes.equals(Buffer.from(bytes.toString('utf8'), 'utf8')))
    throw new Error('Git paths are not UTF-8.');
  if (bytes.length && bytes.at(-1) !== 0) throw new Error('Git path evidence is truncated.');
  const parts = bytes.toString('utf8').split('\0');
  parts.pop();
  if (parts.length % 2) throw new Error('Git raw comparison is incomplete.');
  const paths = [];
  for (let i = 0; i < parts.length; i += 2) {
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]{40} [0-9a-f]{40} [AMD]$/.exec(parts[i]);
    const path = parts[i + 1];
    if (!match || !validPath(path) || paths.includes(path))
      throw new Error('Invalid or duplicate Git path.');
    if (![match[1], match[2]].every((mode) => ['000000', '100644', '100755'].includes(mode))) {
      throw new Error('Symlink, submodule or unsupported path mode.');
    }
    paths.push(path);
  }
  return { paths };
}

export function verifyImmutableBundle(directory, manifest) {
  const records = String(manifest).split('\n');
  if (records.pop() !== '' || !records.length)
    throw new Error('The release manifest is empty or incomplete.');
  const files = new Map();
  for (const record of records) {
    const entry = /^([0-9a-f]{64})  \.\/(.+)$/.exec(record);
    if (
      !entry ||
      !validPath(entry[2]) ||
      entry[2] === '.release-manifest.sha256' ||
      files.has(entry[2])
    ) {
      throw new Error('The release manifest contains an invalid or duplicate path.');
    }
    files.set(entry[2], entry[1]);
  }
  const actual = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = resolve(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error('A release artifact contains a symlink.');
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) actual.push(relative(directory, path));
      else throw new Error('A release artifact contains a non-regular file.');
    }
  };
  walk(directory);
  const expected = [...files.keys(), '.release-manifest.sha256'].sort();
  if (JSON.stringify(actual.sort()) !== JSON.stringify(expected))
    throw new Error('The release manifest does not cover the complete artifact.');
  for (const [path, expectedHash] of files) {
    if (hash(readFileSync(resolve(directory, path))) !== expectedHash)
      throw new Error(`Release byte mismatch: ${path}`);
  }
  return hash(manifest);
}

export function readRetentionReceipt(raw, runId, triggerSha, repositoryId) {
  const receipt = typeof raw === 'string' ? json(raw) : raw;
  if (
    !receipt ||
    receipt.schema !== 1 ||
    receipt.kind !== 'retained-client-runtime' ||
    !SHA.test(receipt.runtimeSha) ||
    !SHA.test(receipt.verificationSha) ||
    !ID.test(String(runId)) ||
    !SHA.test(triggerSha) ||
    !ID.test(String(repositoryId)) ||
    receipt.sourceRunId !== String(runId) ||
    receipt.sourceTriggerSha !== triggerSha ||
    receipt.repositoryId !== String(repositoryId) ||
    !ID.test(receipt.originalPublisherRunId) ||
    !Number.isSafeInteger(receipt.originalArtifactId) ||
    receipt.originalArtifactId <= 0 ||
    !receipt.inputs ||
    receipt.inputs.sourceSha !== receipt.runtimeSha ||
    receipt.inputs.complete !== true ||
    !/^[0-9a-f]{64}$/.test(receipt.buildInfoSHA256) ||
    !/^[0-9a-f]{64}$/.test(receipt.manifestSHA256) ||
    !Array.isArray(receipt.paths) ||
    receipt.paths.some((path) => !validPath(path)) ||
    new Set(receipt.paths).size !== receipt.paths.length
  ) {
    throw new Error('Retained runtime receipt does not bind this exact protected publisher run.');
  }
  return receipt;
}

export function receiptArtifactId(payload, runId, triggerSha, repositoryId) {
  if (
    !payload ||
    !Array.isArray(payload.artifacts) ||
    payload.total_count !== payload.artifacts.length
  )
    throw new Error('Incomplete retained artifact metadata.');
  const matches = payload.artifacts.filter((entry) => entry.name === 'club-arena-retained-runtime');
  if (matches.length !== 1) throw new Error('Expected one immutable retained runtime receipt.');
  const artifact = matches[0];
  // Reuse the maintained exact run/repository/branch artifact validator without
  // pretending that this separate receipt is a newly built client bundle.
  readPublisherArtifactSha(
    JSON.stringify({
      total_count: 1,
      artifacts: [{ ...artifact, name: `club-arena-dist-${triggerSha}` }],
    }),
    String(runId),
    triggerSha,
    String(repositoryId)
  );
  return artifact.id;
}

async function readOrigin(path) {
  return Promise.all(
    ORIGINS.map(async (origin) => {
      const response = await fetch(
        `${origin}/${path}?runtime-retention=${process.env.GITHUB_RUN_ID || Date.now()}`,
        {
          headers: { 'Cache-Control': 'no-cache' },
          signal: AbortSignal.timeout(20000),
          redirect: 'error',
        }
      );
      if (!response.ok) throw new Error(`Origin evidence HTTP ${response.status}.`);
      return Buffer.from(await response.arrayBuffer());
    })
  );
}

async function requireCurrentReceipt(receipt) {
  const comparison = compareClientBacklog(receipt.runtimeSha, receipt.verificationSha);
  if (
    !qualifiesRuntimeInputs(
      receipt.inputs,
      receipt.runtimeSha,
      receipt.verificationSha,
      comparison.paths
    ) ||
    JSON.stringify(comparison.paths) !== JSON.stringify(receipt.paths)
  )
    throw new Error('The complete client backlog differs from its receipt.');
  git('merge-base', '--is-ancestor', receipt.verificationSha, 'origin/main');
  const [info, manifests] = await Promise.all([
    readOrigin('build-info.json'),
    readOrigin('.release-manifest.sha256'),
  ]);
  assertReceiptOrigins(receipt, info, manifests);
}

/* AN ORIGIN THAT MOVED NAMES WHAT MOVED (2026-11-24).
   Run 45334000482 refused with "The actual origin no longer matches the
   retained runtime." and nothing else: not which origin, not which field, not
   what it serves now. It had admitted d749a61e before the production lock and
   found 74d10c32 after another publisher committed it. The error now carries
   every differing field per origin and the runtime and run the origin serves,
   and is typed so the caller can tell a moved origin from a broken receipt. */
export class RetainedOriginMovedError extends Error {
  constructor(message, observed) {
    super(message);
    this.name = 'RetainedOriginMovedError';
    this.observed = observed;
  }
}

export function assertReceiptOrigins(receipt, info, manifests) {
  if (
    !Array.isArray(info) ||
    info.length !== 2 ||
    !Array.isArray(manifests) ||
    manifests.length !== 2
  )
    throw new Error('Both actual origins are required.');
  const moved = [];
  const observed = [];
  for (let i = 0; i < 2; i++) {
    let value;
    try {
      value = json(info[i]);
    } catch {
      value = {};
    }
    observed.push({ origin: ORIGINS[i], caSha: value.ca_sha ?? null, runId: value.run_id ?? null });
    const differences = [];
    if (value.ca_sha !== receipt.runtimeSha)
      differences.push(`ca_sha ${receipt.runtimeSha} -> ${value.ca_sha ?? 'absent'}`);
    if (String(value.run_id) !== receipt.originalPublisherRunId)
      differences.push(`run_id ${receipt.originalPublisherRunId} -> ${value.run_id ?? 'absent'}`);
    if (value.built_by !== 'publish-club-arena.yml')
      differences.push(`built_by publish-club-arena.yml -> ${value.built_by ?? 'absent'}`);
    if (hash(info[i]) !== receipt.buildInfoSHA256) differences.push('build-info.json bytes');
    if (hash(manifests[i]) !== receipt.manifestSHA256) differences.push('release manifest bytes');
    if (differences.length) moved.push(`${ORIGINS[i]}: ${differences.join(', ')}`);
  }
  if (moved.length)
    throw new RetainedOriginMovedError(
      `The actual origin no longer serves retained runtime ${receipt.runtimeSha} ` +
        `(publisher run ${receipt.originalPublisherRunId}). ${moved.join('; ')}.`,
      observed
    );
}

/* A RETAINED RUNTIME REPLACED BY A NEWER PUBLISH IS NOT A FAILED CERTIFICATE
   (2026-11-26). Club Create Certification runs 45758383418, 45770507484,
   45774223349 and 45892509266 certified a publisher run that RETAINED an
   earlier runtime. Before the exact-revision wait could apply its supersede
   rule, `receive` (Resolve step) or `harness` (wait step) re-read both origins,
   found that a later publish had replaced the retained runtime on BOTH with a
   protected-main descendant (8db042af -> a5e97180, abf538c6 -> 14bd55d8,
   73243beb -> cc88b0de, 2238a163 -> ffbc3e3d), and exited 1. Nothing was wrong
   with club creation; the newer publish's own run is the certificate. When
   both origins agree on one revision that descends from the receipt's runtime
   AND its verification source and is on protected main, this returns it so a
   caller that opted in can stand down; anything else (one origin moved, the
   origins disagree, an unrelated or off-main revision, any other receipt
   failure) returns null and still fails. */
/* ... AND THE NEWER PUBLISH NEED NOT CONTAIN THE SOURCE (2027-01-02). Run
   53275397811 certified a8b4cf8d, a change with nothing for the client in it,
   which had therefore retained 939a4953. Publish 53274567336 had chosen its
   commit, 75cabd32, six minutes before a8b4cf8d was merged, and landed
   meanwhile: newer than the app under test, without a commit the app does not
   carry anyway. A certificate looks at the app, and that publish has its own, so
   a CERTIFICATE passes sourceRequired: false. finalizeRetention still requires
   the source: it must record the runtime its own commit ends on. */
export function retainedRuntimeSupersededBy(
  error,
  receipt,
  isMainDescendant,
  { sourceRequired = true } = {}
) {
  if (!(error instanceof RetainedOriginMovedError)) return null;
  const observed = error.observed;
  if (!Array.isArray(observed) || observed.length !== 2) return null;
  const [first, second] = observed.map((entry) => entry?.caSha);
  if (typeof first !== 'string' || !SHA.test(first) || first !== second) return null;
  if (first === receipt.runtimeSha) return null;
  if (!isMainDescendant(receipt.runtimeSha, first)) return null;
  if (sourceRequired && !isMainDescendant(receipt.verificationSha, first)) return null;
  return first;
}

/* AN ORIGIN CAUGHT MID-MOVE IS RE-READ, NOT REFUSED (2026-11-27).
   A publish replaces the two origins one after the other. A read that lands
   between them sees one origin still on the retained runtime and the other on
   a newer revision; retainedRuntimeSupersededBy then sees disagreeing origins
   and returns null, so the run fails although waiting would settle it either
   way: back to the retained runtime (the receipt passes) or onto one newer
   revision (the supersede rule decides). This names exactly that shape: one
   origin on the retained runtime, the other on a different full revision.
   An unreadable origin, a moved build-info on the retained revision, or both
   origins moved is NOT mid-move and keeps its own verdict. */
export function retainedOriginMidMove(error, receipt) {
  if (!(error instanceof RetainedOriginMovedError)) return false;
  const observed = error.observed;
  if (!Array.isArray(observed) || observed.length !== 2) return false;
  const shas = observed.map((entry) => entry?.caSha);
  const onRetained = shas.filter((sha) => sha === receipt.runtimeSha).length;
  const elsewhere = shas.filter(
    (sha) => typeof sha === 'string' && SHA.test(sha) && sha !== receipt.runtimeSha
  ).length;
  return onRetained === 1 && elsewhere === 1;
}

export const MID_MOVE_REREAD_MS = 15_000;
export const MID_MOVE_REREADS = 12; // 3 minutes, well inside the 60-minute job

/** Runs check(receipt); while it fails mid-move it re-reads, then returns or throws the settled verdict. */
export async function settleRetainedOrigins(
  receipt,
  {
    check,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    rereads = MID_MOVE_REREADS,
    delayMs = MID_MOVE_REREAD_MS,
    log = () => {},
  }
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await check(receipt);
    } catch (error) {
      if (attempt >= rereads || !retainedOriginMidMove(error, receipt)) throw error;
      log(`Origins mid-move (read ${attempt + 1}); re-reading in ${delayMs / 1000} s. ${error.message}`);
      await sleep(delayMs);
    }
  }
}

function gitIsMainDescendant(ancestor, descendant) {
  try {
    git('fetch', '--no-tags', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  } catch {
    // A stale origin/main can only refuse the stand-down, never grant it.
  }
  try {
    git('cat-file', '-e', `${descendant}^{commit}`);
    git('merge-base', '--is-ancestor', ancestor, descendant);
    git('merge-base', '--is-ancestor', descendant, 'refs/remotes/origin/main');
    return true;
  } catch {
    return false;
  }
}

// Opt-in (RETAINED_RUNTIME_SUPERSEDE=stand-down): Club Create Certification and
// the Post-Deploy gate stand down; every other caller keeps the strict refusal.
async function requireCurrentOrSuperseded(receipt) {
  const standDown = process.env.RETAINED_RUNTIME_SUPERSEDE === 'stand-down';
  try {
    // Only the opt-in caller waits out a mid-move read; strict callers refuse at once.
    if (standDown)
      await settleRetainedOrigins(receipt, { check: requireCurrentReceipt, log: (line) => console.log(line) });
    else await requireCurrentReceipt(receipt);
    return null;
  } catch (error) {
    if (!standDown) throw error;
    const by = retainedRuntimeSupersededBy(error, receipt, gitIsMainDescendant, {
      sourceRequired: false,
    });
    if (!by) throw error;
    appendFileSync(process.env.GITHUB_OUTPUT, `superseded=true\nsuperseded_by=${by}\n`);
    const line =
      `NON-VERDICT: retained runtime ${receipt.runtimeSha} (publisher run ` +
      `${receipt.originalPublisherRunId}) was replaced on both public endpoints by its main ` +
      `descendant ${by} before it could be certified; that publish's own run is the certificate.`;
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
    console.log(line);
    return by;
  }
}

/* A SAVED RELEASE IS PROVED BY ITS SAVED BYTES (2026-12-30).
   A full browser run keeps the release it started on (pinned-client-release.mjs),
   but this proof still asked the public address. Shard 3 of run 52905285445 got
   its machine after the next publish, held the right release, and was refused.
   The receipt names the exact build-info bytes, so the saved copy proves itself;
   production only has to have moved forward on main, both origins together. A
   rollback, an unrelated revision or another copy is still refused. */
export function savedReleaseProves(error, receipt, stamp, isMainDescendant) {
  if (!(error instanceof RetainedOriginMovedError)) return null;
  if (typeof stamp !== 'string' || hash(stamp) !== receipt.buildInfoSHA256) return null;
  const shas = (error.observed ?? []).map((entry) => entry?.caSha);
  const [now] = shas;
  if (shas.length !== 2 || shas[1] !== now || !SHA.test(now ?? '')) return null;
  return now !== receipt.runtimeSha && isMainDescendant(receipt.runtimeSha, now) ? now : null;
}

async function requireCurrentOrSaved(receipt, saved) {
  try {
    await settleRetainedOrigins(receipt, {
      check: requireCurrentReceipt,
      log: (line) => console.log(line),
    });
  } catch (error) {
    const stamp = readFileSync(resolve(saved, 'build-info.json'), 'utf8');
    const now = savedReleaseProves(error, receipt, stamp, gitIsMainDescendant);
    if (!now) throw error;
    console.log(`Production moved forward to ${now}; this run stays on its saved ${receipt.runtimeSha}.`);
  }
}

/* A MOVED ORIGIN IS RE-ADMITTED, NOT REFUSED (2026-11-24).
   Admission reads the origin BEFORE this run takes the production lock;
   finalize reads it again INSIDE the lock. Any publish that commits in
   between (publishers run every 20-30 minutes) moved the origin, and the
   retention refused although its target qualifies against the runtime the
   origin now serves: 45334000482 retained d749a61e for bf6fb356, the origin
   moved to 74d10c32 (an ancestor of bf6fb356 differing by two docs files), and
   the run failed instead of retaining 74d10c32. Finalize now re-runs the SAME
   admission against the current origin, inside the lock, and records that
   receipt. Every admission rule still applies; anything that fails
   re-admission still fails, with both reasons.

   A NEWER PUBLISH THAT ALREADY CARRIES THIS COMMIT IS NOT A FAILURE (2026-12-25).
   51899837026 retained cbd7a450 for 23530580 while 51899874719 published
   e04be4d5, a later commit of main that contains 23530580. There was nothing
   left to retain, the run failed, and a critical alert went out. When both
   origins agree on one main descendant of the runtime and of the source, this
   returns { supersededBy } and the run ends with nothing to do. */
export async function finalizeRetention(
  receipt,
  { requireCurrent, readmit, supersededBy = () => null, log = () => {} }
) {
  try {
    await requireCurrent(receipt);
    return receipt;
  } catch (error) {
    if (!(error instanceof RetainedOriginMovedError)) throw error;
    let fresh;
    try {
      fresh = await readmit(receipt.verificationSha);
    } catch (refusal) {
      const by = supersededBy(error, receipt);
      if (by) return { supersededBy: by };
      throw new Error(
        `${error.message} Re-admission of ${receipt.verificationSha} against the runtime the ` +
          `origin now serves was refused: ${refusal.message}`
      );
    }
    if (!fresh || fresh.verificationSha !== receipt.verificationSha)
      throw new Error(`${error.message} Re-admission returned no receipt for this source.`);
    log(
      `Origin moved from ${receipt.runtimeSha} (run ${receipt.originalPublisherRunId}) to ` +
        `${fresh.runtimeSha} (run ${fresh.originalPublisherRunId}) while this run waited for the ` +
        `production lock; re-admitted ${fresh.verificationSha} against the runtime it now serves.`
    );
    return fresh;
  }
}

// The live bundle must be attributable to the same protected workflow,
// selected artifact and successful origin verification in both decisions.
class PublisherFinishing extends Error {}

export function requireCompletedPublisher(originalRun, repositoryId) {
  if (
    originalRun.path !== '.github/workflows/publish-club-arena.yml' ||
    originalRun.head_branch !== 'main' ||
    !['push', 'repository_dispatch'].includes(originalRun.event) ||
    String(originalRun.repository?.id) !== repositoryId
  )
    throw new Error('The original build is not a protected publisher run.');
  if (originalRun.status === 'in_progress')
    throw new PublisherFinishing('The protected publisher is still running.');
  if (originalRun.status !== 'completed') throw new Error('The publisher has no final status.');
}

function provePublisher(baseline) {
  const repo = process.env.GITHUB_REPOSITORY;
  const originalRunId = String(baseline.run_id);
  const originalRun = json(gh('api', `repos/${repo}/actions/runs/${originalRunId}`));
  requireCompletedPublisher(originalRun, process.env.GITHUB_REPOSITORY_ID);
  const metadata = gh('api', `repos/${repo}/actions/runs/${originalRunId}/artifacts?per_page=100`);
  if (
    readPublisherArtifactSha(
      metadata,
      originalRunId,
      originalRun.head_sha,
      process.env.GITHUB_REPOSITORY_ID
    ) !== baseline.ca_sha
  )
    throw new Error('The original publisher selected another bundle.');
  const artifact = json(metadata).artifacts.find(
    (entry) => entry.name === `club-arena-dist-${baseline.ca_sha}`
  );
  const jobs = json(
    gh('api', `repos/${repo}/actions/runs/${originalRunId}/jobs?filter=latest&per_page=100`)
  );
  if (!Array.isArray(jobs.jobs) || jobs.total_count !== jobs.jobs.length)
    throw new Error('Original publisher job evidence is incomplete.');
  const origins = jobs.jobs.filter((entry) => publisherJobKey(entry.name) === 'publish-to-origin');
  if (
    origins.length !== 1 ||
    origins[0].status !== 'completed' ||
    origins[0].conclusion !== 'success' ||
    origins[0].steps?.filter(
      (entry) =>
        entry.name === 'Verify the origin serves this bundle' &&
        entry.status === 'completed' &&
        entry.conclusion === 'success'
    ).length !== 1
  )
    throw new Error('Original publisher did not prove the origin.');
  return { repo, originalRunId, artifact };
}

// A browser run may wait behind a newer upload. Never certify that upload
// against the old target. Only its own post-deploy run can verify it.
export async function replacedPublication(
  selected,
  sourceRun,
  {
    read = readOrigin,
    descendant = gitIsMainDescendant,
    prove = provePublisher,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}
) {
  try {
    if (!SHA.test(selected) || !ID.test(sourceRun)) return null;
    const info = await read('build-info.json');
    if (info.length !== 2 || !info[0].equals(info[1])) return null;
    const live = json(info[0]);
    if (
      typeof live.ca_sha !== 'string' ||
      !SHA.test(live.ca_sha) ||
      live.ca_sha === selected ||
      live.built_by !== 'publish-club-arena.yml' ||
      !ID.test(String(live.run_id)) ||
      String(live.run_id) === sourceRun ||
      !descendant(selected, live.ca_sha)
    ) return null;
    try {
      await prove(live);
    } catch (error) {
      if (!(error instanceof PublisherFinishing)) throw error;
      // 52722259382 sampled both origins one second before 52732417677
      // completed. Read once more without dispatching or modifying either run.
      console.log('The replacement publisher is running. Confirming its evidence once in 30s.');
      await sleep(30_000);
      await prove(live);
      const confirmed = await read('build-info.json');
      if (
        confirmed.length !== 2 ||
        !confirmed.every((bytes) => bytes.equals(info[0])) ||
        !descendant(selected, live.ca_sha)
      ) return null;
    }
    return live.ca_sha;
  } catch {
    console.log('Replacement unproved. Keeping the full production checks.');
    return null;
  }
}

async function admit(target) {
  if (process.env.GITHUB_EVENT_NAME === 'repository_dispatch')
    throw new Error('Exact-SHA repair/configuration events require normal publication.');
  if (!SHA.test(target) || git('rev-parse', 'HEAD').toString().trim() !== target)
    throw new Error('Admission checkout differs from current protected target.');
  git('merge-base', '--is-ancestor', target, 'origin/main');
  const info = await readOrigin('build-info.json');
  if (!info[0].equals(info[1])) throw new Error('The two actual origins disagree.');
  const baseline = json(info[0]);
  if (
    !SHA.test(baseline.ca_sha) ||
    !ID.test(String(baseline.run_id)) ||
    baseline.built_by !== 'publish-club-arena.yml'
  )
    throw new Error('No exact original publisher provenance.');
  const comparison = compareClientBacklog(baseline.ca_sha, target);
  if (
    comparison.paths.some((path) => conservativeClientInput(path) || !separateComponentPath(path))
  )
    throw new Error(
      'The complete backlog contains a conservative runtime/build input or unknown component.'
    );
  const { repo, originalRunId, artifact } = provePublisher(baseline);
  const dir = mkdtempSync(
    resolve(process.env.RUNNER_TEMP || process.env.TMPDIR || '.', 'client-runtime-')
  );
  try {
    gh('run', 'download', originalRunId, '--repo', repo, '--name', artifact.name, '--dir', dir);
    const manifest = readFileSync(resolve(dir, '.release-manifest.sha256'));
    const manifestSHA256 = verifyImmutableBundle(dir, manifest);
    const inputs = json(readFileSync(resolve(dir, 'client-runtime-inputs.json')));
    if (!qualifiesRuntimeInputs(inputs, baseline.ca_sha, target, comparison.paths))
      throw new Error('The complete backlog changes client build inputs or an unclassified path.');
    if (!readFileSync(resolve(dir, 'build-info.json')).equals(info[0]))
      throw new Error('The real bundle build-info differs from both origins.');
    if (
      JSON.stringify(inputs.fontInputs) !==
      JSON.stringify(json(readFileSync(resolve(dir, 'client-runtime-font-inputs.json'))))
    )
      throw new Error('External font inventory differs from the original sealed receipt.');
    await verifyFontInputs(inputs.fontInputs);
    const provenance = json(readFileSync(resolve(dir, 'ca-provenance.json')));
    if (
      provenance.schema !== 1 ||
      provenance.commit !== baseline.ca_sha ||
      provenance.builtBy !== 'github-actions' ||
      provenance.dirty !== false ||
      provenance.historyComplete !== true ||
      provenance.validationOnly === true ||
      provenance.ciRun !== `https://github.com/${repo}/actions/runs/${originalRunId}`
    )
      throw new Error('Original immutable bytes are not a clean production build.');
    const receipt = {
      schema: 1,
      kind: 'retained-client-runtime',
      runtimeSha: baseline.ca_sha,
      verificationSha: target,
      sourceRunId: process.env.GITHUB_RUN_ID,
      sourceTriggerSha: process.env.GITHUB_SHA,
      repositoryId: process.env.GITHUB_REPOSITORY_ID,
      originalPublisherRunId: originalRunId,
      originalArtifactId: artifact.id,
      manifestSHA256,
      buildInfoSHA256: hash(info[0]),
      inputs,
      paths: comparison.paths,
    };
    readRetentionReceipt(
      receipt,
      process.env.GITHUB_RUN_ID,
      process.env.GITHUB_SHA,
      process.env.GITHUB_REPOSITORY_ID
    );
    await requireCurrentReceipt(receipt);
    return receipt;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function publicationDecision(admission) {
  try {
    const receipt = await admission();
    if (!receipt) throw new Error('Missing retention admission evidence.');
    return { publish: false, receipt };
  } catch (error) {
    return { publish: true, reason: error.message };
  }
}

export function focusedRetentionPublisher(payload, target, repositoryId) {
  if (!SHA.test(target) || !ID.test(String(repositoryId)) || !Array.isArray(payload?.workflow_runs))
    throw new Error('Focused retention publisher metadata is unreadable.');
  const runs = payload.workflow_runs
    .filter(
      (run) => run.head_sha === target && run.path === '.github/workflows/publish-club-arena.yml'
    )
    .sort((a, b) => b.id - a.id);
  const run = runs[0];
  if (
    !run ||
    !ID.test(String(run.id)) ||
    run.head_branch !== 'main' ||
    !['push', 'repository_dispatch'].includes(run.event) ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    String(run.repository?.id) !== String(repositoryId)
  )
    throw new Error('No successful exact protected publisher for focused verification.');
  return String(run.id);
}

async function focusedHarness(live, target) {
  if (!SHA.test(live) || !SHA.test(target) || git('rev-parse', 'HEAD').toString().trim() !== target)
    throw new Error('Focused verification checkout or runtime is malformed.');
  const repo = process.env.GITHUB_REPOSITORY;
  const repositoryId = process.env.GITHUB_REPOSITORY_ID;
  const runs = json(
    gh(
      'api',
      `repos/${repo}/actions/workflows/publish-club-arena.yml/runs?head_sha=${target}&per_page=20`
    )
  );
  const runId = focusedRetentionPublisher(runs, target, repositoryId);
  const metadata = json(gh('api', `repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`));
  receiptArtifactId(metadata, runId, target, repositoryId);
  const directory = mkdtempSync(
    resolve(process.env.RUNNER_TEMP || process.env.TMPDIR || '.', 'cash-observation-retention-')
  );
  try {
    gh(
      'run',
      'download',
      runId,
      '--repo',
      repo,
      '--name',
      'club-arena-retained-runtime',
      '--dir',
      directory
    );
    const receipt = readRetentionReceipt(
      readFileSync(resolve(directory, 'retained-runtime.json'), 'utf8'),
      runId,
      target,
      repositoryId
    );
    if (receipt.runtimeSha !== live || receipt.verificationSha !== target)
      throw new Error('Focused verification does not match the retained published runtime.');
    await requireCurrentReceipt(receipt);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'replaced') {
    const by = await replacedPublication(args[0], args[1]);
    if (by) {
      appendFileSync(process.env.GITHUB_OUTPUT, `superseded=true\nsuperseded_by=${by}\n`);
      const line = `NON-VERDICT: both endpoints replaced ${args[0]} with verified main descendant ${by}. Its own browser checks remain required.`;
      console.log(line);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
    }
  } else if (command === 'admit') {
    const decision = await publicationDecision(() => admit(args[0]));
    if (!decision.publish) {
      const receipt = decision.receipt;
      writeFileSync('runtime-admission.json', `${JSON.stringify(receipt, null, 2)}\n`);
      appendFileSync(process.env.GITHUB_OUTPUT, 'publish=false\n');
      console.log(
        `Retaining actual client ${receipt.runtimeSha}; verification source ${receipt.verificationSha}.`
      );
    } else {
      appendFileSync(process.env.GITHUB_OUTPUT, 'publish=true\n');
      console.log(`Normal publication required: ${decision.reason}`);
    }
  } else if (command === 'finalize') {
    const receipt = readRetentionReceipt(
      readFileSync('runtime-admission.json', 'utf8'),
      process.env.GITHUB_RUN_ID,
      process.env.GITHUB_SHA,
      process.env.GITHUB_REPOSITORY_ID
    );
    if (git('rev-parse', 'HEAD').toString().trim() !== receipt.verificationSha)
      throw new Error('Wrong qualification source checkout.');
    const finalReceipt = await finalizeRetention(receipt, {
      requireCurrent: requireCurrentReceipt,
      readmit: admit,
      supersededBy: (error, moved) => retainedRuntimeSupersededBy(error, moved, gitIsMainDescendant),
      log: (line) => console.log(line),
    });
    if (finalReceipt.supersededBy) {
      appendFileSync(process.env.GITHUB_OUTPUT, 'superseded=true\n');
      console.log(
        `Nothing to retain: both origins already serve ${finalReceipt.supersededBy}, a later main ` +
          `commit that contains ${receipt.verificationSha}. That publication's own run is the proof.`
      );
      return;
    }
    writeFileSync(args[0], `${JSON.stringify(finalReceipt, null, 2)}\n`);
  } else if (command === 'receive') {
    const receipt = readRetentionReceipt(readFileSync(args[0], 'utf8'), args[1], args[2], args[3]);
    await requireCurrentOrSuperseded(receipt);
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `sha=${receipt.runtimeSha}\nverification_sha=${receipt.verificationSha}\n`
    );
  } else if (command === 'receipt-artifact') {
    console.log(receiptArtifactId(json(readFileSync(0, 'utf8')), ...args));
  } else if (command === 'focused-harness') {
    await focusedHarness(args[0], args[1]);
  } else if (command === 'harness') {
    if (git('rev-parse', 'HEAD').toString().trim() !== args[1])
      throw new Error('Retained verification source mismatch.');
    const receipt = readRetentionReceipt(readFileSync(args[2], 'utf8'), args[3], args[4], args[5]);
    if (receipt.runtimeSha !== args[0] || receipt.verificationSha !== args[1])
      throw new Error('Retained runtime harness does not match its receipt.');
    const saved = process.env.CA_PINNED_CLIENT_RELEASE;
    if (saved) await requireCurrentOrSaved(receipt, saved);
    else await requireCurrentOrSuperseded(receipt);
  } else throw new Error('Unsupported runtime retention command.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

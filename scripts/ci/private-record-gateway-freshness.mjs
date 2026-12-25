// IS THE LIVE PRIVATE-RECORD GATEWAY BEHIND MAIN? (2026-12-22, issue #13928)
//
// The private-record gateway is published on its own (publish-club-arena,
// component private-record-gateway) and nothing asked whether it was. From
// 2026-11-18 to 2026-12-22 every activation was refused on the host
// ("independent host identity is unqualified") while gateway fixes kept
// merging; the old revision kept serving and no reader was told for five
// weeks.
//
// This is a READ-ONLY reader for production-integrity-audit.yml:
//   - it reads https://ca-static.smarter.poker/private-record/health;
//   - it derives the gateway's source from the gateway build itself: the files
//     `tsc -p server/tsconfig.private-record-gateway.json` compiles (the
//     TypeScript program's own file list, never a hand-kept list) plus what
//     scripts/ci/build-private-record-gateway.sh copies into the artifact
//     (server/package.json, server/package-lock.json) and the two tsconfigs;
//   - it asks git which commits on main touch that source and are not in the
//     live revision.
// Outcomes (CLAUDE.md 10.86 rule 1, three of them, each with its own exit):
//   0 CURRENT  live has every gateway-source change, or the oldest missing one
//              is younger than the grace period;
//   1 BEHIND   a gateway-source change has been on main for more than
//              GRACE_HOURS without reaching the live gateway;
//   3 UNKNOWN  the health could not be read, did not name a revision, or the
//              revision is not a commit this checkout knows.
// It never publishes, dispatches, retries or repairs. The workflow keeps one
// issue current from its verdict; that issue is its only write.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const GRACE_HOURS = 48;
export const HEALTH_URL = 'https://ca-static.smarter.poker/private-record/health';
export const GATEWAY_TSCONFIG = 'server/tsconfig.private-record-gateway.json';
/** Copied into the artifact by scripts/ci/build-private-record-gateway.sh, or shape the compile. */
export const GATEWAY_BUILD_INPUTS = Object.freeze([
  'server/package.json',
  'server/package-lock.json',
  'server/tsconfig.json',
  GATEWAY_TSCONFIG,
]);
export const OUTCOME = Object.freeze({ CURRENT: 0, BEHIND: 1, UNKNOWN: 3 });

/** The repo files the gateway build compiles, from the TypeScript program itself. */
export function gatewaySourceFiles(repoRoot, ts) {
  const configPath = resolve(repoRoot, GATEWAY_TSCONFIG);
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(
          `gateway tsconfig unreadable: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`
        );
      },
    }
  );
  if (!parsed || !parsed.fileNames.length) throw new Error('gateway tsconfig names no root file');
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const root = resolve(repoRoot);
  const compiled = program
    .getSourceFiles()
    .map((file) => resolve(file.fileName))
    .filter((file) => file.startsWith(root + sep) && !file.split(sep).includes('node_modules'))
    .map((file) => relative(root, file).split(sep).join('/'));
  if (!compiled.some((file) => file === 'server/src/privateRecordGateway.ts'))
    throw new Error('gateway entry point is not in the compiled program');
  return [...new Set([...compiled, ...GATEWAY_BUILD_INPUTS])].sort();
}

/** Read the live health. Anything but a gateway naming a full revision is UNKNOWN. */
export async function readGatewayHealth(fetchImpl = fetch, url = HEALTH_URL) {
  try {
    const response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return { ok: false, reason: `health answered HTTP ${response.status}` };
    let body;
    try {
      body = await response.json();
    } catch {
      return { ok: false, reason: 'health did not answer JSON (the route may be serving the SPA)' };
    }
    if (body?.service !== 'private-record-gateway')
      return { ok: false, reason: 'health did not identify the private-record gateway' };
    if (!/^[0-9a-f]{40}$/.test(body.revision ?? ''))
      return { ok: false, reason: 'health did not name a full revision' };
    return { ok: true, revision: body.revision, sourceReady: body.sourceReady === true };
  } catch (error) {
    return { ok: false, reason: `health could not be read (${error?.name ?? 'error'})` };
  }
}

/**
 * Pure verdict. pending: commits on main not in the live revision that touch
 * gateway source, as [{ sha, committedAt (ISO), subject }], or null when that
 * could not be computed.
 */
export function judgeGatewayFreshness({ health, pending, now, graceHours = GRACE_HOURS }) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new Error('judgeGatewayFreshness needs an explicit now');
  if (!health?.ok)
    return {
      outcome: 'UNKNOWN',
      code: OUTCOME.UNKNOWN,
      detail: `COULD NOT TELL: ${health?.reason ?? 'health unread'}`,
    };
  if (!Array.isArray(pending))
    return {
      outcome: 'UNKNOWN',
      code: OUTCOME.UNKNOWN,
      detail: `COULD NOT TELL: live revision ${health.revision.slice(0, 12)} could not be compared with main`,
    };
  if (!pending.length)
    return {
      outcome: 'CURRENT',
      code: OUTCOME.CURRENT,
      detail: `live gateway ${health.revision.slice(0, 12)} carries every gateway-source change on main`,
    };
  const times = pending.map((c) => Date.parse(c.committedAt));
  if (times.some((t) => !Number.isFinite(t)))
    return {
      outcome: 'UNKNOWN',
      code: OUTCOME.UNKNOWN,
      detail: 'COULD NOT TELL: a pending commit has no readable time',
    };
  const oldest = Math.min(...times);
  const ageHours = (nowMs - oldest) / 3600000;
  if (ageHours <= graceHours)
    return {
      outcome: 'CURRENT',
      code: OUTCOME.CURRENT,
      detail: `${pending.length} gateway-source change(s) on main not yet live; oldest ${ageHours.toFixed(1)} h (within ${graceHours} h)`,
    };
  const title = `Private-record gateway is behind main: ${pending.length} gateway-source change(s), oldest ${Math.floor(ageHours)} h`;
  return {
    outcome: 'BEHIND',
    code: OUTCOME.BEHIND,
    title,
    detail: title,
    body: [
      `The live private-record gateway (${HEALTH_URL}) serves \`${health.revision}\`.`,
      '',
      `${pending.length} commit(s) on \`main\` change files the gateway build compiles or packages and are not in that revision; the oldest has waited ${ageHours.toFixed(1)} hours (limit ${graceHours}).`,
      '',
      ...pending
        .slice(0, 30)
        .map((c) => `- \`${c.sha.slice(0, 12)}\` ${c.committedAt} ${c.subject}`),
      ...(pending.length > 30 ? [`- ... and ${pending.length - 30} more`] : []),
      '',
      'Inspect the latest `publish-club-arena` run for component `private-record-gateway` and fix the cause it names; then send that component for current main. This reader never publishes or retries.',
      '',
      'If that run says `originIsThisMachine`, the origin host was replaced (rebuild, image restore, new box) and its machine id changed: follow "Rebinding after the origin host was replaced" in `infra/ca-origin/PRIVATE-RECORD-GATEWAY.md` (component `private-record-inspect`, then `private-record-rebind`).',
      '',
      'Detector: `scripts/ci/private-record-gateway-freshness.mjs` (production-integrity-audit.yml). This issue closes when the live gateway carries every gateway-source change older than the limit.',
    ].join('\n'),
  };
}

/** Commits on mainRef, not in live, touching a gateway file whose bytes differ between them. null when live is unknown here. */
export function pendingGatewayCommits(repoRoot, live, files, mainRef = 'HEAD') {
  const git = (args) =>
    execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
  try {
    git(['cat-file', '-e', `${live}^{commit}`]);
  } catch {
    return null;
  }
  // Content first: the live revision need not be on main (a gateway can be
  // published from a PR head that main later squashed), so a commit counts
  // only for a file whose bytes still differ between live and main.
  const differing = git(['diff', '--name-only', live, mainRef, '--', ...files])
    .split('\n')
    .filter(Boolean);
  if (!differing.length) return [];
  const out = git(['log', '--format=%H%x09%cI%x09%s', `${live}..${mainRef}`, '--', ...differing]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, committedAt, ...subject] = line.split('\t');
      return { sha, committedAt, subject: subject.join('\t') };
    });
}

function loadTypeScript(repoRoot) {
  const candidates = [
    process.env.TYPESCRIPT_MODULE,
    join(repoRoot, 'server', 'package.json'),
    join(repoRoot, 'package.json'),
  ];
  for (const base of candidates.filter(Boolean)) {
    try {
      return base.endsWith('package.json')
        ? createRequire(base)('typescript')
        : createRequire(join(base, 'x.js'))('typescript');
    } catch {}
  }
  return null;
}

export async function main(
  argv,
  { repoRoot = process.cwd(), fetchImpl = fetch, now = new Date(), ts } = {}
) {
  const [bodyFile] = argv;
  const health = await readGatewayHealth(fetchImpl);
  let pending = null;
  if (health.ok) {
    const compiler = ts ?? loadTypeScript(repoRoot);
    if (!compiler) {
      console.log(
        'typescript is not installed: the gateway source cannot be derived from its build'
      );
    } else {
      try {
        const files = gatewaySourceFiles(repoRoot, compiler);
        console.log(
          `gateway source: ${files.length} file(s) from ${GATEWAY_TSCONFIG} and the artifact inputs`
        );
        pending = pendingGatewayCommits(repoRoot, health.revision, files);
      } catch (error) {
        console.log(`gateway source could not be derived: ${error.message}`);
      }
    }
  }
  const verdict = judgeGatewayFreshness({ health, pending, now });
  console.log(`${verdict.outcome}: ${verdict.detail}`);
  if (verdict.title) console.log(`title=${verdict.title}`);
  if (bodyFile && verdict.body) writeFileSync(bodyFile, verdict.body + '\n');
  return verdict.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.log(`COULD NOT TELL: ${error?.message ?? error}`);
      process.exitCode = OUTCOME.UNKNOWN;
    }
  );
}

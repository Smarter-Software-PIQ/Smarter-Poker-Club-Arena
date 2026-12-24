// Runner side of component private-record-rebind (2026-12-22, issue #13928).
//   prepare <output>   admit the dispatch, read the public route, and write the
//                      one module the host runs from standard input
//   verdict <file> <exit code>   read the host's bounded answer and report it
// It holds no credential and never prints the dispatched machine identity.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXIT, HELPER_NAMES, REBIND_COMPONENT } from './private-record-gateway-rebind.mjs';
import { readGatewayHealth } from './private-record-gateway-freshness.mjs';

const MAX_OUTPUT = 8192;
const IDENTITY = "'./private-record-gateway-host-identity.mjs'";

/** Dry run unless the payload carries the JSON literal true; anything else refuses. */
export function admitRebindDispatch(env) {
  if (env.GITHUB_RUN_ATTEMPT !== '1')
    throw new Error('A rebind runs on the first attempt only; send a new dispatch.');
  if (!/^[0-9a-f]{64}$/.test(env.EXPECTED_MACHINE_ID_SHA256 ?? ''))
    throw new Error(
      'client_payload.expected_machine_id_sha256 must be the machineIdSha256 the read-only inspection reported.'
    );
  const flag = env.REBIND_APPLY_JSON ?? 'null';
  if (!['null', 'false', 'true'].includes(flag))
    throw new Error('client_payload.rebind_apply must be the JSON literal true or false.');
  if (!/^[0-9a-f]{40}$/.test(env.REVISION ?? '') || !/^[0-9]+$/.test(env.GITHUB_RUN_ID ?? ''))
    throw new Error('The admitted revision or run identity is missing.');
  return {
    runId: env.GITHUB_RUN_ID,
    sourceRevision: env.REVISION,
    expectedMachineIdSha256: env.EXPECTED_MACHINE_ID_SHA256,
    apply: flag === 'true',
  };
}

/** The four reviewed helper files, exactly as this checkout holds them. */
export function reviewedHelpers(repoRoot) {
  return HELPER_NAMES.map((name) => {
    const bytes = readFileSync(join(repoRoot, 'scripts/ci', name));
    return {
      name,
      base64: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });
}

/** What the read-only inspector compares the installed helpers with. */
export const reviewedHelperHashes = (repoRoot) =>
  Object.fromEntries(reviewedHelpers(repoRoot).map((entry) => [entry.name, entry.sha256]));

export function buildRebindTransport(repoRoot, request) {
  const source = readFileSync(
    join(repoRoot, 'scripts/ci/private-record-gateway-rebind.mjs'),
    'utf8'
  );
  if (source.split(IDENTITY).length !== 2)
    throw new Error('Reviewed rebind import binding changed');
  const identity = readFileSync(
    join(repoRoot, 'scripts/ci/private-record-gateway-host-identity.mjs')
  ).toString('base64');
  return (
    source.replace(IDENTITY, () => JSON.stringify('data:text/javascript;base64,' + identity)) +
    `\nawait runRebindCli(${JSON.stringify(request)});\n`
  );
}

export async function prepare(
  output,
  { env = process.env, repoRoot = process.cwd(), fetchImpl } = {}
) {
  const admitted = admitRebindDispatch(env);
  const health = await readGatewayHealth(fetchImpl);
  if (!health.ok) throw new Error(`The public gateway route is unreadable: ${health.reason}`);
  if (!health.sourceReady) throw new Error('The public gateway route is not source-ready.');
  const request = {
    ...admitted,
    publicRevision: health.revision,
    helpers: reviewedHelpers(repoRoot),
  };
  writeFileSync(output, buildRebindTransport(repoRoot, request), { mode: 0o600, flag: 'wx' });
  console.log(
    `Prepared a ${admitted.apply ? 'REAL' : 'DRY'} rebind against public gateway ${health.revision}.`
  );
}

/** Success needs a well-formed answer AND the exit code that status carries. */
export function judgeRebind(text, exitCode) {
  if (text.length > MAX_OUTPUT) return { ok: false, message: 'Rebind output bound exceeded.' };
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    return {
      ok: false,
      message:
        'The host gave no verdict: SSH, sudo or Node did not run it. The host state is UNKNOWN; run private-record-inspect.',
    };
  }
  if (
    result?.schema !== 1 ||
    result.component !== REBIND_COMPONENT ||
    !Object.hasOwn(EXIT, result.status)
  )
    return { ok: false, message: 'The host answer is not a rebind verdict.' };
  const ok = EXIT[result.status] === 0 && Number(exitCode) === 0;
  return { ok, result, message: `${result.status}${result.error ? `: ${result.error}` : ''}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, file, code] = process.argv.slice(2);
  try {
    if (command === 'prepare') await prepare(resolve(file));
    else if (command === 'verdict') {
      const verdict = judgeRebind(readFileSync(resolve(file), 'utf8'), code);
      if (verdict.result) console.log(JSON.stringify(verdict.result));
      if (process.env.GITHUB_STEP_SUMMARY)
        writeFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          `### Private-record host rebind: ${verdict.message}\n`,
          { flag: 'a' }
        );
      if (!verdict.ok) throw new Error(verdict.message);
      console.log(`::notice::Private-record host rebind: ${verdict.message}`);
    } else throw new Error('use prepare <output> or verdict <file> <exit code>');
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}

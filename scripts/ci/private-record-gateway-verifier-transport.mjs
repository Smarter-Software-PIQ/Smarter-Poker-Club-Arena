// Runner side of job install-record-gateway-verifier (2026-12-22, issue #13928).
//   prepare <archive> <output>   prove the downloaded archive is the pinned one
//                                and write the module the host runs from stdin
//   verdict <file> <exit code>   read the host's bounded answer and report it
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { VERIFIER, VERIFIER_COMPONENT } from './private-record-gateway-verifier.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** One module with its reviewed siblings inlined, so nothing is left on the host. */
export function inlineSiblings(repoRoot, name) {
  return readFileSync(join(repoRoot, 'scripts/ci', name), 'utf8').replace(
    /from '\.\/([a-z-]+\.mjs)'/g,
    (_, sibling) =>
      `from ${JSON.stringify(
        'data:text/javascript;base64,' +
          Buffer.from(inlineSiblings(repoRoot, sibling)).toString('base64')
      )}`
  );
}

export function buildVerifierTransport(repoRoot, program, runId) {
  const request = { runId, gzip: gzipSync(program, { level: 9 }).toString('base64') };
  return (
    inlineSiblings(repoRoot, 'private-record-gateway-verifier.mjs') +
    `\nrunVerifierCli(${JSON.stringify(request)});\n`
  );
}

/** The pinned program out of the pinned archive; anything else refuses. */
export function pinnedProgram(archivePath, pin = VERIFIER) {
  if (sha256(readFileSync(archivePath)) !== pin.archiveSha256)
    throw new Error(`The downloaded archive is not the pinned ${pin.archive}.`);
  const program = execFileSync('tar', ['-xzOf', archivePath, pin.member], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (sha256(program) !== pin.sha256)
    throw new Error('The program in the archive is not the pinned one.');
  return program;
}

export function judgeVerifier(text, exitCode) {
  let result = null;
  try {
    result = text.length <= 8192 ? JSON.parse(text) : null;
  } catch {
    // Named below: no answer is not a refusal and not a success.
  }
  if (result?.schema !== 1 || result.component !== VERIFIER_COMPONENT)
    return { ok: false, message: 'The host gave no verdict; run private-record-inspect.' };
  const ok = ['installed', 'already-installed'].includes(result.status) && Number(exitCode) === 0;
  return { ok, result, message: `${result.status}${result.error ? `: ${result.error}` : ''}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, file, second] = process.argv.slice(2);
  try {
    if (command === 'archive') console.log(`v${VERIFIER.version}/${VERIFIER.archive}`);
    else if (command === 'prepare') {
      const runId = process.env.GITHUB_RUN_ID ?? '';
      if (!/^[0-9]{1,20}$/.test(runId)) throw new Error('The run identity is missing.');
      writeFileSync(
        resolve(second),
        buildVerifierTransport(process.cwd(), pinnedProgram(resolve(file)), runId),
        { mode: 0o600, flag: 'wx' }
      );
    } else if (command === 'verdict') {
      const verdict = judgeVerifier(readFileSync(resolve(file), 'utf8'), second);
      if (verdict.result) console.log(JSON.stringify(verdict.result));
      if (!verdict.ok) throw new Error(`Gateway signature verifier: ${verdict.message}`);
      console.log(`::notice::Gateway signature verifier: ${verdict.message}`);
    } else throw new Error('use archive, prepare <archive> <output> or verdict <file> <exit code>');
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}

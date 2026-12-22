// THE GATEWAY RELEASE BRINGS ITS OWN SIGNATURE VERIFIER (2026-12-22, issue #13928).
//
// Runs ON the static origin as root, sent over the pinned SSH session as one
// module on standard input by publish-club-arena-transaction.yml, job
// install-record-gateway-verifier, before every gateway activation.
//
// WHY IT EXISTS. The root activation helper proves a release's signature with
// /usr/bin/gh. Nothing ever installed that program: somebody put it on the old
// origin by hand, so the replacement box of 2026-12-13 did not have it and the
// first gateway release sent there (run 50989511507) stopped with ENOENT.
//
// WHAT IT MAY DO. Put exactly the bytes pinned below at /usr/bin/gh, mode 0755,
// by one atomic rename, after those bytes hash to the pin and answer on this
// host with every option the activation helper uses. When they are already there
// it writes nothing. It refuses a host whose recorded identity is not qualified,
// and never replaces anything but an ordinary root-owned file.
//
// To move to another version, change VERIFIER here (both hashes, from the
// official checksums file and the extracted program) and review it; the next
// gateway release installs it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { hostIo } from './private-record-gateway-rebind.mjs';
import {
  gatewayMachineIdSha256,
  gatewayHostIdentityConditions,
  gatewayHostIdentityFailures,
  parseGatewayHostRecord,
} from './private-record-gateway-host-identity.mjs';

export const VERIFIER = Object.freeze({
  version: '2.86.0',
  archive: 'gh_2.86.0_linux_amd64.tar.gz',
  archiveSha256: 'f3b08bd6a28420cc2229b0a1a687fa25f2b838d3f04b297414c1041ca68103c7',
  member: 'gh_2.86.0_linux_amd64/bin/gh',
  sha256: 'a599fc48d28ee94085bb6d127b5c56b9ac7479247087d575911bb7cdd8c598ea',
});
/** Every option private-record-gateway-activate.mjs passes, and bootstrap requires. */
export const VERIFIER_OPTIONS = Object.freeze([
  '--bundle',
  '--cert-identity',
  '--custom-trusted-root',
  '--deny-self-hosted-runners',
  '--format',
  '--repo',
  '--signer-workflow',
  '--source-ref',
]);
export const VERIFIER_COMPONENT = 'private-record-gateway-verifier';
export const VERIFIER_PATH = '/usr/bin/gh';
const MACHINE = '/etc/machine-id';
const RECORD = '/etc/club-arena/private-record-gateway-host.json';
const MAX_BYTES = 64 * 1024 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

class Refusal extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

/** Ask the program itself, with the environment the activation wrapper gives it. */
export function verifierHelp(path) {
  return execFileSync(path, ['attestation', 'verify', '--help'], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' },
  });
}

/** Never throws; the result is already safe to print. `pin` is for tests. */
export function installVerifier(request, io, { help = verifierHelp, pin = VERIFIER } = {}) {
  const base = { schema: 1, component: VERIFIER_COMPONENT, version: pin.version };
  const staged = `${VERIFIER_PATH.replace(/[^/]+$/, '')}.gh.verifier-${request?.runId}`;
  let created = false;
  try {
    if (!/^[0-9]{1,20}$/.test(request?.runId ?? '') || typeof request.gzip !== 'string')
      throw new Refusal('INVALID_REQUEST');
    const bytes = gunzipSync(Buffer.from(request.gzip, 'base64'), { maxOutputLength: MAX_BYTES });
    if (sha256(bytes) !== pin.sha256) throw new Refusal('NOT_THE_PINNED_VERIFIER');

    const failed = gatewayHostIdentityFailures(
      gatewayHostIdentityConditions(
        parseGatewayHostRecord(io.read(RECORD, 4096, 0o077).bytes.toString('utf8')),
        gatewayMachineIdSha256(io.read(MACHINE, 128).bytes)
      )
    );
    if (failed.length) throw new Refusal('HOST_IDENTITY_UNQUALIFIED', { failed });

    let before = null;
    try {
      before = io.read(VERIFIER_PATH, MAX_BYTES);
    } catch (error) {
      // Absent is the case this exists for; a link or a foreign file is refused.
      if (error?.code !== 'ENOENT') throw new Refusal('EXISTING_VERIFIER_UNSAFE');
    }
    const answers = (path) => {
      const text = help(path);
      return VERIFIER_OPTIONS.filter((option) => !text.includes(option));
    };
    const previousSha256 = before && sha256(before.bytes);
    if (previousSha256 === pin.sha256 && before.mode === 0o755) {
      if (answers(io.hostPath(VERIFIER_PATH)).length) throw new Refusal('VERIFIER_UNUSABLE');
      return { ...base, status: 'already-installed' };
    }

    created = true;
    io.create(staged, bytes, 0o755);
    const missing = answers(io.hostPath(staged));
    if (missing.length) throw new Refusal('VERIFIER_LACKS_OPTIONS', { missing });
    if (sha256(io.read(staged, MAX_BYTES).bytes) !== pin.sha256)
      throw new Refusal('WRITTEN_BYTES_DO_NOT_VERIFY');
    io.rename(staged, VERIFIER_PATH);
    return { ...base, status: 'installed', previousSha256 };
  } catch (error) {
    if (created)
      try {
        io.remove(staged);
      } catch {
        // An inert dot-file; the next run uses another name.
      }
    const known = error instanceof Refusal;
    return {
      ...base,
      status: 'refused',
      error: known ? error.code : 'VERIFIER_INSTALL_UNAVAILABLE',
      ...(known ? error.detail : {}),
    };
  }
}

/** Host entry: called once by the transport, with the pinned program. */
export function runVerifierCli(request) {
  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(signal, () => {});
  const result =
    process.platform === 'linux' && process.arch === 'x64' && process.getuid?.() === 0
      ? installVerifier(request, hostIo())
      : { schema: 1, component: VERIFIER_COMPONENT, status: 'refused', error: 'ROOT_X64_REQUIRED' };
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'refused' ? 1 : 0;
}

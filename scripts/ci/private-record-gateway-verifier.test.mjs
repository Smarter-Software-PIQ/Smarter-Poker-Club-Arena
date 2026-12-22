import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { hostIo } from './private-record-gateway-rebind.mjs';
import { gatewayMachineIdSha256 } from './private-record-gateway-host-identity.mjs';
import {
  installVerifier,
  VERIFIER,
  VERIFIER_COMPONENT,
  VERIFIER_OPTIONS,
} from './private-record-gateway-verifier.mjs';
import {
  buildVerifierTransport,
  judgeVerifier,
  pinnedProgram,
} from './private-record-gateway-verifier-transport.mjs';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RAW_ID = '8de277067b3544d4b65c267d0edab928';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const script = (options, note = 'pinned') =>
  Buffer.from(
    `#!/bin/sh\n# ${note}\n[ "$1 $2 $3" = "attestation verify --help" ] || exit 9\necho '${options.join(' ')}'\n`
  );
const GOOD = script(VERIFIER_OPTIONS);
const pinFor = (program) => ({ ...VERIFIER, sha256: sha256(program) });

function host(t, { gh, record = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verifier-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, bytes, mode) => {
    mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o755 });
    writeFileSync(join(root, path), bytes);
    chmodSync(join(root, path), mode);
  };
  mkdirSync(join(root, 'usr/bin'), { recursive: true });
  put('etc/machine-id', RAW_ID + '\n', 0o444);
  put(
    'etc/club-arena/private-record-gateway-host.json',
    JSON.stringify({
      originMachineIdSha256: gatewayMachineIdSha256(RAW_ID),
      engineMachineIdSha256: 'e'.repeat(64),
      independentHostVerified: true,
      ...record,
    }),
    0o600
  );
  if (gh) put('usr/bin/gh', gh, 0o755);
  const io = hostIo({ root, uid: process.getuid(), gid: process.getgid() });
  const GH = join(root, 'usr/bin/gh');
  return { root, io, GH, bin: () => readdirSync(join(root, 'usr/bin')) };
}
const request = (program = GOOD, change = {}) => ({
  runId: '77',
  gzip: gzipSync(program).toString('base64'),
  ...change,
});

test('an origin without the verifier gets exactly the pinned one, and a second release writes nothing', (t) => {
  const h = host(t);
  const first = installVerifier(request(), h.io, { pin: pinFor(GOOD) });
  assert.equal(first.status, 'installed');
  assert.equal(first.previousSha256, null);
  assert.deepEqual(readFileSync(h.GH), GOOD);
  assert.equal(lstatSync(h.GH).mode & 0o777, 0o755);
  assert.deepEqual(h.bin(), ['gh']);
  const before = lstatSync(h.GH);
  const second = installVerifier(request(), h.io, { pin: pinFor(GOOD) });
  assert.equal(second.status, 'already-installed');
  assert.equal(lstatSync(h.GH).ino, before.ino);
  assert.equal(lstatSync(h.GH).mtimeMs, before.mtimeMs);
});

test('another version is replaced and named', (t) => {
  const old = script(VERIFIER_OPTIONS, 'old');
  const h = host(t, { gh: old });
  const result = installVerifier(request(), h.io, { pin: pinFor(GOOD) });
  assert.equal(result.status, 'installed');
  assert.equal(result.previousSha256, sha256(old));
  assert.deepEqual(readFileSync(h.GH), GOOD);
});

test('bytes that are not the pin, or a malformed request, never reach the host', (t) => {
  const h = host(t);
  // The production pin: these bytes are not the official program.
  assert.equal(installVerifier(request(), h.io).error, 'NOT_THE_PINNED_VERIFIER');
  for (const bad of [null, {}, request(GOOD, { runId: '../x' }), request(GOOD, { gzip: 'zz' })])
    assert.equal(installVerifier(bad, h.io, { pin: pinFor(GOOD) }).status, 'refused');
  assert.deepEqual(h.bin(), []);
});

test('a host whose identity is not qualified refuses and names the condition', (t) => {
  const h = host(t, { record: { originMachineIdSha256: 'd'.repeat(64) } });
  const result = installVerifier(request(), h.io, { pin: pinFor(GOOD) });
  assert.equal(result.error, 'HOST_IDENTITY_UNQUALIFIED');
  assert.deepEqual(result.failed, ['originIsThisMachine']);
  assert.deepEqual(h.bin(), []);
});

test('a link or a file others can write is never replaced or run', (t) => {
  const linked = host(t);
  writeFileSync(join(linked.root, 'elsewhere'), 'x');
  symlinkSync(join(linked.root, 'elsewhere'), linked.GH);
  const loose = host(t, { gh: GOOD });
  chmodSync(loose.GH, 0o777);
  for (const h of [linked, loose])
    assert.equal(
      installVerifier(request(), h.io, { pin: pinFor(GOOD) }).error,
      'EXISTING_VERIFIER_UNSAFE'
    );
  assert.ok(lstatSync(linked.GH).isSymbolicLink());
});

test('a program without an option the activation helper needs is never put in place', (t) => {
  const old = script(VERIFIER_OPTIONS, 'old');
  const poor = script(VERIFIER_OPTIONS.filter((option) => option !== '--custom-trusted-root'));
  const h = host(t, { gh: old });
  const result = installVerifier(request(poor), h.io, { pin: pinFor(poor) });
  assert.equal(result.error, 'VERIFIER_LACKS_OPTIONS');
  assert.deepEqual(result.missing, ['--custom-trusted-root']);
  assert.deepEqual(readFileSync(h.GH), old);
  assert.deepEqual(h.bin(), ['gh']);
});

test('every failed write leaves the old program and no leftover', (t) => {
  const old = script(VERIFIER_OPTIONS, 'old');
  for (const method of ['create', 'rename', 'hostPath']) {
    const h = host(t, { gh: old });
    const io = {
      ...h.io,
      [method]: () => {
        throw new Error('disk');
      },
    };
    const result = installVerifier(request(), io, { pin: pinFor(GOOD) });
    assert.equal(result.error, 'VERIFIER_INSTALL_UNAVAILABLE', method);
    assert.deepEqual(readFileSync(h.GH), old);
    assert.deepEqual(h.bin(), ['gh']);
  }
});

test('it checks every option the activation helper passes', () => {
  const activate = readFileSync(
    join(REPO, 'scripts/ci/private-record-gateway-activate.mjs'),
    'utf8'
  );
  const start = activate.indexOf("'/usr/bin/gh'");
  const call = activate.slice(start, activate.indexOf('verifyAttestationIdentity(', start));
  const passed = call.match(/'--[a-z-]+'/g).map((option) => option.slice(1, -1));
  assert.ok(passed.length >= 6);
  for (const option of passed) assert.ok(VERIFIER_OPTIONS.includes(option), option);
});

test('the archive must be the pinned one and hold the pinned program', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'verifier-archive-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(dirname(join(directory, VERIFIER.member)), { recursive: true });
  writeFileSync(join(directory, VERIFIER.member), GOOD);
  const archive = join(directory, 'a.tgz');
  execFileSync('tar', ['-czf', archive, '-C', directory, VERIFIER.member]);
  const pin = { ...pinFor(GOOD), archiveSha256: sha256(readFileSync(archive)) };
  assert.deepEqual(pinnedProgram(archive, pin), GOOD);
  assert.throws(() => pinnedProgram(archive), /not the pinned gh_/);
  assert.throws(() => pinnedProgram(archive, { ...pin, sha256: 'a'.repeat(64) }), /program/);
});

test('the transport is one self-contained module that answers and leaves nothing', () => {
  const module = buildVerifierTransport(REPO, GOOD, '77');
  assert.doesNotMatch(module, /from '\.\//);
  // These bytes are not the official program, so any machine refuses them.
  const run = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: module,
    encoding: 'utf8',
  });
  const verdict = judgeVerifier(run.stdout, run.status);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.result.component, VERIFIER_COMPONENT);
  assert.match(verdict.result.error, /^(?:NOT_THE_PINNED_VERIFIER|ROOT_X64_REQUIRED)$/);
  assert.equal(existsSync('/usr/bin/.gh.verifier-77'), false);
});

test('only an installed answer with exit 0 is success; silence is unknown', () => {
  const answer = (status) => JSON.stringify({ schema: 1, component: VERIFIER_COMPONENT, status });
  for (const status of ['installed', 'already-installed']) {
    assert.equal(judgeVerifier(answer(status), '0').ok, true);
    assert.equal(judgeVerifier(answer(status), '255').ok, false);
  }
  assert.equal(judgeVerifier(answer('refused'), '0').ok, false);
  for (const text of ['', 'sudo: a password is required', '{}', 'x'.repeat(9000)])
    assert.match(judgeVerifier(text, '1').message, /no verdict/);
});

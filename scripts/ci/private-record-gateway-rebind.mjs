// REBIND THE RECORDED ORIGIN IDENTITY AFTER THE ORIGIN HOST WAS REPLACED
// (2026-12-22, issue #13928).
//
// Runs ON the static origin as root. publish-club-arena-transaction.yml, job
// rebind-record-gateway-host, sends it over the existing pinned SSH session as
// one module on standard input (private-record-gateway-rebind-transport.mjs),
// so a dry run writes nothing on the host at all.
//
// WHY IT EXISTS. /etc/club-arena/private-record-gateway-host.json records the
// hash of the origin's /etc/machine-id so a gateway is never activated on the
// wrong machine. The origin moved to a new box on 2026-12-13; the files came
// across, the machine id did not, and every activation has been refused since.
// Bootstrap is first-install only, so no reviewed route could correct it.
//
// WHAT IT MAY DO. Replace exactly one value, originMachineIdSha256, and
// reinstall the four helper files the bootstrap installs, all or none. It does
// this only when that identity is the ONLY failed condition, the caller already
// knows this machine's identity from the read-only inspection, and the host is
// demonstrably the established origin: the committed release is root-owned and
// verified, and the running gateway and the public route both serve it. It
// never changes the engine identity or independentHostVerified, and never
// touches sudoers, units, Caddy, credentials, trust roots, accounts or a
// running service.
//
// WHAT IT PRINTS. One JSON line: booleans, names, helper file hashes and the
// backup directory. Never a machine identity, its hash or any file contents.
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { basename, dirname, join } from 'node:path';
import {
  gatewayMachineIdSha256,
  gatewayHostIdentityConditions,
  gatewayHostIdentityFailures,
  parseGatewayHostRecord,
} from './private-record-gateway-host-identity.mjs';

export const REBIND_COMPONENT = 'private-record-host-rebind';
/** Exactly the modules private-record-gateway-bootstrap.mjs installs in HELPER_DIR. */
export const HELPER_NAMES = Object.freeze(
  ['activate', 'artifact', 'boot', 'host-identity'].map(
    (kind) => `private-record-gateway-${kind}.mjs`
  )
);
const MACHINE = '/etc/machine-id';
const RECORD = '/etc/club-arena/private-record-gateway-host.json';
const HELPER_DIR = '/usr/local/lib/ca-private-record-gateway';
const SERVICE_ROOT = '/srv/ca-private-record-gateway';
const RUNTIME = '/run/ca-private-record-gateway';
const MAX_HELPER_BYTES = 256 * 1024;
const FIELD = 'originMachineIdSha256';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isRevision = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

class Refusal extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}
const refuse = (code, detail) => {
  throw new Refusal(code, detail);
};

/** The only place this module touches a host. Tests give it a temporary root. */
export function hostIo({ root = '/', uid = 0, gid = 0, now = () => new Date(), probe } = {}) {
  const at = (path) => join(root, path);
  const syncDirectory = (path) => {
    const directory = openSync(at(path), 'r');
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  };
  return {
    now,
    /** Where a host path really is, for a program that has to be run. */
    hostPath: at,
    exists: (path) => existsSync(at(path)),
    link: (path) => readlinkSync(at(path)),
    ownedDirectory(path) {
      const stat = lstatSync(at(path));
      return stat.isDirectory() && stat.uid === uid && (stat.mode & 0o022) === 0;
    },
    /** A bounded, no-follow read of a root-owned regular file. */
    read(path, maximum, forbiddenMode = 0o022) {
      const file = openSync(
        at(path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      );
      try {
        const stat = fstatSync(file);
        if (!stat.isFile() || stat.uid !== uid || stat.mode & forbiddenMode || stat.size > maximum)
          throw new Error('unsafe file');
        const bytes = readFileSync(file);
        if (bytes.length > maximum) throw new Error('unsafe file');
        return { bytes, mode: stat.mode & 0o777 };
      } finally {
        closeSync(file);
      }
    },
    /** New file with its final owner and mode, durable before anything names it. */
    create(path, bytes, mode) {
      const file = openSync(at(path), 'wx', mode);
      try {
        writeFileSync(file, bytes);
        fchownSync(file, uid, gid);
        fchmodSync(file, mode);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
    },
    rename(from, to) {
      renameSync(at(from), at(to));
      syncDirectory(dirname(to));
    },
    remove(path) {
      if (existsSync(at(path))) unlinkSync(at(path));
    },
    privateDirectory(path) {
      mkdirSync(at(path), { mode: 0o700 });
      syncDirectory(dirname(path));
    },
    probe: probe ?? (() => probeSocket(at(`${RUNTIME}/active.sock`))),
  };
}

function probeSocket(socketPath) {
  return new Promise((resolve, reject) => {
    const request = get({ socketPath, path: '/health' }, (response) => {
      let body = '';
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) request.destroy(new Error('oversized'));
      });
      response.on('error', reject);
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, ...JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('error', reject);
    request.setTimeout(5000, () => request.destroy(new Error('timeout')));
  });
}

function attempt(code, action) {
  try {
    return action();
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return refuse(code);
  }
}

function validateRequest(request) {
  const bad = () => refuse('INVALID_REQUEST');
  if (!request || typeof request !== 'object' || Array.isArray(request)) bad();
  if (!/^[0-9]{1,20}$/.test(request.runId ?? '') || !isRevision(request.sourceRevision)) bad();
  if (!isHash(request.expectedMachineIdSha256) || !isRevision(request.publicRevision)) bad();
  if (typeof request.apply !== 'boolean' || !Array.isArray(request.helpers)) bad();
  if (request.helpers.map((entry) => entry?.name).join() !== HELPER_NAMES.join()) bad();
  return request.helpers.map(({ name, base64, sha256: expected }) => {
    if (typeof base64 !== 'string' || !isHash(expected)) bad();
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > MAX_HELPER_BYTES || sha256(bytes) !== expected) bad();
    return { name, bytes, sha256: expected };
  });
}

/** Same bytes with one value replaced; anything it cannot place exactly once refuses. */
export function replaceOriginIdentity(text, machineIdSha256) {
  const before = parseGatewayHostRecord(text);
  const old = before[FIELD];
  if (!isHash(old)) refuse('RECORDED_ORIGIN_MALFORMED');
  if (text.split(`"${FIELD}"`).length !== 2 || text.split(old).length !== 2)
    refuse('RECORD_AMBIGUOUS');
  const next = text.replace(old, machineIdSha256);
  if (
    JSON.stringify(parseGatewayHostRecord(next)) !==
    JSON.stringify({ ...before, [FIELD]: machineIdSha256 })
  )
    refuse('RECORD_AMBIGUOUS');
  return next;
}

/** Every admission check. Reads only; returns what a real run would change. */
async function inspectForRebind(request, io) {
  const reviewed = validateRequest(request);
  const machine = attempt('MACHINE_IDENTITY_UNAVAILABLE', () =>
    gatewayMachineIdSha256(io.read(MACHINE, 128).bytes)
  );
  if (machine !== request.expectedMachineIdSha256) refuse('MACHINE_IDENTITY_NOT_AS_INSPECTED');
  for (const lock of ['activation.lock', 'bootstrap.lock'])
    if (io.exists(`${SERVICE_ROOT}/${lock}`)) refuse('HOST_OPERATION_INCOMPLETE');

  // The activation helper requires the record to be root-private; so does this.
  const record = attempt('HOST_RECORD_UNAVAILABLE', () => io.read(RECORD, 4096, 0o077));
  const recordText = record.bytes.toString('utf8');
  const conditions = attempt('HOST_RECORD_UNAVAILABLE', () =>
    gatewayHostIdentityConditions(parseGatewayHostRecord(recordText), machine)
  );
  const failed = gatewayHostIdentityFailures(conditions);
  if (failed.some((name) => name !== 'originIsThisMachine'))
    refuse('OTHER_IDENTITY_CONDITION_FAILED', { failed });
  const nextRecord = failed.length ? replaceOriginIdentity(recordText, machine) : null;

  // This is the established origin, not a new or wrong machine.
  const active = attempt('ACTIVE_RELEASE_UNVERIFIED', () => {
    if (!io.ownedDirectory(SERVICE_ROOT) || !io.ownedDirectory(RUNTIME)) throw new Error();
    const value = JSON.parse(io.read(`${SERVICE_ROOT}/active-release.json`, 4096).bytes);
    if (value?.state !== 'verified' || !isRevision(value.revision)) throw new Error();
    if (!io.ownedDirectory(`${SERVICE_ROOT}/releases/${value.revision}`)) throw new Error();
    if (io.link(`${RUNTIME}/active.sock`) !== `${value.revision}/listener.sock`) throw new Error();
    return value.revision;
  });
  let health;
  try {
    health = await io.probe();
  } catch {
    refuse('RUNNING_GATEWAY_UNAVAILABLE');
  }
  if (
    health?.status !== 200 ||
    health.service !== 'private-record-gateway' ||
    health.sourceReady !== true ||
    health.revision !== active
  )
    refuse('RUNNING_GATEWAY_MISMATCH');
  if (request.publicRevision !== active) refuse('PUBLIC_ROUTE_MISMATCH');

  const helpers = attempt('INSTALLED_HELPER_UNSAFE', () => {
    if (!io.ownedDirectory(HELPER_DIR)) throw new Error();
    return reviewed.map((entry) => {
      const installed = io.read(`${HELPER_DIR}/${entry.name}`, MAX_HELPER_BYTES);
      const installedSha256 = sha256(installed.bytes);
      return { ...entry, installed, installedSha256, change: installedSha256 !== entry.sha256 };
    });
  });
  if (!nextRecord && helpers.some((entry) => entry.change))
    refuse('IDENTITY_ALREADY_QUALIFIED_HELPERS_DIFFER', { helpers: describe(helpers) });
  return { machine, record, nextRecord, helpers };
}

const describe = (helpers) =>
  helpers.map(({ name, installedSha256, sha256: reviewedSha256, change }) => ({
    name,
    installedSha256,
    reviewedSha256,
    change,
  }));

/**
 * All or none. Every new file is staged before the first rename; helpers go
 * first and the record last, so an interrupted run leaves the refusal standing
 * and can simply be run again.
 */
function applyRebind(request, io, state) {
  const stamp = io
    .now()
    .toISOString()
    .replace(/[-:]|\.\d+/g, '');
  const backup = `${SERVICE_ROOT}/host-rebind-${stamp}-${request.runId}`;
  const targets = [
    ...state.helpers.map((entry) => ({
      path: `${HELPER_DIR}/${entry.name}`,
      bytes: entry.bytes,
      mode: 0o644,
      old: entry.installed,
    })),
    { path: RECORD, bytes: Buffer.from(state.nextRecord), mode: 0o600, old: state.record },
  ];
  const sibling = (path, kind) => `${dirname(path)}/.${basename(path)}.${kind}-${request.runId}`;
  const matches = (path, bytes, mode) => {
    const found = io.read(path, MAX_HELPER_BYTES, path === RECORD ? 0o077 : 0o022);
    return found.bytes.equals(bytes) && found.mode === mode;
  };
  const receipt = (phase) =>
    io.create(
      `${backup}/${phase}.json`,
      JSON.stringify({
        schema: 1,
        component: REBIND_COMPONENT,
        phase,
        runId: request.runId,
        sourceRevision: request.sourceRevision,
        helpers: describe(state.helpers),
      }) + '\n',
      0o600
    );
  const renamed = [];
  let backedUp = false;
  try {
    io.privateDirectory(backup);
    for (const { path, old } of targets) io.create(`${backup}/${basename(path)}`, old.bytes, 0o600);
    receipt('prepared');
    backedUp = true;
    for (const { path, bytes, mode } of targets) io.create(sibling(path, 'rebind'), bytes, mode);
    for (const { path, old } of targets)
      if (!matches(path, old.bytes, old.mode)) throw new Error('changed during rebind');
    for (const target of targets) {
      renamed.push(target);
      io.rename(sibling(target.path, 'rebind'), target.path);
    }
    for (const { path, bytes, mode } of targets)
      if (!matches(path, bytes, mode)) throw new Error('written bytes do not verify');
    const written = parseGatewayHostRecord(io.read(RECORD, 4096, 0o077).bytes.toString('utf8'));
    const machine = gatewayMachineIdSha256(io.read(MACHINE, 128).bytes);
    if (gatewayHostIdentityFailures(gatewayHostIdentityConditions(written, machine)).length)
      throw new Error('identity still unqualified');
    receipt('rebound');
    return { status: 'rebound', backup };
  } catch {
    let recovered = true;
    for (const { path, old } of renamed.reverse()) {
      try {
        // A rename that threw may or may not have happened; the bytes decide.
        if (matches(path, old.bytes, old.mode)) continue;
        io.create(sibling(path, 'restore'), old.bytes, old.mode);
        io.rename(sibling(path, 'restore'), path);
        if (!matches(path, old.bytes, old.mode)) recovered = false;
      } catch {
        recovered = false;
      }
    }
    for (const { path } of targets)
      for (const kind of ['rebind', 'restore'])
        try {
          io.remove(sibling(path, kind));
        } catch {
          // An inert dot-file beside its target; never a reason to stop restoring.
        }
    try {
      if (backedUp) receipt(recovered ? 'rolled-back' : 'recovery-required');
    } catch {
      // The printed verdict is the record; the receipt only repeats it.
    }
    return recovered
      ? { status: 'rolled-back', error: 'REBIND_FAILED_NOTHING_CHANGED', backup }
      : { status: 'recovery-required', error: 'ROLLBACK_INCOMPLETE', backup };
  }
}

/** Never throws. The result is already safe to print. */
export async function rebindGatewayHost(request, io) {
  const base = { schema: 1, component: REBIND_COMPONENT };
  const apply = request?.apply === true;
  try {
    const state = await inspectForRebind(request, io);
    const plan = {
      ...base,
      apply,
      originIdentityChanges: state.nextRecord !== null,
      helpers: describe(state.helpers),
      gatewayRestarted: false,
    };
    if (!state.nextRecord) return { ...plan, status: 'already-rebound' };
    if (!apply) return { ...plan, status: 'dry-run' };
    return { ...plan, ...applyRebind(request, io, state) };
  } catch (error) {
    const known = error instanceof Refusal;
    return {
      ...base,
      apply,
      status: 'refused',
      error: known ? error.code : 'REBIND_UNAVAILABLE',
      ...(known ? error.detail : {}),
    };
  }
}

export const EXIT = Object.freeze({
  'already-rebound': 0,
  'dry-run': 0,
  rebound: 0,
  refused: 1,
  'rolled-back': 1,
  'recovery-required': 2,
});

/** Host entry: called once by the transport, with the reviewed request. */
export async function runRebindCli(request) {
  // A dropped SSH session must not stop this between two renames.
  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(signal, () => {});
  const result =
    process.platform === 'linux' && process.getuid?.() === 0
      ? await rebindGatewayHost(request, hostIo())
      : { schema: 1, component: REBIND_COMPONENT, status: 'refused', error: 'ROOT_REQUIRED' };
  console.log(JSON.stringify(result));
  process.exitCode = EXIT[result.status];
}

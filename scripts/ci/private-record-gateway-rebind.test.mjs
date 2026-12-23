import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXIT,
  HELPER_NAMES,
  hostIo,
  rebindGatewayHost,
  replaceOriginIdentity,
} from './private-record-gateway-rebind.mjs';
import {
  admitRebindDispatch,
  buildRebindTransport,
  judgeRebind,
  prepare,
  reviewedHelpers,
} from './private-record-gateway-rebind-transport.mjs';
import { gatewayMachineIdSha256 } from './private-record-gateway-host-identity.mjs';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RAW_ID = '8de277067b3544d4b65c267d0edab928';
const THIS = gatewayMachineIdSha256(RAW_ID);
const OLD = 'd'.repeat(64);
const ENGINE = 'e'.repeat(64);
const LIVE = 'a'.repeat(40);
const RECORD = 'etc/club-arena/private-record-gateway-host.json';
const LIB = 'usr/local/lib/ca-private-record-gateway';
const SRV = 'srv/ca-private-record-gateway';
const RUN = 'run/ca-private-record-gateway';
const recordText = (change = {}) =>
  JSON.stringify({
    originMachineIdSha256: OLD,
    engineMachineIdSha256: ENGINE,
    independentHostVerified: true,
    ...change,
  }) + '\n';
const healthy = {
  status: 200,
  service: 'private-record-gateway',
  revision: LIVE,
  sourceReady: true,
};

/** A temporary host. Every path is the production path under this root. */
function host(t, { record = recordText(), probe = async () => healthy } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rebind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, bytes, mode = 0o644) => {
    mkdirSync(join(root, path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(join(root, path), bytes);
    chmodSync(join(root, path), mode);
  };
  put('etc/machine-id', RAW_ID + '\n', 0o444);
  put(RECORD, record, 0o600);
  for (const name of HELPER_NAMES) put(`${LIB}/${name}`, `// old ${name}\n`);
  put(`${SRV}/active-release.json`, JSON.stringify({ revision: LIVE, state: 'verified' }), 0o600);
  mkdirSync(join(root, SRV, 'releases', LIVE), { recursive: true, mode: 0o755 });
  mkdirSync(join(root, RUN), { recursive: true, mode: 0o755 });
  symlinkSync(`${LIVE}/listener.sock`, join(root, RUN, 'active.sock'));
  const io = hostIo({
    root,
    uid: process.getuid(),
    gid: process.getgid(),
    now: () => new Date('2026-12-22T05:06:07.089Z'),
    probe,
  });
  const snapshot = () => {
    const out = {};
    const walk = (at) => {
      for (const name of readdirSync(join(root, at)).sort()) {
        const path = join(at, name);
        const stat = lstatSync(join(root, path));
        if (stat.isDirectory()) walk(path);
        out[path] = [
          stat.mode & 0o777,
          stat.mtimeMs,
          stat.ino,
          stat.isFile() ? readFileSync(join(root, path), 'utf8') : '',
        ].join('|');
      }
    };
    walk('');
    return out;
  };
  return { root, io, put, snapshot, read: (path) => readFileSync(join(root, path), 'utf8') };
}
const request = (change = {}) => ({
  runId: '77',
  sourceRevision: 'b'.repeat(40),
  expectedMachineIdSha256: THIS,
  publicRevision: LIVE,
  apply: true,
  helpers: reviewedHelpers(REPO),
  ...change,
});
/** Nothing identifying is ever printed. */
function assertPrivate(result) {
  const printed = JSON.stringify(result);
  for (const secret of [RAW_ID, THIS, OLD, ENGINE]) assert.ok(!printed.includes(secret));
  assert.ok(printed.length < 8192);
}
async function refuses(h, change, code) {
  const before = h.snapshot();
  const result = await rebindGatewayHost(request(change), h.io);
  assert.equal(result.status, 'refused', JSON.stringify(result));
  assert.equal(result.error, code);
  assert.equal(EXIT[result.status], 1);
  assertPrivate(result);
  assert.deepEqual(h.snapshot(), before);
  return result;
}

test('a dry run names every change and writes nothing', async (t) => {
  const h = host(t);
  const before = h.snapshot();
  const result = await rebindGatewayHost(request({ apply: false }), h.io);
  assert.equal(result.status, 'dry-run');
  assert.equal(result.originIdentityChanges, true);
  assert.equal(result.gatewayRestarted, false);
  assert.deepEqual(
    result.helpers.map((entry) => [entry.name, entry.change]),
    HELPER_NAMES.map((name) => [name, true])
  );
  assertPrivate(result);
  assert.deepEqual(h.snapshot(), before);
});

test('a real run changes one record value and the four helpers, and keeps the originals', async (t) => {
  const h = host(t, {
    record: `{\n  "note": "kept",\n  "originMachineIdSha256": "${OLD}",\n  "engineMachineIdSha256": "${ENGINE}",\n  "independentHostVerified": true\n}\n`,
  });
  const before = h.read(RECORD);
  const untouched = h.snapshot();
  const result = await rebindGatewayHost(request(), h.io);
  assert.equal(result.status, 'rebound', JSON.stringify(result));
  assertPrivate(result);
  assert.equal(h.read(RECORD), before.replace(OLD, THIS));
  assert.equal(lstatSync(join(h.root, RECORD)).mode & 0o777, 0o600);
  for (const name of HELPER_NAMES) {
    assert.equal(h.read(`${LIB}/${name}`), readFileSync(join(REPO, 'scripts/ci', name), 'utf8'));
    assert.equal(lstatSync(join(h.root, LIB, name)).mode & 0o777, 0o644);
  }
  assert.equal(result.backup, '/srv/ca-private-record-gateway/host-rebind-20261222T050607Z-77');
  const backup = result.backup.slice(1);
  assert.equal(lstatSync(join(h.root, backup)).mode & 0o777, 0o700);
  assert.equal(h.read(`${backup}/private-record-gateway-host.json`), before);
  for (const name of readdirSync(join(h.root, backup)))
    assert.equal(lstatSync(join(h.root, backup, name)).mode & 0o777, 0o600);
  for (const name of HELPER_NAMES) assert.equal(h.read(`${backup}/${name}`), `// old ${name}\n`);
  assertPrivate(JSON.parse(h.read(`${backup}/rebound.json`)));
  // Everything else on the host is byte-, mode- and inode-identical.
  const after = h.snapshot();
  const changed = Object.keys(after).filter(
    (path) => after[path] !== untouched[path] && !path.startsWith(backup)
  );
  assert.deepEqual(
    changed.filter((path) => lstatSync(join(h.root, path)).isFile()).sort(),
    [RECORD, ...HELPER_NAMES.map((name) => `${LIB}/${name}`)].sort()
  );
});

test('a second run answers already-rebound and writes nothing', async (t) => {
  const h = host(t);
  assert.equal((await rebindGatewayHost(request(), h.io)).status, 'rebound');
  const before = h.snapshot();
  for (const apply of [true, false]) {
    const again = await rebindGatewayHost(request({ apply, runId: '78' }), h.io);
    assert.equal(again.status, 'already-rebound');
    assert.equal(EXIT[again.status], 0);
    assert.ok(again.helpers.every((entry) => entry.change === false));
    assertPrivate(again);
  }
  assert.deepEqual(h.snapshot(), before);
});

test('it is not a way around the check: any other failed condition refuses', async (t) => {
  for (const [change, name] of [
    [{ engineMachineIdSha256: 'XYZ' }, 'engineIdWellFormed'],
    [{ engineMachineIdSha256: undefined }, 'engineIdWellFormed'],
    [{ engineMachineIdSha256: THIS }, 'engineIsNotThisMachine'],
    [{ independentHostVerified: false }, 'independentHostVerified'],
    [{ independentHostVerified: 'true' }, 'independentHostVerified'],
  ]) {
    const result = await refuses(
      host(t, { record: recordText(change) }),
      {},
      'OTHER_IDENTITY_CONDITION_FAILED'
    );
    assert.ok(result.failed.includes(name));
  }
});

test('a record it cannot place exactly one value in refuses', async (t) => {
  await refuses(host(t, { record: '{not json' }), {}, 'HOST_RECORD_UNAVAILABLE');
  for (const value of [undefined, 'short', 7])
    await refuses(
      host(t, { record: recordText({ originMachineIdSha256: value }) }),
      {},
      'RECORDED_ORIGIN_MALFORMED'
    );
  const twice = recordText().replace('{', `{"originMachineIdSha256":"${OLD}",`);
  await refuses(host(t, { record: twice }), {}, 'RECORD_AMBIGUOUS');
  await refuses(host(t, { record: recordText({ note: OLD }) }), {}, 'RECORD_AMBIGUOUS');
  assert.equal(replaceOriginIdentity(recordText(), THIS), recordText().replace(OLD, THIS));
});

test('the dispatch must already know this machine', async (t) => {
  await refuses(
    host(t),
    { expectedMachineIdSha256: 'c'.repeat(64) },
    'MACHINE_IDENTITY_NOT_AS_INSPECTED'
  );
  const h = host(t);
  chmodSync(join(h.root, 'etc/machine-id'), 0o600);
  h.put('etc/machine-id', 'not a machine id', 0o444);
  await refuses(h, {}, 'MACHINE_IDENTITY_UNAVAILABLE');
});

test('a malformed request refuses before any read', async () => {
  const io = new Proxy({}, { get: () => assert.fail('host touched') });
  const helpers = reviewedHelpers(REPO);
  for (const change of [
    { expectedMachineIdSha256: undefined },
    { expectedMachineIdSha256: THIS.toUpperCase() },
    { publicRevision: 'main' },
    { sourceRevision: '' },
    { runId: '7/../8' },
    { apply: 'true' },
    { helpers: helpers.slice(1) },
    { helpers: [...helpers].reverse() },
    { helpers: [{ ...helpers[0], name: '../../etc/passwd' }, ...helpers.slice(1)] },
    { helpers: [{ ...helpers[0], sha256: 'f'.repeat(64) }, ...helpers.slice(1)] },
  ]) {
    const result = await rebindGatewayHost(request(change), io);
    assert.deepEqual([result.status, result.error], ['refused', 'INVALID_REQUEST']);
  }
  assert.equal((await rebindGatewayHost(undefined, io)).error, 'INVALID_REQUEST');
});

test('unsafe ownership or modes refuse', async (t) => {
  let h = host(t);
  chmodSync(join(h.root, RECORD), 0o644);
  await refuses(h, {}, 'HOST_RECORD_UNAVAILABLE');
  h = host(t);
  unlinkSync(join(h.root, RECORD));
  h.put('elsewhere', recordText(), 0o600);
  symlinkSync('/elsewhere', join(h.root, RECORD));
  await refuses(h, {}, 'HOST_RECORD_UNAVAILABLE');
  h = host(t);
  chmodSync(join(h.root, LIB), 0o777);
  await refuses(h, {}, 'INSTALLED_HELPER_UNSAFE');
  h = host(t);
  chmodSync(join(h.root, LIB, HELPER_NAMES[2]), 0o666);
  await refuses(h, {}, 'INSTALLED_HELPER_UNSAFE');
  h = host(t);
  unlinkSync(join(h.root, LIB, HELPER_NAMES[0]));
  await refuses(h, {}, 'INSTALLED_HELPER_UNSAFE');
  // Files owned by anybody but the expected owner are not evidence of anything.
  h = host(t);
  const foreign = hostIo({ root: h.root, uid: process.getuid() + 1, probe: async () => healthy });
  assert.equal((await rebindGatewayHost(request(), foreign)).error, 'MACHINE_IDENTITY_UNAVAILABLE');
});

test('a host that is not the established origin refuses', async (t) => {
  let h = host(t);
  unlinkSync(join(h.root, SRV, 'active-release.json'));
  await refuses(h, {}, 'ACTIVE_RELEASE_UNVERIFIED');
  for (const active of [
    { revision: LIVE, state: 'switched' },
    { revision: 'c'.repeat(40), state: 'verified' },
    { revision: '../x', state: 'verified' },
  ]) {
    h = host(t);
    h.put(`${SRV}/active-release.json`, JSON.stringify(active), 0o600);
    await refuses(h, {}, 'ACTIVE_RELEASE_UNVERIFIED');
  }
  h = host(t);
  chmodSync(join(h.root, SRV, 'active-release.json'), 0o666);
  await refuses(h, {}, 'ACTIVE_RELEASE_UNVERIFIED');
  h = host(t);
  unlinkSync(join(h.root, RUN, 'active.sock'));
  symlinkSync(`${'c'.repeat(40)}/listener.sock`, join(h.root, RUN, 'active.sock'));
  await refuses(h, {}, 'ACTIVE_RELEASE_UNVERIFIED');
  await refuses(host(t), { publicRevision: 'c'.repeat(40) }, 'PUBLIC_ROUTE_MISMATCH');
  for (const answer of [
    { status: 503 },
    { service: 'other' },
    { sourceReady: false },
    { sourceReady: 'true' },
    { revision: 'c'.repeat(40) },
  ])
    await refuses(
      host(t, { probe: async () => ({ ...healthy, ...answer }) }),
      {},
      'RUNNING_GATEWAY_MISMATCH'
    );
  await refuses(
    host(t, {
      probe: async () => {
        throw new Error(`secret detail ${OLD}`);
      },
    }),
    {},
    'RUNNING_GATEWAY_UNAVAILABLE'
  );
});

test('an unfinished activation or bootstrap on the host refuses', async (t) => {
  for (const lock of ['activation.lock', 'bootstrap.lock']) {
    const h = host(t);
    mkdirSync(join(h.root, SRV, lock));
    await refuses(h, {}, 'HOST_OPERATION_INCOMPLETE');
  }
});

test('a qualified identity with stale helpers refuses and shows the drift', async (t) => {
  const h = host(t, { record: recordText({ originMachineIdSha256: THIS }) });
  const result = await refuses(h, {}, 'IDENTITY_ALREADY_QUALIFIED_HELPERS_DIFFER');
  assert.equal(result.helpers.filter((entry) => entry.change).length, 4);
});

test('the default probe reads the real socket behind active.sock', async (t) => {
  const h = host(t);
  mkdirSync(join(h.root, RUN, LIVE));
  const server = createServer((req, res) => {
    assert.equal(req.url, '/health');
    const { status: _status, ...body } = healthy;
    res.end(JSON.stringify(body));
  });
  await new Promise((done) => server.listen(join(h.root, RUN, LIVE, 'listener.sock'), done));
  t.after(() => server.close());
  const io = hostIo({ root: h.root, uid: process.getuid(), gid: process.getgid() });
  assert.equal((await rebindGatewayHost(request({ apply: false }), io)).status, 'dry-run');
  server.close();
  server.closeAllConnections();
  assert.equal((await rebindGatewayHost(request(), io)).error, 'RUNNING_GATEWAY_UNAVAILABLE');
});

test('a failure at any write puts every byte back', async (t) => {
  // Count the real writes first, then fail each one in turn, before and after it lands.
  const names = ['create', 'rename', 'privateDirectory'];
  const wrap = (io, onCall) => ({
    ...io,
    ...Object.fromEntries(
      names.map((name) => [name, (...args) => onCall(name, args, () => io[name](...args))])
    ),
  });
  let total = 0;
  const counted = host(t);
  await rebindGatewayHost(
    request(),
    wrap(counted.io, (_name, _args, run) => {
      total++;
      return run();
    })
  );
  assert.ok(total >= 16, String(total));
  for (let failing = 1; failing <= total; failing++)
    for (const landed of [false, true]) {
      const h = host(t);
      const bytes = () =>
        [RECORD, ...HELPER_NAMES.map((name) => `${LIB}/${name}`)].map((path) => [
          h.read(path),
          lstatSync(join(h.root, path)).mode & 0o777,
        ]);
      const before = bytes();
      let calls = 0;
      const result = await rebindGatewayHost(
        request(),
        wrap(h.io, (_name, _args, run) => {
          if (++calls !== failing) return run();
          if (landed) run();
          throw new Error(`injected ${OLD}`);
        })
      );
      assert.equal(result.status, 'rolled-back', `write ${failing}: ${JSON.stringify(result)}`);
      assert.equal(EXIT[result.status], 1);
      assertPrivate(result);
      assert.deepEqual(bytes(), before, `write ${failing} landed=${landed}`);
      for (const directory of [LIB, 'etc/club-arena'])
        assert.deepEqual(
          readdirSync(join(h.root, directory)).filter((name) => name.startsWith('.')),
          []
        );
      // And the repair can simply be run again.
      const retry = await rebindGatewayHost(request({ runId: '79' }), h.io);
      assert.equal(retry.status, 'rebound');
    }
});

test('a concurrent change or bytes that do not verify roll back; a failed rollback says so', async (t) => {
  let h = host(t);
  let changed = false;
  const io = {
    ...h.io,
    create(path, bytes, mode) {
      h.io.create(path, bytes, mode);
      if (!changed && path.includes('.rebind-')) {
        changed = true;
        writeFileSync(join(h.root, RECORD), recordText({ note: 'someone else' }));
      }
    },
  };
  assert.equal((await rebindGatewayHost(request(), io)).status, 'rolled-back');
  assert.equal(h.read(RECORD), recordText({ note: 'someone else' }));

  h = host(t);
  const corrupt = {
    ...h.io,
    rename(from, to) {
      h.io.rename(from, to);
      if (from.includes('.rebind-') && to.endsWith('host-identity.mjs'))
        writeFileSync(join(h.root, to), 'torn');
    },
  };
  assert.equal((await rebindGatewayHost(request(), corrupt)).status, 'rolled-back');
  assert.equal(h.read(`${LIB}/${HELPER_NAMES[3]}`), `// old ${HELPER_NAMES[3]}\n`);
  assert.equal(h.read(RECORD), recordText());

  h = host(t);
  const stuck = {
    ...h.io,
    rename(from, to) {
      if (from.includes('.restore-') || to.endsWith(HELPER_NAMES[1])) throw new Error('disk');
      h.io.rename(from, to);
    },
  };
  const result = await rebindGatewayHost(request(), stuck);
  assert.equal(result.status, 'recovery-required');
  assert.equal(EXIT[result.status], 2);
  assert.equal(h.read(RECORD), recordText());
  assert.ok(result.backup);
  assertPrivate(result);
});

test('the helper set is what bootstrap installs, and is closed under import', () => {
  const bootstrap = readFileSync(
    join(REPO, 'scripts/ci/private-record-gateway-bootstrap.mjs'),
    'utf8'
  );
  const kinds = bootstrap.match(/\.\.\.\[([^\]]+)\]\.map\(\(kind\)/)[1].match(/[a-z-]+/g);
  assert.deepEqual(
    HELPER_NAMES,
    kinds.map((kind) => `private-record-gateway-${kind}.mjs`)
  );
  for (const name of HELPER_NAMES)
    for (const [, from] of readFileSync(join(REPO, 'scripts/ci', name), 'utf8').matchAll(
      /from '([^']+)'/g
    ))
      assert.ok(from.startsWith('node:') || HELPER_NAMES.includes(from.slice(2)), from);
});

test('the module never runs a command, restarts a service or names another host file', () => {
  const source = readFileSync(join(REPO, 'scripts/ci/private-record-gateway-rebind.mjs'), 'utf8');
  assert.doesNotMatch(source, /node:child_process|process\.env|fetch\(|https:/);
  const code = source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
  assert.deepEqual([...new Set(code.match(/'\/(?:etc|usr|srv|run|var)[^']*'/g))].sort(), [
    "'/etc/club-arena/private-record-gateway-host.json'",
    "'/etc/machine-id'",
    "'/run/ca-private-record-gateway'",
    "'/srv/ca-private-record-gateway'",
    "'/usr/local/lib/ca-private-record-gateway'",
  ]);
  assert.doesNotMatch(code, /sudoers|systemctl|Caddy|\.env\b|trusted-root|authorized_keys/);
});

test('the dispatch is a dry run unless it carries the literal true', () => {
  const env = {
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '77',
    REVISION: 'b'.repeat(40),
    EXPECTED_MACHINE_ID_SHA256: THIS,
  };
  assert.equal(admitRebindDispatch(env).apply, false);
  assert.equal(admitRebindDispatch({ ...env, REBIND_APPLY_JSON: 'null' }).apply, false);
  assert.equal(admitRebindDispatch({ ...env, REBIND_APPLY_JSON: 'false' }).apply, false);
  assert.equal(admitRebindDispatch({ ...env, REBIND_APPLY_JSON: 'true' }).apply, true);
  for (const flag of ['"true"', '1', '""', '{}'])
    assert.throws(() => admitRebindDispatch({ ...env, REBIND_APPLY_JSON: flag }), /JSON literal/);
  assert.throws(() => admitRebindDispatch({ ...env, GITHUB_RUN_ATTEMPT: '2' }), /first attempt/);
  for (const id of ['', 'abc', THIS + '\n', THIS.toUpperCase()])
    assert.throws(
      () => admitRebindDispatch({ ...env, EXPECTED_MACHINE_ID_SHA256: id }),
      (error) => /expected_machine_id_sha256/.test(error.message) && !error.message.includes(THIS)
    );
});

test('prepare refuses an unreadable or unready public route and writes no transport', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'rebind-transport-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, 'transport.mjs');
  const env = {
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '77',
    REVISION: 'b'.repeat(40),
    EXPECTED_MACHINE_ID_SHA256: THIS,
  };
  const answer =
    (body, ok = true) =>
    async () => ({ ok, status: 502, json: async () => body });
  const run = (fetchImpl) => prepare(output, { env, repoRoot: REPO, fetchImpl });
  await assert.rejects(run(answer({}, false)), /unreadable/);
  await assert.rejects(run(answer({ ...healthy, sourceReady: false })), /not source-ready/);
  assert.deepEqual(readdirSync(directory), []);
  await run(answer(healthy));
  assert.match(readFileSync(output, 'utf8'), new RegExp(`"publicRevision":"${LIVE}"`));
});

test('the exact bytes sent to the host run from standard input and answer one bounded line', () => {
  const transport = buildRebindTransport(REPO, request({ apply: false }));
  execFileSync(process.execPath, ['--input-type=module', '--check', '-'], { input: transport });
  // No machine on earth has this identity, so this can only refuse, root or not.
  const run = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: buildRebindTransport(
      REPO,
      request({ apply: false, expectedMachineIdSha256: '0'.repeat(64) })
    ),
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.equal(run.stderr, '');
  const verdict = judgeRebind(run.stdout, run.status);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.result.status, 'refused');
});

test('the runner reports success only for a well-formed answer with its own exit code', () => {
  const line = (status, extra = {}) =>
    JSON.stringify({ schema: 1, component: 'private-record-host-rebind', status, ...extra });
  for (const status of ['dry-run', 'rebound', 'already-rebound'])
    assert.equal(judgeRebind(line(status), '0').ok, true);
  assert.equal(judgeRebind(line('rebound'), '124').ok, false);
  for (const status of ['refused', 'rolled-back', 'recovery-required', 'constructor', 'fine'])
    assert.equal(judgeRebind(line(status), '0').ok, false);
  assert.match(judgeRebind('', '255').message, /UNKNOWN/);
  assert.equal(judgeRebind(' '.repeat(9000), '0').ok, false);
});

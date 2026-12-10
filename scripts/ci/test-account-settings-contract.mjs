#!/usr/bin/env node
// Execute the actual settings RPC in an owned PostgreSQL 17 cluster. The client
// interface is the key/type inventory, so adding a UI setting without its SQL
// contract fails this proof instead of silently extending a duplicated list.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import ts from 'typescript';
import { stalePinGuardSQL } from './migration-stale-pins.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const inputPaths = [
  'supabase/migrations/20261210190356_account_settings_accept_color_blind_deck.sql',
  'tests/fixtures/account-settings-contract/preimage.sql',
  'tests/fixtures/account-settings-contract/bootstrap.sql',
  'src/lib/settingsBridge.ts',
];
const inputs = inputPaths.map((path) => readFileSync(join(root, path), 'utf8'));
const [migration, preimage, bootstrap, settingsSource] = inputs;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const beforeMd5 = 'f3fbebe60b38957c9505f348dd8b5e2c';
const afterMd5 = '25541dcd6e968719400693537a309f93';
const signature = 'public.fn_patch_account_settings(uuid,uuid,jsonb,text)';
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const missing = '00000000-0000-4000-8000-000000000003';
const evidence = {
  scope: 'Current UserSettings contract and account-settings RPC authority',
  node: process.version,
  inputSha256: Object.fromEntries(inputPaths.map((path, i) => [path, sha256(inputs[i])])),
  cases: [],
  passed: false,
};
const record = (name, detail) => evidence.cases.push({ name, passed: true, detail });

// Parse the maintained type, never a hand-copied inventory of today's keys.
const source = ts.createSourceFile(
  'settingsBridge.ts',
  settingsSource,
  ts.ScriptTarget.Latest,
  true
);
const interfaces = source.statements.filter(
  (node) => ts.isInterfaceDeclaration(node) && node.name.text === 'UserSettings'
);
assert.equal(interfaces.length, 1, 'UserSettings must have one authoritative declaration');
assert.equal(
  interfaces[0].heritageClauses,
  undefined,
  'Resolve inherited settings before extending the proof'
);
const currentValues = {};
const booleanKeys = [];
const invalidTypes = [];
for (const member of interfaces[0].members) {
  assert(
    ts.isPropertySignature(member) && ts.isIdentifier(member.name) && member.type,
    'Every current settings member needs an explicit persisted key and type'
  );
  const key = member.name.text;
  const type = member.type;
  assert(!Object.hasOwn(currentValues, key), `Duplicate client key ${key}`);
  if (type.kind === ts.SyntaxKind.BooleanKeyword) {
    currentValues[key] = true;
    booleanKeys.push(key);
    invalidTypes.push([key, 'true']);
  } else if (type.kind === ts.SyntaxKind.NumberKeyword) {
    assert.equal(key, 'soundVolume', `Add a meaningful valid numeric fixture for ${key}`);
    currentValues[key] = 42;
    invalidTypes.push([key, '42']);
  } else if (type.kind === ts.SyntaxKind.StringKeyword) {
    assert.equal(key, 'cardBack', `Add a meaningful catalog fixture for ${key}`);
    currentValues[key] = 'classic_blue';
    invalidTypes.push([key, 42]);
  } else {
    assert(ts.isUnionTypeNode(type), `Add native type coverage for ${key}`);
    const values = type.types.map((item) => {
      assert(
        ts.isLiteralTypeNode(item) && ts.isStringLiteral(item.literal),
        `Add native union coverage for ${key}`
      );
      return item.literal.text;
    });
    currentValues[key] = values[0];
    invalidTypes.push([key, false]);
  }
}
assert(booleanKeys.includes('colorBlindDeck'), 'The reproduced client key is missing');
evidence.clientKeys = Object.keys(currentValues);

const temporaryParent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert(temporaryParent, 'Set TMPDIR to an owned directory before starting the native proof');
mkdirSync(temporaryParent, { recursive: true });
const parentArgs = process.argv.slice(2);
assert(
  parentArgs.length === 0 || parentArgs.length === 3,
  'Expected parent port, socket and data directory together'
);
const parentCluster = parentArgs.length === 3;
const [parentPort, parentHost, parentData] = parentArgs;
if (parentCluster) {
  assert(/^[1-9][0-9]{3,4}$/.test(parentPort) && Number(parentPort) <= 65535);
  assert(
    parentHost.startsWith('/') || parentHost === '127.0.0.1',
    'Only the owned local parent is accepted'
  );
  assert.equal(basename(parentData), 'data');
  assert(
    basename(dirname(parentData)).startsWith('.p1pg-'),
    'Expected the existing Phase1 owned cluster'
  );
  assert(
    resolve(parentData).startsWith(resolve(temporaryParent) + '/'),
    'Parent cluster must be inside the owned runtime root'
  );
}
const work = parentCluster
  ? dirname(resolve(parentData))
  : mkdtempSync(join(resolve(temporaryParent), 'settings-'));
const data = parentCluster ? resolve(parentData) : join(work, 'd');
const socket = parentCluster ? parentHost : join(work, 's');
if (!parentCluster) mkdirSync(socket);
// Hosted CI uses a private Unix socket. An explicitly selected unique loopback
// port permits the same real PostgreSQL proof in executors that deny Unix sockets.
const tcpPort = parentCluster
  ? parentHost === '127.0.0.1'
    ? parentPort
    : undefined
  : process.env.ACCOUNT_SETTINGS_PG_TCP_PORT;
if (tcpPort)
  assert(/^[1-9][0-9]{3,4}$/.test(tcpPort) && Number(tcpPort) <= 65535, 'Invalid owned TCP port');
else
  assert(
    Buffer.byteLength(join(socket, '.s.PGSQL.55427')) < 107,
    'Use a shorter owned TMPDIR for PostgreSQL sockets'
  );
const pgBin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('PG'))
);
childEnv.LC_ALL = 'C';
const run = (binary, args) =>
  execFileSync(join(pgBin, binary), args, {
    encoding: 'utf8',
    env: childEnv,
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const config = {
  host: tcpPort ? '127.0.0.1' : socket,
  port: parentCluster ? Number(parentPort) : tcpPort ? Number(tcpPort) : 55427,
  user: 'postgres',
  database: parentCluster ? 'account_settings_contract' : 'postgres',
  ssl: false,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
};
const client = new pg.Client(config);
const q = (sql, params = []) => client.query(sql, params);
const scalar = async (sql, params = []) => (await q(sql, params)).rows[0].value;
const definition = () =>
  scalar('SELECT md5(pg_get_functiondef($1::regprocedure)) AS value', [signature]);
const metadata = () =>
  scalar("SELECT to_jsonb(p) - 'prosrc' AS value FROM pg_proc p WHERE oid=$1::regprocedure", [
    signature,
  ]);
const state = async () => ({
  profiles: (await q('SELECT * FROM public.profiles ORDER BY id')).rows,
  receipts: (
    await q(
      'SELECT * FROM public.customization_settings_mutation_receipts ORDER BY user_id, mutation_id'
    )
  ).rows,
  writes: (await q('SELECT * FROM public.fixture_profile_writes ORDER BY id')).rows,
});
async function invoke(
  patch,
  { id = randomUUID(), actor = owner, expected = actor, role = 'authenticated', db = client } = {}
) {
  assert(['authenticated', 'anon', 'service_role'].includes(role));
  await db.query(`SET ROLE ${role}`);
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [actor || '']);
    return (
      await db.query('SELECT public.fn_patch_account_settings($1,$2,$3,$4) AS value', [
        expected,
        id,
        JSON.stringify(patch),
        patch.theme === 'light' ? 'light' : 'dark',
      ])
    ).rows[0].value;
  } finally {
    await db.query('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  }
}
async function refuse(name, patch, code, options) {
  const before = await state();
  await assert.rejects(() => invoke(patch, options), { code });
  assert.deepEqual(
    await state(),
    before,
    `${name} must roll back profile, receipt and side effects`
  );
  record(name, code);
}
let startAttempted = false;
let connected = false;
try {
  evidence.postgres = run('postgres', ['--version']).trim();
  assert.match(evidence.postgres, /PostgreSQL\) 17\./);
  if (!parentCluster) {
    run('initdb', [
      '-D',
      data,
      '-U',
      'postgres',
      '--auth-local=trust',
      tcpPort ? '--auth-host=trust' : '--auth-host=reject',
      '--no-locale',
      '--encoding=UTF8',
    ]);
    startAttempted = true;
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      join(work, 'postgres.log'),
      '-w',
      'start',
      '-o',
      `-F -p ${config.port} -c listen_addresses='${tcpPort ? '127.0.0.1' : ''}' -c unix_socket_directories='${tcpPort ? '' : socket}' -c shared_buffers=16MB -c max_connections=10`,
    ]);
  }
  await client.connect();
  connected = true;
  assert.equal(await scalar('SELECT inet_server_addr() AS value'), tcpPort ? '127.0.0.1' : null);
  assert.equal(await scalar("SELECT current_setting('data_directory') AS value"), data);
  assert.equal(await scalar('SELECT current_database() AS value'), config.database);
  const serverVersion = Number(
    await scalar("SELECT current_setting('server_version_num') AS value")
  );
  assert(
    serverVersion >= 170000 && serverVersion < 180000,
    'The connected server must be PostgreSQL 17'
  );
  assert.equal(
    await scalar("SELECT current_setting('listen_addresses') AS value"),
    tcpPort ? '127.0.0.1' : ''
  );
  assert.equal(
    await scalar("SELECT current_setting('unix_socket_directories') AS value"),
    tcpPort ? '' : socket
  );
  evidence.transport = tcpPort ? 'owned-loopback-TCP' : 'owned-Unix-socket';
  evidence.clusterOwner = parentCluster ? 'phase1-parent' : 'standalone-proof';
  await q(bootstrap);
  assert.deepEqual(
    (
      await q(
        "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname"
      )
    ).rows,
    [
      { rolname: 'anon', rolcanlogin: false, rolsuper: false, rolbypassrls: false },
      { rolname: 'authenticated', rolcanlogin: false, rolsuper: false, rolbypassrls: false },
      { rolname: 'service_role', rolcanlogin: false, rolsuper: false, rolbypassrls: true },
    ]
  );
  await q(preimage);
  await q(
    `REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION ${signature} TO authenticated, service_role;`
  );
  const authority = await metadata();
  assert.equal(await definition(), beforeMd5);
  record('exact-installed-predecessor-and-owned-cluster', beforeMd5);
  await refuse(
    'negative-control-real-client-colorBlindDeck-is-rejected-before-repair',
    { colorBlindDeck: true },
    '22023'
  );

  // Prove both transaction rollback and stale-body refusal on actual PostgreSQL.
  const untouched = await state();
  assert.match(migration, /COMMIT;\s*$/);
  await q(migration.replace(/COMMIT;\s*$/, 'ROLLBACK;'));
  assert.equal(await definition(), beforeMd5);
  assert.deepEqual(await metadata(), authority);
  assert.deepEqual(await state(), untouched);
  record('migration-rollback-preserves-definition-authority-and-data');
  const originalDefinition = await scalar('SELECT pg_get_functiondef($1::regprocedure) AS value', [
    signature,
  ]);
  await q(originalDefinition.replace('Authentication required', 'Changed authentication text'));
  const staleMd5 = await definition();
  await assert.rejects(() => q(migration), { code: '55000' });
  await q('ROLLBACK');
  assert.equal(await definition(), staleMd5);
  assert.deepEqual(await state(), untouched);
  await q(originalDefinition);
  record('changed-predecessor-refuses-without-mutation');

  await q(`CREATE FUNCTION public.fixture_settings_authority_stamp() RETURNS boolean
    LANGUAGE sql AS $stamp$ SELECT md5(pg_get_functiondef('${signature}'::regprocedure)) = '${beforeMd5}' $stamp$`);
  await assert.rejects(
    () => q(stalePinGuardSQL(inputPaths[0], migration, migration)),
    (error) => error.code === '55000' && error.message.includes('migration_left_a_stale_pin')
  );
  await q('ROLLBACK');
  assert.equal(await definition(), beforeMd5);
  assert.equal(await scalar('SELECT public.fixture_settings_authority_stamp() AS value'), true);
  assert.deepEqual(await state(), untouched);
  await q('DROP FUNCTION public.fixture_settings_authority_stamp()');
  record('maintained-applier-refuses-a-stale-dependent-authority-stamp');

  // This is the existing production applier's dependency guard, not an override.
  // It must allow the new body only when no installed consumer pins the old one.
  await q(stalePinGuardSQL(inputPaths[0], migration, migration));
  assert.equal(await definition(), afterMd5);
  assert.deepEqual(
    await metadata(),
    authority,
    'OID, owner, ACL, security mode and every non-body catalog field must survive'
  );
  assert.deepEqual(await state(), untouched);
  const liveProof = migration.match(/^-- @live-proof: (.+)$/m)?.[1];
  assert(liveProof, 'Migration must expose its exact live readback');
  assert.equal(await scalar(`SELECT ${liveProof} AS value`), true);
  record('exact-candidate-installs-with-unchanged-authority-and-live-proof', afterMd5);
  await assert.rejects(() => q(migration), { code: '55000' });
  await q('ROLLBACK');
  assert.equal(await definition(), afterMd5);
  assert.deepEqual(await state(), untouched);
  record('already-changed-body-refuses-migration-replay');

  const firstId = randomUUID();
  const first = await invoke({ colorBlindDeck: true }, { id: firstId });
  assert.equal(first.colorBlindDeck, true);
  assert.equal((await invoke({ colorBlindDeck: false })).colorBlindDeck, false);
  const afterFalse = await state();
  assert.deepEqual(await invoke({ colorBlindDeck: true }, { id: firstId }), first);
  assert.deepEqual(
    await state(),
    afterFalse,
    'Replay must return its original receipt without restoring older preferences'
  );
  record('true-false-and-replayed-first-receipt-preserve-latest-preference');
  await refuse('mutation-id-payload-collision', { colorBlindDeck: false }, '22023', {
    id: firstId,
  });
  const mixed = await invoke({ fourColorDeck: true, colorBlindDeck: false });
  assert.equal(mixed.fourColorDeck, true);
  assert.equal(mixed.colorBlindDeck, false);
  const full = await invoke(currentValues);
  for (const [key, value] of Object.entries(currentValues)) assert.deepEqual(full[key], value, key);
  assert.equal(full.unrelatedOwnerField, 'keep');
  assert.deepEqual(
    await scalar('SELECT settings AS value FROM public.profiles WHERE id=$1', [other]),
    { otherOwnerField: 'keep' }
  );
  record(
    'every-current-client-key-persists-in-one-merge-with-owner-isolation',
    evidence.clientKeys
  );
  const allFalse = Object.fromEntries(booleanKeys.map((key) => [key, false]));
  const falseResult = await invoke(allFalse);
  for (const key of booleanKeys) assert.equal(falseResult[key], false, key);
  record('every-current-boolean-accepts-false', booleanKeys);
  for (const [key, value] of invalidTypes)
    await refuse(`current-client-type-${key}`, { [key]: value }, '22023');
  for (const value of [null, 1, [], {}])
    await refuse(
      `colorBlindDeck-rejects-${JSON.stringify(value)}`,
      { colorBlindDeck: value },
      '22023'
    );
  await refuse('unknown-client-key', { futureUnsupportedSetting: true }, '22023');
  await refuse('missing-session', { colorBlindDeck: true }, '28000', {
    actor: null,
    expected: owner,
  });
  await refuse('wrong-owner', { colorBlindDeck: true }, '42501', { expected: other });
  await refuse('anonymous-execution', { colorBlindDeck: true }, '42501', { role: 'anon' });
  await refuse('missing-profile-does-not-leave-a-receipt', { colorBlindDeck: true }, 'P0002', {
    actor: missing,
  });

  const pendingId = randomUUID();
  await q(
    "INSERT INTO public.customization_settings_mutation_receipts(user_id,mutation_id,operation,request) VALUES ($1,$2,'account_settings',$3)",
    [
      owner,
      pendingId,
      JSON.stringify({ settings_patch: { colorBlindDeck: true }, interface_theme: 'dark' }),
    ]
  );
  await refuse(
    'pending-receipt-keeps-the-installed-55P03-refusal',
    { colorBlindDeck: true },
    '55P03',
    { id: pendingId }
  );
  await q(
    'DELETE FROM public.customization_settings_mutation_receipts WHERE user_id=$1 AND mutation_id=$2',
    [owner, pendingId]
  );

  const peers = [new pg.Client(config), new pg.Client(config)];
  try {
    await Promise.all(peers.map((peer) => peer.connect()));
    const duplicateId = randomUUID();
    const countBefore = Number(
      await scalar('SELECT count(*) AS value FROM public.fixture_profile_writes')
    );
    const results = await Promise.all(
      peers.map((db) => invoke({ colorBlindDeck: true }, { id: duplicateId, db }))
    );
    assert.deepEqual(results[0], results[1]);
    assert.equal(
      Number(await scalar('SELECT count(*) AS value FROM public.fixture_profile_writes')),
      countBefore + 1
    );
    assert.equal(
      Number(
        await scalar(
          'SELECT count(*) AS value FROM public.customization_settings_mutation_receipts WHERE mutation_id=$1',
          [duplicateId]
        )
      ),
      1
    );
    record('simultaneous-identical-mutation-writes-once-and-returns-one-receipt');
    await Promise.all([
      invoke({ soundEnabled: true }, { db: peers[0] }),
      invoke({ showTicker: true }, { db: peers[1] }),
    ]);
    const merged = await scalar('SELECT settings AS value FROM public.profiles WHERE id=$1', [
      owner,
    ]);
    assert.equal(merged.soundEnabled, true);
    assert.equal(merged.showTicker, true);
    assert.equal(merged.colorBlindDeck, true);
    assert.equal(merged.unrelatedOwnerField, 'keep');
    record('concurrent-disjoint-patches-preserve-both-preferences-and-existing-fields');
  } finally {
    await Promise.all(peers.map((peer) => peer.end()));
  }
  assert.equal(await definition(), afterMd5);
  assert.deepEqual(await metadata(), authority);
  for (const path of inputPaths)
    assert.equal(sha256(readFileSync(join(root, path), 'utf8')), evidence.inputSha256[path]);
  record('qualified-inputs-and-authority-remain-unchanged');
  evidence.passed = true;
} catch (error) {
  evidence.failure = { message: error.message, code: error.code, stack: error.stack };
  process.exitCode = 1;
} finally {
  if (connected) await client.end();
  let stopped = true;
  if (startAttempted && existsSync(join(data, 'postmaster.pid'))) {
    try {
      run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    } catch (error) {
      stopped = false;
      evidence.passed = false;
      evidence.cleanupFailure = error.message;
      process.exitCode = 1;
    }
  }
  if (stopped && !parentCluster) rmSync(work, { recursive: true, force: true });
  if (!stopped) evidence.retainedWork = work;
  console.log(JSON.stringify(evidence, null, 2));
}

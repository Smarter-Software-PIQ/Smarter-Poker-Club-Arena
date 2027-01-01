import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';
import {
  conservativeClientInput,
  runtimeInputPlugin,
  makeRuntimeInputs,
  qualifiesRuntimeInputs,
} from '../../scripts/ci/client-runtime-inputs.mjs';
import {
  compareClientBacklog,
  verifyImmutableBundle,
  readRetentionReceipt,
  receiptArtifactId,
  assertReceiptOrigins,
  RetainedOriginMovedError,
  finalizeRetention,
  publicationDecision,
  focusedRetentionPublisher,
} from '../../scripts/ci/client-runtime-retention.mjs';
import { fileURLToPath } from 'node:url';

// Git invokes hooks with repository-selection variables. The isolated fixture
// process must never inherit the parent's index/worktree/objects selection.
for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'])
  .toString()
  .trim()
  .split(/\s+/))
  delete process.env[name];

const scratchParent = process.env.RUNNER_TEMP || process.env.TMPDIR;
if (
  !scratchParent ||
  (process.platform === 'darwin' && !scratchParent.startsWith('/Volumes/SmarterWork/agent-work/'))
)
  throw new Error('Tests require the owned external SSD scratch directory on this Mac.');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const temp = () => mkdtempSync(resolve(scratchParent, 'runtime-input-fixture-'));
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args])
    .toString()
    .trim();
// The disposable repository must own all writes synchronously. Git may spawn
// detached maintenance after a commit, which races the final fixture removal.
const initFixture = (cwd) => {
  git(cwd, 'init', '-q');
  git(cwd, 'config', '--local', 'maintenance.auto', 'false');
  git(cwd, 'config', '--local', 'gc.auto', '0');
};
const put = (cwd, path, text) => {
  mkdirSync(resolve(cwd, path, '..'), { recursive: true });
  writeFileSync(resolve(cwd, path), text);
};
const commit = (cwd) => {
  git(cwd, 'add', '.');
  git(
    cwd,
    '-c',
    'user.name=Runtime fixture',
    '-c',
    'user.email=fixture@invalid.local',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '-qm',
    'isolated fixture'
  );
  return git(cwd, 'rev-parse', 'HEAD');
};

const backendToolPaths = [
  '.husky/pre-push',
  'scripts/agent-push.sh',
  'scripts/ci/agent-execution.mjs',
  'scripts/ci/agent-execution-cli.mjs',
  'scripts/ci/execution-preview.mjs',
  'scripts/ci/vendor/agentExecution.mjs',
  'scripts/ci/vendor/agentExecution.source.json',
  'scripts/ci/source-contract-inventory.mjs',
  'scripts/ci/source-contract-inputs.json',
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
  'AGENT-PLAYBOOK.md',
  'PUBLISHING.md',
  'docs/agent-policy/OWNER-POLICY.md',
  'docs/agent-policy/policy-manifest.json',
  'scripts/ci/fixtures/new-native-proof/source-pins.json',
  'scripts/ci/migration-live-proofs.json',
  'scripts/ci/recorded-migrations.manifest.json',
  'scripts/dev/test-lightning-private-join.sh',
  'scripts/dev/fixtures/lightning-private-join.sql',
  'scripts/ci/accounting-migration-admission.mjs',
  'scripts/ci/apply-recorded-migration.mjs',
  'scripts/ci/contract-index-recovery.test.mjs',
  'scripts/ci/fixtures/accounting-migration-admission/preimages.json',
  'scripts/ci/fixtures/accounting-migration-admission/qualify.py',
  'scripts/ci/fixtures/launch-reset/maintenance-thaw-repair/qualify.py',
  'scripts/dev/test-lightning-matcher-parity.sh',
  'scripts/dev/test-lightning-private-pool-status.sh',
  'scripts/dev/fixtures/lightning-private-pool-status.sql',
  'scripts/dev/test-lightning-private-discovery.sh',
  'scripts/dev/fixtures/lightning-private-discovery.sql',
];

// Run by the same required step: both read what this one decides.
import './an-overtaken-publish-is-not-a-failure.test.mjs';
import './club-create-publication-mode.test.mjs';

test('actual build observation overrides an exact agent-tool exclusion', async () => {
  const cwd = temp();
  try {
    initFixture(cwd);
    put(cwd, '.gitignore', 'dist/\n.client-runtime-*.json\n');
    const lock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')
    );
    put(cwd, 'package.json', '{"name":"observed-tool-fixture"}');
    put(
      cwd,
      'package-lock.json',
      JSON.stringify({ packages: { 'node_modules/vite': lock.packages['node_modules/vite'] } })
    );
    put(cwd, 'index.html', '<script type="module" src="/src/main.js"></script>');
    put(
      cwd,
      'src/main.js',
      'import {value} from "../scripts/ci/agent-execution.mjs"; window.observed=value;'
    );
    put(cwd, 'scripts/ci/agent-execution.mjs', 'export const value=1;');
    const baseline = commit(cwd),
      observations = [];
    for (const label of ['app', 'diamond', 'prerender']) {
      await build({
        root: cwd,
        configFile: false,
        logLevel: 'silent',
        plugins: [runtimeInputPlugin(label, cwd)],
        build: { outDir: resolve(cwd, 'dist'), emptyOutDir: true },
      });
      observations.push(
        JSON.parse(readFileSync(resolve(cwd, `.client-runtime-${label}.json`), 'utf8'))
      );
    }
    const inputs = makeRuntimeInputs(baseline, observations, cwd);
    assert.equal(inputs.complete, true);
    assert.ok(inputs.files.some((input) => input.path === 'scripts/ci/agent-execution.mjs'));
    put(cwd, 'scripts/ci/agent-execution.mjs', 'export const value=2;');
    const target = commit(cwd);
    assert.equal(
      qualifiesRuntimeInputs(
        inputs,
        baseline,
        target,
        compareClientBacklog(baseline, target, cwd).paths,
        cwd
      ),
      false
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('actual lazy shared-server module/watch graph excludes engine-only churn and includes all shared inputs', async () => {
  const cwd = temp();
  try {
    initFixture(cwd);
    put(cwd, '.gitignore', 'dist/\n.client-runtime-*.json\n');
    const realLock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')
    );
    put(cwd, 'package.json', '{\"name\":\"runtime-fixture\"}');
    put(
      cwd,
      'package-lock.json',
      JSON.stringify({ packages: { 'node_modules/vite': realLock.packages['node_modules/vite'] } })
    );
    put(cwd, 'index.html', '<script type="module" src="/src/main.js"></script>');
    put(cwd, 'src/main.js', 'window.readShared = () => import("../server/shared.js");');
    put(cwd, 'server/shared.js', 'export const value = 7;');
    put(cwd, 'server/engine.js', 'export const engine = 1;');
    put(cwd, 'public/data.json', '{"value":1}');
    put(cwd, 'scripts/build.mjs', '// unchanged build authority');
    put(cwd, 'tests/protected-features.json', '{}');
    put(cwd, '.github/workflows/publish-club-arena.yml', 'publisher-control');
    const baseline = commit(cwd);
    const observations = [];
    for (const label of ['app', 'diamond', 'prerender']) {
      await build({
        root: cwd,
        configFile: false,
        logLevel: 'silent',
        plugins: [runtimeInputPlugin(label, cwd)],
        build: { outDir: resolve(cwd, 'dist'), emptyOutDir: true },
      });
      observations.push(
        JSON.parse(readFileSync(resolve(cwd, `.client-runtime-${label}.json`), 'utf8'))
      );
    }
    const inputs = makeRuntimeInputs(baseline, observations, cwd);
    assert.equal(inputs.complete, true);
    assert.ok(inputs.files.some((entry) => entry.path === 'server/shared.js'));
    assert.ok(!inputs.files.some((entry) => entry.path === 'server/engine.js'));
    put(cwd, 'docs/changelog/entry.md', 'verification change');
    put(cwd, 'tests/e2e/current.spec.ts', 'new current assertion');
    put(
      cwd,
      'scripts/verification-harness/leaderboard-delegated-role-matrix.mjs',
      '// current owner assertions'
    );
    put(cwd, 'scripts/qualification/cash-native-hosted.manifest.json', '{\"qualified\":true}');
    put(
      cwd,
      '.github/workflows/leaderboard-isolated-auth-qualification.yml',
      'current verification workflow'
    );
    put(cwd, 'scripts/qualification/current.json', '{"qualified":true}');
    put(cwd, 'scripts/ci/schema-manifest.d/current.json', '{}');
    put(cwd, 'scripts/ci/test-native.py', '# corrected native qualification');
    put(cwd, 'scripts/ops/unknown-tool.mjs', '// a measurement no build runs');
    put(cwd, 'infra/monitoring/alert-rules.yml', 'groups: []');
    put(cwd, 'scripts/ci/schema-manifest.d/promo-unlock-steps.json', '{}');
    for (const path of backendToolPaths) put(cwd, path, '// isolated backend tooling');
    put(cwd, '.github/workflows/ci.yml', 'current verification wiring');
    put(cwd, 'supabase/migrations/20261007071300_rule.sql', '-- database delivery');
    put(cwd, 'server/engine.js', 'export const engine = 2;');
    const verification = commit(cwd);
    const backlog = compareClientBacklog(baseline, verification, cwd);
    // BEFORE: the previous publisher built unconditionally for this same
    // complete verification/database/engine backlog. AFTER: actual inputs equal.
    assert.equal(qualifiesRuntimeInputs(inputs, baseline, verification, backlog.paths, cwd), true);
    for (const path of [
      'src/new.js',
      'public/new.png',
      'package-lock.json',
      'vite.config.ts',
      'scripts/new-build.mjs',
      // 2026-12-26: scripts/ops/ left this list. tests/a-tool-is-not-the-client.law.test.ts
      // now derives what the build and publisher run and refuses a tool among them.
      'scripts/unknown-tool.mjs',
      'scripts/ci/unknown.json',
      'scripts/ci/fixtures/unseen/package.json',
      'scripts/dev/fixtures/unknown.sql',
      'server/new-shared.js',
      'tests/protected-features.json',
      '.github/workflows/post-deploy-e2e.yml',
    ]) {
      git(cwd, 'checkout', '-q', '--detach', verification);
      put(cwd, path, 'new actual runtime/build input');
      const candidate = commit(cwd);
      assert.equal(
        qualifiesRuntimeInputs(
          inputs,
          baseline,
          candidate,
          compareClientBacklog(baseline, candidate, cwd).paths,
          cwd
        ),
        false,
        path
      );
    }
    git(cwd, 'checkout', '-q', '--detach', verification);
    put(cwd, 'server/shared.js', 'export const value = 8;');
    const changedShared = commit(cwd);
    assert.equal(
      qualifiesRuntimeInputs(
        inputs,
        baseline,
        changedShared,
        compareClientBacklog(baseline, changedShared, cwd).paths,
        cwd
      ),
      false
    );
    // Comparing only the LAST push would miss the shared-module backlog.
    put(cwd, 'docs/changelog/later.md', 'later documentation');
    const later = commit(cwd);
    assert.equal(
      qualifiesRuntimeInputs(
        inputs,
        baseline,
        later,
        compareClientBacklog(baseline, later, cwd).paths,
        cwd
      ),
      false
    );
    assert.throws(() => compareClientBacklog(later, baseline, cwd));
    for (const path of [
      'src/new.js',
      'public/new.png',
      'package-lock.json',
      'vite.config.ts',
      'scripts/new-build.mjs',
      'tests/protected-features.json',
      '.github/workflows/post-deploy-e2e.yml',
    ])
      assert.equal(conservativeClientInput(path), true);
    assert.throws(() =>
      qualifiesRuntimeInputs(
        { ...inputs, complete: false },
        baseline,
        verification,
        backlog.paths,
        cwd
      )
    );
    assert.throws(() =>
      qualifiesRuntimeInputs(
        { ...inputs, files: inputs.files.filter((entry) => entry.path !== 'public/data.json') },
        baseline,
        verification,
        backlog.paths,
        cwd
      )
    );
    put(cwd, 'unknown/new.file', 'unclassified');
    const unknown = commit(cwd);
    assert.equal(
      qualifiesRuntimeInputs(
        inputs,
        baseline,
        unknown,
        compareClientBacklog(baseline, unknown, cwd).paths,
        cwd
      ),
      false
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('reviewed backend tools remain runtime inputs when read by a real build or watched scope', async () => {
  const cwd = temp();
  try {
    initFixture(cwd);
    put(cwd, '.gitignore', 'dist/\n.client-runtime-*.json\n');
    const lock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')
    );
    put(cwd, 'package.json', '{"name":"backend-tool-input-fixture"}');
    put(
      cwd,
      'package-lock.json',
      JSON.stringify({ packages: { 'node_modules/vite': lock.packages['node_modules/vite'] } })
    );
    put(cwd, 'index.html', '<script type="module" src="/src/main.js"></script>');
    put(
      cwd,
      'src/main.js',
      'window.readTool = () => import("../scripts/ci/accounting-migration-admission.mjs"); window.readNative = () => import("../scripts/ci/fixtures/native-input.mjs");'
    );
    for (const path of backendToolPaths) put(cwd, path, 'export const value = 1;');
    put(cwd, 'scripts/ci/fixtures/native-input.mjs', 'export const value = 1;');
    const baseline = commit(cwd);
    const observations = [];
    for (const label of ['app', 'diamond', 'prerender']) {
      await build({
        root: cwd,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          {
            name: 'watch-native-fixtures',
            buildStart() {
              this.addWatchFile(resolve(cwd, 'scripts/ci/fixtures/accounting-migration-admission'));
              this.addWatchFile(resolve(cwd, 'scripts/ci/fixtures/launch-reset'));
            },
          },
          runtimeInputPlugin(label, cwd),
        ],
        build: { outDir: resolve(cwd, 'dist'), emptyOutDir: true },
      });
      observations.push(
        JSON.parse(readFileSync(resolve(cwd, `.client-runtime-${label}.json`), 'utf8'))
      );
    }
    const inputs = makeRuntimeInputs(baseline, observations, cwd);
    assert.equal(inputs.complete, true);
    assert.ok(
      inputs.files.some((entry) => entry.path === 'scripts/ci/accounting-migration-admission.mjs')
    );
    assert.ok(inputs.files.some((entry) => entry.path === 'scripts/ci/fixtures/native-input.mjs'));
    assert.ok(inputs.directories.includes('scripts/ci/fixtures/accounting-migration-admission/'));
    for (const path of [
      'scripts/ci/accounting-migration-admission.mjs',
      'scripts/ci/fixtures/native-input.mjs',
      'scripts/ci/fixtures/accounting-migration-admission/new-proof.json',
      'scripts/ci/fixtures/accounting-migration-admission/qualify.py',
      'scripts/ci/fixtures/launch-reset/maintenance-thaw-repair/qualify.py',
    ]) {
      git(cwd, 'checkout', '-q', '--detach', baseline);
      put(cwd, path, 'export const value = 2;');
      const target = commit(cwd);
      assert.equal(
        qualifiesRuntimeInputs(
          inputs,
          baseline,
          target,
          compareClientBacklog(baseline, target, cwd).paths,
          cwd
        ),
        false,
        path
      );
    }
    git(cwd, 'checkout', '-q', '--detach', baseline);
    rmSync(resolve(cwd, 'scripts/ci/fixtures/native-input.mjs'));
    const deleted = commit(cwd);
    assert.equal(
      qualifiesRuntimeInputs(
        inputs,
        baseline,
        deleted,
        compareClientBacklog(baseline, deleted, cwd).paths,
        cwd
      ),
      false
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('artifact seal covers every byte and refuses duplicate, missing, extra, unsafe and symlink paths', () => {
  const cwd = temp();
  try {
    put(cwd, 'index.html', 'real bytes');
    const manifest = `${hash('real bytes')}  ./index.html\n`;
    put(cwd, '.release-manifest.sha256', manifest);
    assert.equal(verifyImmutableBundle(cwd, manifest), hash(manifest));
    put(cwd, 'extra.txt', 'unsealed');
    assert.throws(() => verifyImmutableBundle(cwd, manifest));
    rmSync(resolve(cwd, 'extra.txt'));
    assert.throws(() => verifyImmutableBundle(cwd, manifest + manifest));
    assert.throws(() => verifyImmutableBundle(cwd, `${hash('real bytes')}  ./../escape\n`));
    put(cwd, 'index.html', 'changed bytes');
    assert.throws(() => verifyImmutableBundle(cwd, manifest));
    rmSync(resolve(cwd, 'index.html'));
    symlinkSync('outside', resolve(cwd, 'index.html'));
    assert.throws(() => verifyImmutableBundle(cwd, manifest));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('receipt source binding and metadata reject missing, expired, PR, foreign or truncated evidence', () => {
  const sha = 'a'.repeat(40);
  const receipt = {
    schema: 1,
    kind: 'retained-client-runtime',
    runtimeSha: sha,
    verificationSha: sha,
    sourceRunId: '12',
    sourceTriggerSha: sha,
    repositoryId: '34',
    originalPublisherRunId: '56',
    originalArtifactId: 78,
    manifestSHA256: 'b'.repeat(64),
    buildInfoSHA256: 'c'.repeat(64),
    paths: [],
    inputs: { sourceSha: sha, complete: true },
  };
  assert.equal(readRetentionReceipt(receipt, '12', sha, '34').runtimeSha, sha);
  for (const override of [
    { sourceRunId: '99' },
    { sourceTriggerSha: 'd'.repeat(40) },
    { repositoryId: '99' },
    { runtimeSha: 'short' },
    { inputs: null },
    { paths: ['../escape'] },
  ])
    assert.throws(() => readRetentionReceipt({ ...receipt, ...override }, '12', sha, '34'));
  const artifact = {
    id: 91,
    name: 'club-arena-retained-runtime',
    expired: false,
    workflow_run: {
      id: 12,
      head_sha: sha,
      head_branch: 'main',
      repository_id: 34,
      head_repository_id: 34,
    },
  };
  assert.equal(receiptArtifactId({ total_count: 1, artifacts: [artifact] }, '12', sha, '34'), 91);
  assert.throws(() =>
    receiptArtifactId({ total_count: 2, artifacts: [artifact] }, '12', sha, '34')
  );
  assert.throws(() =>
    receiptArtifactId({ total_count: 2, artifacts: [artifact, artifact] }, '12', sha, '34')
  );
  for (const override of [
    { expired: true },
    { workflow_run: { ...artifact.workflow_run, head_branch: 'feature' } },
    { workflow_run: { ...artifact.workflow_run, head_repository_id: 99 } },
  ])
    assert.throws(() =>
      receiptArtifactId(
        { total_count: 1, artifacts: [{ ...artifact, ...override }] },
        '12',
        sha,
        '34'
      )
    );
});

test('missing evidence, origin disagreement and same-SHA repair events use normal publication', async () => {
  for (const error of [
    new Error('missing original inventory'),
    new Error('incomplete immutable bytes'),
  ]) {
    assert.equal(
      (
        await publicationDecision(async () => {
          throw error;
        })
      ).publish,
      true
    );
  }
  const info = Buffer.from(
    JSON.stringify({ ca_sha: 'a'.repeat(40), run_id: '56', built_by: 'publish-club-arena.yml' })
  );
  const manifest = Buffer.from('complete actual immutable manifest');
  const receipt = {
    runtimeSha: 'a'.repeat(40),
    originalPublisherRunId: '56',
    buildInfoSHA256: hash(info),
    manifestSHA256: hash(manifest),
  };
  assertReceiptOrigins(receipt, [info, info], [manifest, manifest]);
  assert.equal(
    (
      await publicationDecision(async () => {
        assertReceiptOrigins(receipt, [info, Buffer.from('{}')], [manifest, manifest]);
        return receipt;
      })
    ).publish,
    true
  );
  const cwd = temp();
  try {
    const output = resolve(cwd, 'output');
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../scripts/ci/client-runtime-retention.mjs', import.meta.url)),
        'admit',
        'a'.repeat(40),
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          GITHUB_EVENT_NAME: 'repository_dispatch',
          GITHUB_OUTPUT: output,
          TMPDIR: scratchParent,
        },
      }
    );
    assert.equal(readFileSync(output, 'utf8'), 'publish=true\n');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('unknown virtual producers and foreign node_modules cannot qualify an actual Vite build', async () => {
  const cwd = temp();
  const foreign = temp();
  try {
    initFixture(cwd);
    put(cwd, '.gitignore', 'dist/\n.client-runtime-*.json\n');
    const realLock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')
    );
    put(cwd, 'package.json', '{"name":"runtime-fixture"}');
    put(
      cwd,
      'package-lock.json',
      JSON.stringify({ packages: { 'node_modules/vite': realLock.packages['node_modules/vite'] } })
    );
    put(foreign, 'node_modules/foreign/input.js', 'export const foreign = 3;');
    put(cwd, 'index.html', '<script type="module" src="/src/main.js"></script>');
    put(
      cwd,
      'src/main.js',
      `import { foreign } from '${resolve(foreign, 'node_modules/foreign/input.js')}'; import custom from 'virtual:unknown'; console.log(foreign, custom);`
    );
    const baseline = commit(cwd);
    const plugin = {
      name: 'unsupported-fixture-producer',
      resolveId(id) {
        if (id === 'virtual:unknown') return '\0unsupported:custom';
      },
      load(id) {
        if (id === '\0unsupported:custom') return 'export default 4';
      },
    };
    await build({
      root: cwd,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin, runtimeInputPlugin('app', cwd)],
      build: { outDir: resolve(cwd, 'dist') },
    });
    const graph = JSON.parse(readFileSync(resolve(cwd, '.client-runtime-app.json'), 'utf8'));
    assert.ok(graph.unknown.includes('unqualified-or-external-dependency-input'));
    assert.ok(graph.unknown.some((entry) => entry.startsWith('unsupported-virtual-input:')));
    assert.throws(() => makeRuntimeInputs(baseline, [graph, graph, graph], cwd));
    const inputs = makeRuntimeInputs(
      baseline,
      ['app', 'diamond', 'prerender'].map((build) => ({ ...graph, build })),
      cwd
    );
    assert.equal(inputs.complete, false);
    assert.throws(() =>
      makeRuntimeInputs(baseline, [{ ...graph, sourceSha: 'a'.repeat(40) }, graph, graph], cwd)
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(foreign, { recursive: true, force: true });
  }
});

test('sealed external font inputs require exact allowed URLs, request identity and every byte', async () => {
  const { FONT_UA, validateFontInputs, verifyFontInputs } =
    await import('../../scripts/ci/client-runtime-font-inputs.mjs');
  const url = 'https://fonts.gstatic.com/s/inter/v19/font.woff2';
  const css = Buffer.from(`@font-face{src:url(${url})}`);
  const font = Buffer.from('original font input');
  const receipt = {
    schema: 1,
    userAgent: FONT_UA,
    files: [
      {
        url: 'https://fonts.googleapis.com/css2?family=Inter',
        sha256: hash(css),
        bytes: css.length,
      },
      { url, sha256: hash(font), bytes: font.length },
    ],
  };
  let calls = 0;
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['User-Agent'], FONT_UA);
    calls++;
    return new Response(url.includes('googleapis') ? css : font);
  };
  await verifyFontInputs(receipt, fetcher);
  assert.equal(calls, 2);
  for (const invalid of [
    undefined,
    { ...receipt, userAgent: 'different' },
    { ...receipt, files: [receipt.files[0]] },
    {
      ...receipt,
      files: [receipt.files[0], { ...receipt.files[1], url: 'https://evil.invalid/font' }],
    },
    {
      ...receipt,
      files: [receipt.files[0], { ...receipt.files[1], url: 'https://fonts.gstatic.com/unknown' }],
    },
    {
      ...receipt,
      files: [
        receipt.files[0],
        { ...receipt.files[1], url: 'https://user@fonts.gstatic.com/s/font' },
      ],
    },
  ])
    assert.throws(() => validateFontInputs(invalid));
  await assert.rejects(verifyFontInputs(receipt, async () => new Response('changed')));
  await assert.rejects(verifyFontInputs(receipt, async () => new Response('', { status: 503 })));
  await assert.rejects(
    verifyFontInputs(receipt, async () => {
      throw new Error('timeout');
    })
  );
  const incompleteCss = Buffer.from(
    `@font-face{src:url(${url})} @font-face{src:url(https://fonts.gstatic.com/s/inter/v19/other.woff2)}`
  );
  await assert.rejects(
    verifyFontInputs(
      {
        ...receipt,
        files: [
          { ...receipt.files[0], sha256: hash(incompleteCss), bytes: incompleteCss.length },
          receipt.files[1],
        ],
      },
      async (url) => new Response(url.includes('googleapis') ? incompleteCss : font)
    )
  );
  assert.equal(
    (
      await publicationDecision(() =>
        verifyFontInputs(receipt, async () => new Response('changed'))
      )
    ).publish,
    true
  );
});

test('locked Vite SSR aggregate CSS records real source inputs without inventing a source file', async () => {
  const cwd = temp();
  try {
    initFixture(cwd);
    put(cwd, '.gitignore', 'dist/\n.client-runtime-*.json\n');
    const lock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')
    );
    put(cwd, 'package.json', '{"name":"ssr-fixture"}');
    put(
      cwd,
      'package-lock.json',
      JSON.stringify({ packages: { 'node_modules/vite': lock.packages['node_modules/vite'] } })
    );
    put(cwd, 'src/main.js', "import './page.css'; export const page = 'SSR';");
    put(cwd, 'src/page.css', 'body{color:red}');
    commit(cwd);
    await build({
      root: cwd,
      configFile: false,
      logLevel: 'silent',
      plugins: [runtimeInputPlugin('prerender', cwd)],
      build: {
        ssr: resolve(cwd, 'src/main.js'),
        ssrEmitAssets: true,
        cssCodeSplit: false,
        outDir: resolve(cwd, 'dist'),
      },
    });
    const graph = JSON.parse(readFileSync(resolve(cwd, '.client-runtime-prerender.json'), 'utf8'));
    assert.deepEqual(graph.unknown, []);
    assert.ok(graph.files.includes('src/page.css'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('focused cash verification requires the newest exact successful protected publisher', () => {
  const target = 'a'.repeat(40);
  const run = {
    id: 123,
    head_sha: target,
    path: '.github/workflows/publish-club-arena.yml',
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    repository: { id: 456 },
  };
  assert.equal(focusedRetentionPublisher({ workflow_runs: [run] }, target, '456'), '123');
  for (const changes of [
    { head_branch: 'branch' },
    { head_sha: 'b'.repeat(40) },
    { path: 'other.yml' },
    { status: 'in_progress' },
    { conclusion: 'failure' },
    { event: 'pull_request' },
    { repository: { id: 999 } },
  ]) {
    assert.throws(() =>
      focusedRetentionPublisher({ workflow_runs: [{ ...run, ...changes }] }, target, '456')
    );
  }
  assert.throws(() =>
    focusedRetentionPublisher(
      { workflow_runs: [run, { ...run, id: 124, conclusion: 'failure' }] },
      target,
      '456'
    )
  );
  assert.throws(() => focusedRetentionPublisher({}, target, '456'));
});

test('scoped cash and Club Data verification reuse exact retention proof before generic source alignment', () => {
  const workflow = readFileSync(resolve(' .github/workflows/post-deploy-e2e.yml'.trim()), 'utf8');
  const start = workflow.indexOf(
    "if [ '${{ needs.publication-gate.outputs.cash_observation }}' = true ]"
  );
  const data = workflow.indexOf("FOCUSED_RETENTION='${{ needs.publication-gate.outputs.club_data }}'");
  assert.ok(data > 0 && data < start);
  assert.ok(start > 0);
  const proof = workflow.indexOf(
    'node scripts/ci/client-runtime-retention.mjs focused-harness "$LIVE" "$HERE"',
    start
  );
  const generic = workflow.indexOf(
    'RELATION=$(node scripts/ci/production-e2e-provenance.mjs lineage',
    start
  );
  assert.ok(proof > start && generic > proof);
  const script = readFileSync(resolve('scripts/ci/client-runtime-retention.mjs'), 'utf8');
  const body = script.slice(
    script.indexOf('async function focusedHarness'),
    script.indexOf('async function main')
  );
  assert.match(body, /receiptArtifactId\(metadata, runId, target, repositoryId\)/);
  assert.match(body, /receipt.runtimeSha !== live \|\| receipt.verificationSha !== target/);
  assert.match(body, /await requireCurrentReceipt\(receipt\)/);
  assert.match(body, /finally/);
});

test('a moved origin names every differing field and is re-admitted against what it now serves', async () => {
  const info = (sha, run) =>
    Buffer.from(JSON.stringify({ ca_sha: sha, run_id: run, built_by: 'publish-club-arena.yml' }));
  const manifest = Buffer.from('retained immutable manifest');
  const retained = info('d'.repeat(40), '45333099623');
  const receipt = {
    runtimeSha: 'd'.repeat(40),
    verificationSha: 'b'.repeat(40),
    originalPublisherRunId: '45333099623',
    buildInfoSHA256: hash(retained),
    manifestSHA256: hash(manifest),
  };
  // 45334000482: another publisher committed 74d10c32 while this run waited.
  const moved = info('7'.repeat(40), '45333715752');
  let thrown;
  try {
    assertReceiptOrigins(receipt, [moved, moved], [Buffer.from('newer manifest'), manifest]);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof RetainedOriginMovedError);
  assert.match(thrown.message, /https:\/\/ca-static\.smarter\.poker: ca_sha d{40} -> 7{40}, run_id 45333099623 -> 45333715752/);
  assert.match(thrown.message, /release manifest bytes/);
  assert.match(thrown.message, /https:\/\/smarter\.poker\/hub\/club-arena: ca_sha/);

  const fresh = { ...receipt, runtimeSha: '7'.repeat(40), originalPublisherRunId: '45333715752' };
  const lines = [];
  const result = await finalizeRetention(receipt, {
    requireCurrent: async () => {
      throw thrown;
    },
    readmit: async (target) => {
      assert.equal(target, receipt.verificationSha);
      return fresh;
    },
    log: (line) => lines.push(line),
  });
  assert.equal(result, fresh);
  assert.match(lines[0], /re-admitted b{40} against the runtime it now serves/);

  // An unchanged origin keeps the original receipt and never re-admits.
  assert.equal(
    await finalizeRetention(receipt, {
      requireCurrent: async () => {},
      readmit: async () => assert.fail('must not re-admit'),
    }),
    receipt
  );
  // A refused re-admission still fails, naming both reasons.
  await assert.rejects(
    finalizeRetention(receipt, {
      requireCurrent: async () => {
        throw thrown;
      },
      readmit: async () => {
        throw new Error('The complete backlog changes client build inputs or an unclassified path.');
      },
    }),
    /no longer serves retained runtime[\s\S]*Re-admission of b{40}[\s\S]*client build inputs/
  );
  // Any other receipt failure is not re-admitted.
  await assert.rejects(
    finalizeRetention(receipt, {
      requireCurrent: async () => {
        throw new Error('The complete client backlog differs from its receipt.');
      },
      readmit: async () => assert.fail('must not re-admit'),
    }),
    /differs from its receipt/
  );
});

test('an obsolete browser run yields only to a proven published descendant on both endpoints', async () => {
  const { replacedPublication } = await import('../../scripts/ci/client-runtime-retention.mjs');
  const selected = 'a'.repeat(40);
  const live = 'b'.repeat(40);
  const info = Buffer.from(JSON.stringify({
    ca_sha: live, run_id: '123', built_by: 'publish-club-arena.yml',
  }));
  const check = (overrides = {}) => replacedPublication(selected, '122', {
    read: async () => [info, info],
    descendant: (from, to) => from === selected && to === live,
    prove: (baseline) => assert.equal(baseline.run_id, '123'),
    ...overrides,
  });
  assert.equal(await check(), live);
  assert.equal(await check({ descendant: () => false }), null);
  assert.equal(await check({ read: async () => [info, Buffer.from('{}')] }), null);
  assert.equal(await check({ prove: () => { throw new Error('missing job proof'); } }), null);
  assert.equal(await check({ read: async () => { throw new Error('offline'); } }), null);
  for (const change of [{ run_id: '122' }, { ca_sha: selected }, { ca_sha: 'short' }, { built_by: 'other' }]) {
    const bad = Buffer.from(JSON.stringify({ ...JSON.parse(info), ...change }));
    assert.equal(await check({ read: async () => [bad, bad], descendant: () => true }), null);
  }
  const workflow = readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8');
  assert.match(workflow, /client-runtime-retention\.mjs replaced "\$SELECTED_SHA" "\$SOURCE_RUN_ID"/);
  assert.match(workflow, /steps\.client-target\.outputs\.superseded != 'true'/);
});

test('a replacement finishing across admission needs two unchanged origins and final evidence', async () => {
  const { replacedPublication, requireCompletedPublisher } =
    await import('../../scripts/ci/client-runtime-retention.mjs');
  const live = 'b'.repeat(40);
  const info = Buffer.from(JSON.stringify({
    ca_sha: live, run_id: '123', built_by: 'publish-club-arena.yml',
  }));
  for (const scenario of ['completed', 'still running', 'rollback', 'split', 'rewind', 'missing job', 'wrong repo', 'queued']) {
    let attempts = 0, waits = 0, reads = 0, ancestry = 0;
    const result = await replacedPublication('a'.repeat(40), '122', {
      read: async () => {
        if (++reads === 2 && scenario === 'rollback') return [Buffer.from('{}'), Buffer.from('{}')];
        if (reads === 2 && scenario === 'split') return [info, Buffer.from('{}')];
        return [info, info];
      },
      descendant: () => ++ancestry === 1 || scenario !== 'rewind',
      sleep: async (ms) => { assert.equal(ms, 30_000); waits++; },
      prove: () => {
        attempts++;
        requireCompletedPublisher({
          path: '.github/workflows/publish-club-arena.yml',
          head_branch: 'main',
          event: 'push',
          repository: { id: scenario === 'wrong repo' ? 8 : 7 },
          status: scenario === 'queued' ? 'queued' :
            attempts === 1 || scenario === 'still running' ? 'in_progress' : 'completed',
        }, '7');
        if (scenario === 'missing job') throw new Error('missing origin proof');
      },
    });
    assert.equal(result, scenario === 'completed' ? live : null, scenario);
    assert.equal(waits, ['wrong repo', 'queued'].includes(scenario) ? 0 : 1, scenario);
    assert.equal(attempts, waits + 1, scenario);
  }
});

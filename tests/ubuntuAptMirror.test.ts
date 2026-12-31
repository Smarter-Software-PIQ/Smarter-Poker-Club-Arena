import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('Ubuntu package installs go through one entry point and one mirror list', () => {
  it('selects the shared mirror before both browser and native package installs', () => {
    const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const native = workflow.jobs.accounting_postgres.steps.find(
      (step: { name?: string }) =>
        step.name === 'Install PostgreSQL 17 tools without a default database service'
    ).run;
    // The native install runs the one shared installer; it selects the mirror
    // through the one entry point before copying the Ubuntu sources it
    // installs from, whatever PG_UBUNTU_MIRROR says (the accounting job's text
    // is pinned by scripts/qualification/ci-accounting-inputs.json and keeps
    // its historical flag).
    expect(native).toContain('bash .github/actions/install-postgres-17/install.sh');
    const shared = readFileSync('.github/actions/install-postgres-17/install.sh', 'utf8');
    expect(shared).not.toMatch(/if \[ "\$\{PG_UBUNTU_MIRROR/);
    expect(shared).toContain('PG_UBUNTU_APT="$GITHUB_WORKSPACE/scripts/ci/ubuntu-apt.sh"');
    const setup = shared.indexOf('bash "$PG_UBUNTU_APT" setup');
    expect(setup).toBeGreaterThan(0);
    expect(setup).toBeLessThan(shared.indexOf('pg_select_ubuntu_sources /etc/apt "$pg_sources"'));
    expect(setup).toBeLessThan(shared.indexOf('pg_attempt sudo apt-get'));
    // Every attempt is bounded and a retry starts on a different mirror.
    expect(shared).toContain('until timeout --kill-after=15 "$bound" "$@"; do');
    expect(shared).toContain('bash "$PG_UBUNTU_APT" rotate');
    const install = workflow.jobs['css-beats-e2e'].steps.find(
      (step: { name?: string }) => step.name === 'Install Chromium and WebKit'
    );
    expect(install.run).toBe(
      'bash scripts/ci/ubuntu-apt.sh run npx playwright install chromium webkit --with-deps'
    );
  });

  // EVERY BROWSER SYSTEM-PACKAGE INSTALL, NOT THE TWO THAT HIT IT FIRST
  // (2026-10-26). The mirror selection reached ci.yml's CSS beats and
  // accounting jobs on 2026-10-22, and nowhere else. Post-deploy E2E kept the
  // Azure mirror: on 2026-10-26 its browser install fetched 97 MB at 27 kB/s
  // for 59 minutes, and the client certificate hit its 80-minute cap before
  // the sweep.
  //
  // ONE ENTRY POINT FOR EVERY UBUNTU PACKAGE INSTALL (2026-11-19). Selecting
  // a mirror in an earlier line was not enough: the primary then stalled
  // Post-Deploy E2E for 20+ minutes with no per-attempt bound and no other
  // host to retry on, and two workflows ran apt-get with no selection at all.
  // Every line that installs Ubuntu packages - apt directly or Playwright's
  // --with-deps/install-deps - runs inside scripts/ci/ubuntu-apt.sh, and
  // PostgreSQL installs go through install-postgres-17, which runs it too.
  it('routes every Ubuntu package install in every workflow through the one entry point', () => {
    const entry = 'bash scripts/ci/ubuntu-apt.sh ';
    const installsPackages =
      /\b(?:apt-get|apt)\s+(?:-\S+\s+)*(?:update|install|upgrade|dist-upgrade)\b|npx playwright (?:install-deps\b|install\b[^\n]*--with-deps)/;
    const missing: string[] = [];
    let installs = 0;
    let postgres = 0;
    for (const file of readdirSync('.github/workflows').filter((name) => /\.ya?ml$/.test(name))) {
      const text = readFileSync(join('.github/workflows', file), 'utf8');
      // A direct call bypasses the per-attempt bound and the retry.
      if (text.includes('python3 scripts/ci/ubuntu-apt-mirror.py'))
        missing.push(`${file}: calls ubuntu-apt-mirror.py directly`);
      const workflow = parse(text);
      for (const [jobId, job] of Object.entries(
        (workflow?.jobs ?? {}) as Record<
          string,
          { steps?: { name?: string; run?: string; uses?: string }[] }
        >
      )) {
        for (const step of job.steps ?? []) {
          if (step.uses === './.github/actions/install-postgres-17') postgres += 1;
          const run = typeof step.run === 'string' ? step.run : '';
          if (run.includes('.github/actions/install-postgres-17/install.sh')) postgres += 1;
          for (const line of run.split('\n')) {
            const code = line.replace(/(^|\s)#.*$/, '');
            const install = code.search(installsPackages);
            if (install < 0) continue;
            installs += 1;
            const at = code.indexOf(entry);
            if (at < 0 || at > install)
              missing.push(`${file} ${jobId}: ${step.name ?? line.trim()}`);
          }
        }
      }
    }
    expect(installs).toBeGreaterThanOrEqual(20);
    expect(postgres).toBeGreaterThanOrEqual(50);
    expect(missing).toEqual([]);
  });

  it('keeps every other Ubuntu package install in the shared actions behind the entry point', () => {
    const offenders: string[] = [];
    for (const action of readdirSync('.github/actions')) {
      for (const file of readdirSync(join('.github/actions', action))) {
        const text = readFileSync(join('.github/actions', action, file), 'utf8');
        if (!/\bapt-get\b[^\n]*\b(?:update|install)\b/.test(text)) continue;
        if (`${action}/${file}` !== 'install-postgres-17/install.sh')
          offenders.push(`${action}/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // A sparse checkout in any job that runs ubuntu-apt.sh or install-postgres-17
  // must carry all three shared apt entry-point files on every sparse-checkout
  // step in that job (primary and retry).
  const APT_SPARSE_NEEDED = [
    'scripts/ci/ubuntu-apt.sh',
    'scripts/ci/ubuntu-apt-mirror.py',
    'scripts/ci/ubuntu-apt-mirrors.txt',
  ] as const;

  const matchesSparsePattern = (rawPattern: string, target: string): boolean => {
    const pat = rawPattern.trim().replace(/^\//, '');
    if (!pat) return false;
    if (pat === '*' || pat === '**') return true;
    const isDir = pat.endsWith('/');
    const clean = pat.replace(/\/+$/, '');
    if (!clean.includes('*') && !clean.includes('?')) {
      return isDir
        ? target.startsWith(`${clean}/`)
        : target === clean || target.startsWith(`${clean}/`);
    }
    const regexSrc = clean
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '__DOUBLE_STAR__')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/__DOUBLE_STAR__/g, '.*');
    return isDir
      ? new RegExp(`^${regexSrc}/`).test(target)
      : new RegExp(`^${regexSrc}(?:$|/)`).test(target);
  };

  const isCoveredBySparseCheckout = (rawSparse: string, target: string): boolean => {
    const lines = rawSparse
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => Boolean(line) && !line.startsWith('#'));
    let included = false;
    for (const line of lines) {
      const negated = line.startsWith('!');
      const pattern = negated ? line.slice(1) : line;
      if (matchesSparsePattern(pattern, target)) {
        included = !negated;
      }
    }
    return included;
  };

  const auditWorkflowSparseAptCoverage = (
    file: string,
    workflow: {
      jobs?: Record<
        string,
        {
          steps?: {
            name?: string;
            run?: string;
            uses?: string;
            with?: Record<string, unknown>;
          }[];
        }
      >;
    } | null
  ): { sparseStepsChecked: number; missing: string[] } => {
    let sparseStepsChecked = 0;
    const missing: string[] = [];
    for (const [jobId, job] of Object.entries(workflow?.jobs ?? {})) {
      const steps = job.steps ?? [];
      const jobRunsAptOrPostgres = steps.some((step) => {
        const run = typeof step.run === 'string' ? step.run : '';
        const sparse = String(step.with?.['sparse-checkout'] ?? '');
        return (
          run.includes('ubuntu-apt.sh') ||
          step.uses === './.github/actions/install-postgres-17' ||
          run.includes('.github/actions/install-postgres-17') ||
          sparse.includes('.github/actions/install-postgres-17')
        );
      });
      if (!jobRunsAptOrPostgres) continue;
      steps.forEach((step, idx) => {
        if (step.with?.['sparse-checkout'] === undefined) return;
        sparseStepsChecked += 1;
        const spec = String(step.with['sparse-checkout'] ?? '');
        const uncovered = APT_SPARSE_NEEDED.filter(
          (target) => !isCoveredBySparseCheckout(spec, target)
        );
        if (uncovered.length > 0) {
          missing.push(
            `${file} :: ${jobId} :: ${step.name ?? `step#${idx + 1}`} missing ${uncovered.join(', ')}`
          );
        }
      });
    }
    return { sparseStepsChecked, missing };
  };

  it('checks out ubuntu-apt.sh, ubuntu-apt-mirror.py and ubuntu-apt-mirrors.txt on every sparse-checkout step in any job running ubuntu-apt.sh or install-postgres-17', () => {
    let totalSparseSteps = 0;
    const allMissing: string[] = [];
    for (const file of readdirSync('.github/workflows').filter((name) => /\.ya?ml$/.test(name))) {
      const workflow = parse(readFileSync(join('.github/workflows', file), 'utf8'));
      const { sparseStepsChecked, missing } = auditWorkflowSparseAptCoverage(file, workflow);
      totalSparseSteps += sparseStepsChecked;
      allMissing.push(...missing);
    }
    expect(totalSparseSteps).toBeGreaterThanOrEqual(10);
    expect(allMissing).toEqual([]);
  });

  it('rejects a sparse-checkout job calling ubuntu-apt.sh without ubuntu-apt-mirrors.txt on primary or retry checkout and passes once restored', () => {
    const brokenPrimary = parse(`
jobs:
  e2e-sparse:
    runs-on: ubuntu-latest
    steps:
      - name: Check out the code
        uses: actions/checkout@v4
        with:
          sparse-checkout: |
            package.json
            scripts/ci/*.sh
            scripts/ci/ubuntu-apt-mirror.py
      - name: Install browser
        run: bash scripts/ci/ubuntu-apt.sh run npx playwright install chromium --with-deps
`);
    expect(auditWorkflowSparseAptCoverage('synthetic.yml', brokenPrimary).missing).toEqual([
      'synthetic.yml :: e2e-sparse :: Check out the code missing scripts/ci/ubuntu-apt-mirrors.txt',
    ]);

    const brokenRetry = parse(`
jobs:
  e2e-sparse:
    runs-on: ubuntu-latest
    steps:
      - name: Check out the code
        uses: actions/checkout@v4
        with:
          sparse-checkout: |
            package.json
            scripts/ci/*.sh
            scripts/ci/ubuntu-apt-mirror.py
            scripts/ci/ubuntu-apt-mirrors.txt
      - name: Check out once more when the first try did not finish
        uses: actions/checkout@v4
        with:
          sparse-checkout: |
            package.json
            scripts/ci/*.sh
            scripts/ci/ubuntu-apt-mirror.py
      - name: Install browser
        run: bash scripts/ci/ubuntu-apt.sh run npx playwright install chromium --with-deps
`);
    expect(auditWorkflowSparseAptCoverage('synthetic.yml', brokenRetry).missing).toEqual([
      'synthetic.yml :: e2e-sparse :: Check out once more when the first try did not finish missing scripts/ci/ubuntu-apt-mirrors.txt',
    ]);

    const fixedBoth = parse(`
jobs:
  e2e-sparse:
    runs-on: ubuntu-latest
    steps:
      - name: Check out the code
        uses: actions/checkout@v4
        with:
          sparse-checkout: |
            package.json
            scripts/ci/*.sh
            scripts/ci/ubuntu-apt-mirror.py
            scripts/ci/ubuntu-apt-mirrors.txt
      - name: Check out once more when the first try did not finish
        uses: actions/checkout@v4
        with:
          sparse-checkout: |
            package.json
            scripts/ci/*.sh
            scripts/ci/ubuntu-apt-mirror.py
            scripts/ci/ubuntu-apt-mirrors.txt
      - name: Install browser
        run: bash scripts/ci/ubuntu-apt.sh run npx playwright install chromium --with-deps
`);
    expect(auditWorkflowSparseAptCoverage('synthetic.yml', fixedBoth)).toEqual({
      sparseStepsChecked: 2,
      missing: [],
    });
  });

  it('restores default-branch ubuntu-apt files before installing Playwright in historical-revision certification checkouts', () => {
    const wf = parse(readFileSync('.github/workflows/club-create-certification.yml', 'utf8'));
    const steps: { name?: string; run?: string }[] = wf.jobs.certify.steps ?? [];
    const checkoutIdx = steps.findIndex(
      (step) => step.name === 'Checkout The Exact Published Revision'
    );
    const installIdx = steps.findIndex((step) =>
      String(step.run ?? '').includes('bash scripts/ci/ubuntu-apt.sh run npx playwright install')
    );
    expect(checkoutIdx).toBeGreaterThanOrEqual(0);
    expect(installIdx).toBeGreaterThan(checkoutIdx);
    const installRun = String(steps[installIdx].run ?? '');
    for (const target of APT_SPARSE_NEEDED) {
      expect(installRun).toContain(target);
    }
    expect(installRun.indexOf('git checkout')).toBeGreaterThanOrEqual(0);
    expect(installRun.indexOf('git checkout')).toBeLessThan(
      installRun.indexOf('bash scripts/ci/ubuntu-apt.sh ')
    );
  });

  // THE IMAGE USES THE SAME LIST (2026-11-19). #11404 gave the native
  // qualification image its own hand-written mirror list; now it installs
  // through the same entry point and list as every workflow.
  it('builds the native qualification image through the same entry point and mirror list', () => {
    const dockerfile = readFileSync(
      'scripts/verification-harness/leaderboard-native-function-batch.Dockerfile',
      'utf8'
    );
    expect(dockerfile).toContain('COPY ubuntu-apt.sh ubuntu-apt-mirrors.txt /opt/ca-apt/');
    expect(dockerfile).toMatch(
      /RUN UBUNTU_APT_IMAGE=1 UBUNTU_APT_ATTEMPTS=\d+ UBUNTU_APT_ATTEMPT_SECONDS=\d+ \\\n\s+bash \/opt\/ca-apt\/ubuntu-apt\.sh install /
    );
    // No private copy of the list or of the apt calls.
    expect(dockerfile).not.toMatch(/https?:\/\/[a-z0-9.-]*ubuntu\.com/);
    expect(dockerfile).not.toMatch(/apt-get (?:update|install)/);
    const build = readFileSync(
      'scripts/verification-harness/leaderboard-native-function-batch-build.sh',
      'utf8'
    );
    const copy = build.indexOf(
      'cp "$here/../ci/ubuntu-apt.sh" "$here/../ci/ubuntu-apt-mirrors.txt" "$scratch/"'
    );
    expect(copy).toBeGreaterThan(0);
    expect(copy).toBeLessThan(build.indexOf('docker build'));
  });

  it('refuses a shared mirror list with fewer than two hosts or a foreign entry', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'URIs: https://archive.ubuntu.com/ubuntu\n'
      );
      for (const list of [
        '# none\n',
        'http://archive.ubuntu.com/ubuntu\n',
        'http://a.example/ubuntu\nftp://b/ubuntu\n',
      ]) {
        writeFileSync(join(root, 'mirrors.txt'), list);
        expect(() =>
          execFileSync(
            'python3',
            [
              'scripts/ci/ubuntu-apt-mirror.py',
              '--root',
              root,
              '--mirrors',
              join(root, 'mirrors.txt'),
            ],
            { stdio: 'pipe' }
          )
        ).toThrow();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('bounds client browser installation before any production identity can be created', () => {
    const workflow = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
    const job = workflow.jobs['production-e2e'];
    const installIndex = job.steps.findIndex(
      (step: { name?: string }) => step.name === 'Install Chromium and WebKit'
    );
    expect(installIndex).toBeGreaterThanOrEqual(0);
    const install = job.steps[installIndex];
    // Successful job121591382452 installed in49s; job121619175020 took
    // 49m32s, then created a fixture before hitting its80m job ceiling.
    // Ten minutes allows >12x the successful install without spending the
    // suite's proof and cleanup budget on dependency setup.
    expect(install['timeout-minutes']).toBeGreaterThan(0);
    expect(install['timeout-minutes']).toBeLessThanOrEqual(10);
    expect(install['continue-on-error']).not.toBe(true);
    // 150 since 2026-12-04, with the deployed-page step bounded inside it
    // (tests/the-client-certificate-keeps-its-log.law.test.ts).
    expect(job['timeout-minutes']).toBe(150);
    const liveIndex = job.steps.findIndex((step: { id?: string }) => step.id === 'live');
    expect(liveIndex).toBeGreaterThan(installIndex);
    expect(job.steps[liveIndex].if).toBeUndefined();
    const creates = job.steps.filter((step: { run?: string }) =>
      /production-e2e-account\.mjs create/.test(step.run ?? '')
    );
    expect(creates.length).toBeGreaterThanOrEqual(2);
    for (const step of creates) {
      expect(job.steps.indexOf(step)).toBeGreaterThan(liveIndex);
      expect(step.if).toContain("steps.live.outputs.ready == 'true'");
    }
  });

  it('never sets a workflow step timeout-minutes tighter than ubuntu-apt.sh default 9-minute retry budget', () => {
    const tooTight: string[] = [];
    for (const file of readdirSync('.github/workflows').filter((name) => /\.ya?ml$/.test(name))) {
      const workflow = parse(readFileSync(join('.github/workflows', file), 'utf8'));
      for (const [jobId, job] of Object.entries(
        (workflow?.jobs ?? {}) as Record<
          string,
          { steps?: { name?: string; run?: string; 'timeout-minutes'?: number }[] }
        >
      )) {
        for (const step of job.steps ?? []) {
          const run = typeof step.run === 'string' ? step.run : '';
          if (!run.includes('ubuntu-apt.sh')) continue;
          const timeoutMin = step['timeout-minutes'];
          if (typeof timeoutMin === 'number' && timeoutMin < 10) {
            tooTight.push(
              `${file} :: ${jobId} :: ${step.name ?? 'unnamed'} (${timeoutMin}m < 10m)`
            );
          }
        }
      }
    }
    expect(tooTight).toEqual([]);
  });

  it('changes only active Azure Ubuntu URIs, preserves trust and is idempotent', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      const legacy = join(root, 'sources.list');
      const modern = join(root, 'sources.list.d', 'ubuntu.sources');
      const unrelated = join(root, 'sources.list.d', 'other.list');
      writeFileSync(
        legacy,
        '# http://azure.archive.ubuntu.com/ubuntu\ndeb [signed-by=/key] http://azure.archive.ubuntu.com/ubuntu/ noble main\n'
      );
      writeFileSync(
        modern,
        'Types: deb\nURIs: https://azure.archive.ubuntu.com/ubuntu\nSuites: noble noble-updates\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n'
      );
      const other =
        'deb https://example.com/ubuntu noble main\ndeb https://azure.archive.ubuntu.com/ubuntu-extra noble main\n';
      writeFileSync(unrelated, other);
      const run = () =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          encoding: 'utf8',
        });
      expect(run()).toContain('updated 2 source files');
      expect(readFileSync(legacy, 'utf8')).toBe(
        '# http://azure.archive.ubuntu.com/ubuntu\ndeb [signed-by=/key] https://archive.ubuntu.com/ubuntu/ noble main\n'
      );
      expect(readFileSync(modern, 'utf8')).toBe(
        'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu\nSuites: noble noble-updates\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n'
      );
      expect(readFileSync(unrelated, 'utf8')).toBe(other);
      expect(run()).toContain('updated 0 source files');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rewrites referenced hosted mirrorlists while preserving weights, comments and trust', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      const source = join(root, 'sources.list.d', 'ubuntu.sources');
      const definition =
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n# mirror+file:/etc/apt/unused.txt\n';
      writeFileSync(source, definition);
      const mirror = join(root, 'apt-mirrors.txt');
      writeFileSync(
        mirror,
        'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n# http://azure.archive.ubuntu.com/ubuntu\nhttps://example.com/ubuntu\tpriority:3 # http://azure.archive.ubuntu.com/ubuntu\n'
      );
      const unused = 'http://azure.archive.ubuntu.com/ubuntu\n';
      writeFileSync(join(root, 'unused.txt'), unused);
      const run = () =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          encoding: 'utf8',
        });
      expect(run()).toContain('updated 1 source files');
      expect(readFileSync(source, 'utf8')).toBe(definition);
      expect(readFileSync(mirror, 'utf8')).toBe(
        'https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n# http://azure.archive.ubuntu.com/ubuntu\nhttps://example.com/ubuntu\tpriority:3 # http://azure.archive.ubuntu.com/ubuntu\n' +
          'http://us.archive.ubuntu.com/ubuntu\tpriority:4 # ca-shared: scripts/ci/ubuntu-apt-mirrors.txt\n' +
          'http://azure.archive.ubuntu.com/ubuntu/\tpriority:5 # ca-fallback: replaced mirror, tried last\n'
      );
      expect(readFileSync(join(root, 'unused.txt'), 'utf8')).toBe(unused);
      expect(run()).toContain('updated 0 source files');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // THE RUNNERS MOVED MIRRORS (2026-11-18). Hosted runners now resolve Ubuntu
  // through a regional EC2 mirror in their mirrorlist. The script matched
  // azure.archive.ubuntu.com only, printed "updated 0 source files", and the
  // Post-Deploy E2E browser install hit its 10-minute bound in 3 of 7 failed
  // runs (44332156955, 44268660943, 44239575898). Every regional or cloud
  // subdomain of the archive is a hosted mirror; the primary, security and
  // ports hosts and look-alike paths are not.
  it('rewrites any regional cloud archive mirror, including EC2, and nothing else', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n'
      );
      const mirror = join(root, 'apt-mirrors.txt');
      writeFileSync(
        mirror,
        'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\nhttp://security.ubuntu.com/ubuntu/\tpriority:3\nhttp://ports.ubuntu.com/ubuntu-ports/\tpriority:4\nhttp://us.archive.ubuntu.com/ubuntu-extra/\tpriority:5\n'
      );
      const run = () =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          encoding: 'utf8',
        });
      const first = run();
      expect(first).toContain('updated 1 source files');
      expect(first).toContain('us-east-2.ec2.archive.ubuntu.com');
      expect(readFileSync(mirror, 'utf8')).toBe(
        'https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\nhttp://security.ubuntu.com/ubuntu/\tpriority:3\nhttp://ports.ubuntu.com/ubuntu-ports/\tpriority:4\nhttp://us.archive.ubuntu.com/ubuntu-extra/\tpriority:5\n' +
          'http://azure.archive.ubuntu.com/ubuntu\tpriority:6 # ca-shared: scripts/ci/ubuntu-apt-mirrors.txt\n' +
          'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:7 # ca-fallback: replaced mirror, tried last\n'
      );
      expect(run()).toContain('updated 0 source files');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // A STALLED MIRROR FAILS OVER (2026-11-19). Every fallback line named the
  // primary host, so when the primary stalled, Post-Deploy E2E's live-table
  // browser install hung for 20+ minutes (run 44519687021) with nowhere else
  // to go. The replaced cloud mirror stays listed last, and an idle fetch gives
  // up after 30 s so apt's mirror method reaches it.
  it('keeps the replaced mirror as a last fallback and bounds every idle fetch', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\nComponents: main\n'
      );
      const mirror = join(root, 'apt-mirrors.txt');
      writeFileSync(mirror, 'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\n');
      const run = () =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          encoding: 'utf8',
        });
      expect(run()).toContain('bounded fetches set');
      expect(readFileSync(mirror, 'utf8')).toBe(
        'https://archive.ubuntu.com/ubuntu/\tpriority:1\n' +
          'http://us.archive.ubuntu.com/ubuntu\tpriority:2 # ca-shared: scripts/ci/ubuntu-apt-mirrors.txt\n' +
          'http://azure.archive.ubuntu.com/ubuntu\tpriority:3 # ca-shared: scripts/ci/ubuntu-apt-mirrors.txt\n' +
          'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:4 # ca-fallback: replaced mirror, tried last\n'
      );
      expect(readFileSync(join(root, 'apt.conf.d', '80-ca-bounded-fetch'), 'utf8')).toBe(
        'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "3";\nDPkg::Lock::Timeout "60";\n'
      );
      const again = run();
      expect(again).toContain('updated 0 source files');
      expect(again).toContain('bounded fetches already set');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const entryPoint = (root: string, args: string[], env: Record<string, string> = {}) =>
    execFileSync('bash', ['scripts/ci/ubuntu-apt.sh', ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, UBUNTU_APT_ROOT: root, UBUNTU_APT_SUDO: '', ...env },
    });
  const firstHost = (list: string) =>
    list
      .split('\n')
      .filter((line) => /priority:\d+/.test(line.split('#')[0]))
      .sort(
        (a, b) => Number(/priority:(\d+)/.exec(a)![1]) - Number(/priority:(\d+)/.exec(b)![1])
      )[0]
      .split(/\s/)[0];

  // A STALLED ATTEMPT IS CUT OFF AND RETRIED ON ANOTHER HOST (2026-11-19).
  it('bounds every attempt and retries a stalled install on a different mirror', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-entry-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\nComponents: main\n'
      );
      const mirror = join(root, 'apt-mirrors.txt');
      writeFileSync(mirror, 'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\n');
      const seen = join(root, 'seen.txt');
      // Each attempt records the host apt would try first; the first two
      // attempts hang past the one-second bound, the third succeeds.
      const probe =
        `python3 -c "import re,sys; t=open(sys.argv[1]).read().splitlines(); ` +
        `e=[l for l in t if re.search('priority:[0-9]+', l.split('#')[0])]; ` +
        `e.sort(key=lambda l:int(re.search('priority:([0-9]+)', l).group(1))); ` +
        `open(sys.argv[2],'a').write(e[0].split()[0]+chr(10))" "${mirror}" "${seen}"; ` +
        `[ "$(wc -l < "${seen}")" -ge 3 ] || sleep 10`;
      const started = Date.now();
      entryPoint(root, ['run', 'sh', '-c', probe], { UBUNTU_APT_ATTEMPT_SECONDS: '1' });
      expect(Date.now() - started).toBeLessThan(9000);
      const hosts = readFileSync(seen, 'utf8').trim().split('\n');
      expect(hosts).toEqual([
        'https://archive.ubuntu.com/ubuntu/',
        'http://us.archive.ubuntu.com/ubuntu',
        'http://azure.archive.ubuntu.com/ubuntu',
      ]);
      expect(firstHost(readFileSync(mirror, 'utf8'))).toBe(
        'http://azure.archive.ubuntu.com/ubuntu'
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails after its bounded attempts instead of holding the step', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-entry-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'URIs: mirror+file:/etc/apt/apt-mirrors.txt\n'
      );
      writeFileSync(
        join(root, 'apt-mirrors.txt'),
        'https://archive.ubuntu.com/ubuntu/\tpriority:1\n'
      );
      expect(() => entryPoint(root, ['run', 'false'], { UBUNTU_APT_ATTEMPTS: '2' })).toThrow(
        /failed after 2 attempts on different mirrors/
      );
      expect(() => entryPoint(root, ['run'])).toThrow();
      expect(() => entryPoint(root, ['install'])).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // KEPT PACKAGES (2026-12-30). The image's base is pinned, so what it downloads never
  // changes; a slow mirror failed two required runs in one evening asking for it again.
  it('an image installs its kept packages without a mirror, and asks one when they are bad', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-kept-'));
    try {
      const bin = join(root, 'bin');
      mkdirSync(join(root, 'sources.list.d'));
      mkdirSync(join(root, 'debs'));
      mkdirSync(bin);
      writeFileSync(
        join(root, 'sources.list'),
        'deb http://archive.ubuntu.com/ubuntu/ noble main\n'
      );
      for (const file of ['ubuntu-apt.sh', 'ubuntu-apt-mirrors.txt'])
        writeFileSync(join(root, file), readFileSync(`scripts/ci/${file}`));
      const stub = (name: string, body: string) =>
        writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${root}/log"\n${body}\n`, {
          mode: 0o755,
        });
      stub('apt-get', 'exit 0');
      stub('dpkg', 'grep -q good "$2"');
      const install = () => {
        writeFileSync(join(root, 'log'), '');
        execFileSync('bash', [join(root, 'ubuntu-apt.sh'), 'install', 'bison'], {
          stdio: 'pipe',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            UBUNTU_APT_IMAGE: '1',
            UBUNTU_APT_ROOT: root,
            UBUNTU_APT_SUDO: '',
            UBUNTU_APT_KEEP: join(root, 'keep'),
          },
        });
        return readFileSync(join(root, 'log'), 'utf8');
      };
      expect(install(), 'none kept').toContain(
        'apt-get install -y --no-install-recommends -o Dir::Cache'
      );
      writeFileSync(join(root, 'debs', 'a.deb'), 'good');
      expect(install()).toMatch(/^dpkg --install .*a\.deb\n$/);
      writeFileSync(join(root, 'debs', 'a.deb'), 'broken');
      expect(install()).toMatch(/^dpkg .*\napt-get update\napt-get install /);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('every hosted build of the native image is given the packages main keeps', () => {
    const jobs = Object.values(
      (parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as any).jobs
    ) as any[];
    const builds = jobs.flatMap((job) =>
      (job.steps ?? []).flatMap((step: any, at: number) =>
        String(step.run ?? '').includes('leaderboard-native-function-batch-build.sh')
          ? [{ step, before: job.steps[at - 1] }]
          : []
      )
    );
    expect(builds.length).toBeGreaterThanOrEqual(2);
    for (const { step, before } of builds) {
      expect(before.uses).toMatch(/^actions\/cache@/);
      expect(before.with.path).toBe('~/native-image-debs');
      expect(before.with.key).toContain('leaderboard-native-function-batch.Dockerfile');
      expect(before.if).toBe(step.if);
      expect(step.env.NATIVE_IMAGE_DEBS).toBe('/home/runner/native-image-debs');
    }
  });

  it('points an image without Python at the shared list and rotates it between attempts', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-entry-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list'),
        'deb http://archive.ubuntu.com/ubuntu/ focal main\ndeb http://security.ubuntu.com/ubuntu/ focal-security main\ndeb https://example.com/ubuntu focal main\n'
      );
      const image = { UBUNTU_APT_IMAGE: '1' };
      entryPoint(root, ['setup'], image);
      expect(readFileSync(join(root, 'sources.list'), 'utf8')).toBe(
        'deb mirror+file:/etc/apt/ca-ubuntu-mirrors.txt focal main\ndeb mirror+file:/etc/apt/ca-ubuntu-mirrors.txt focal-security main\ndeb https://example.com/ubuntu focal main\n'
      );
      const shared = readFileSync('scripts/ci/ubuntu-apt-mirrors.txt', 'utf8')
        .split('\n')
        .map((line) => line.replace(/#.*/, '').trim())
        .filter(Boolean);
      expect(shared.length).toBeGreaterThanOrEqual(3);
      const list = join(root, 'ca-ubuntu-mirrors.txt');
      expect(readFileSync(list, 'utf8')).toBe(
        shared.map((uri, i) => `${uri}\tpriority:${i + 1}\n`).join('')
      );
      expect(readFileSync(join(root, 'apt.conf.d', '80-ca-bounded-fetch'), 'utf8')).toBe(
        'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "3";\nDPkg::Lock::Timeout "60";\n'
      );
      entryPoint(root, ['rotate'], image);
      expect(readFileSync(list, 'utf8').split('\n')[0]).toBe(`${shared[1]}\tpriority:1`);
      // Idempotent: a second setup restores the list order and changes no source.
      entryPoint(root, ['setup'], image);
      expect(readFileSync(list, 'utf8').split('\n')[0]).toBe(`${shared[0]}\tpriority:1`);
      expect(readdirSync(root).filter((name) => name.endsWith('.ca-orig'))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('bounds the live-table browser installation too', () => {
    const workflow = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
    const installs = Object.values(
      workflow.jobs as Record<string, { steps?: { name?: string; 'timeout-minutes'?: number }[] }>
    ).flatMap((job) =>
      (job.steps ?? []).filter((step) => step.name === 'Install Chromium and WebKit')
    );
    expect(installs.length).toBeGreaterThanOrEqual(2);
    for (const install of installs) {
      expect(install['timeout-minutes']).toBeGreaterThan(0);
      expect(install['timeout-minutes']).toBeLessThanOrEqual(10);
    }
  });

  it('reaps lingering apt/dpkg lock holders after a timed-out attempt before retrying on the next mirror', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-reap-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\nComponents: main\n'
      );
      writeFileSync(
        join(root, 'apt-mirrors.txt'),
        'https://archive.ubuntu.com/ubuntu/\tpriority:1\n'
      );
      const events = join(root, 'events.log');
      const reapHook = join(root, 'reap.sh');
      writeFileSync(reapHook, `#!/usr/bin/env bash\necho "reap:$1" >> "${events}"\n`, {
        mode: 0o755,
      });
      const probe =
        `echo "try" >> "${events}"; ` + `[ "$(grep -c '^try$' "${events}")" -ge 2 ] || sleep 10`;
      entryPoint(root, ['run', 'sh', '-c', probe], {
        UBUNTU_APT_ATTEMPT_SECONDS: '1',
        UBUNTU_APT_REAP_HOOK: reapHook,
      });
      const log = readFileSync(events, 'utf8').trim().split('\n');
      expect(log).toEqual(['try', 'reap:124', 'try']);

      const script = readFileSync('scripts/ci/ubuntu-apt.sh', 'utf8');
      expect(script).toContain("as_root pkill -TERM -x 'apt-get|apt|dpkg'");
      expect(script).toContain("as_root pkill -KILL -x 'apt-get|apt|dpkg'");
      expect(script).toContain('/var/lib/apt/lists/lock');
      expect(script).toContain('/var/lib/dpkg/lock-frontend');
      expect(script).toContain('as_root timeout --kill-after=15 "$seconds" "$@"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('kills an orphaned lock-holding background child after timeout and succeeds on Attempt 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-orphan-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      writeFileSync(
        join(root, 'sources.list.d', 'ubuntu.sources'),
        'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\nComponents: main\n'
      );
      writeFileSync(
        join(root, 'apt-mirrors.txt'),
        'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\n'
      );
      const pidFile = join(root, 'lingering.pid');
      const lockFile = join(root, 'dpkg-lock-frontend');
      const attemptsLog = join(root, 'attempts.log');
      const wrapper = join(root, 'fake-playwright-install.sh');
      writeFileSync(
        wrapper,
        `#!/usr/bin/env bash
set -euo pipefail
echo "attempt" >> "${attemptsLog}"
count="$(wc -l < "${attemptsLog}" | tr -d ' ')"
if [ "$count" -eq 1 ]; then
  # Simulate Playwright spawning detached root apt-get holding dpkg lock-frontend
  (
    trap 'rm -f "${lockFile}"; exit 0' TERM
    touch "${lockFile}"
    sleep 30
  ) </dev/null >/dev/null 2>&1 &
  echo "$!" > "${pidFile}"
  sleep 10
fi
if [ -f "${lockFile}" ]; then
  echo "E: Could not get lock ${lockFile}" >&2
  exit 100
fi
exit 0
`,
        { mode: 0o755 }
      );

      entryPoint(root, ['run', wrapper], {
        UBUNTU_APT_ATTEMPT_SECONDS: '1',
        UBUNTU_APT_LINGERING_PIDFILE: pidFile,
        UBUNTU_APT_TEST_LOCK_FILE: lockFile,
      });

      expect(readFileSync(attemptsLog, 'utf8').trim().split('\n')).toEqual(['attempt', 'attempt']);
      expect(readdirSync(root)).not.toContain('dpkg-lock-frontend');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a missing source directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-mirror-'));
    try {
      expect(() =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          stdio: 'pipe',
        })
      ).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // 2026-12-11 run 48899117444 (Diamond playfield shard 3/3): all Ubuntu mirrors
  // returned Hit, yet `npx playwright install chromium --with-deps` exited 100 on
  // all 3 attempts because the pre-installed Microsoft repo returned 403 Forbidden.
  it('disables unrelated pre-installed packages.microsoft.com sources idempotently without touching Ubuntu or PGDG', () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-apt-ms-'));
    try {
      mkdirSync(join(root, 'sources.list.d'));
      const ubuntu = join(root, 'sources.list.d', 'ubuntu.sources');
      const pgdg = join(root, 'sources.list.d', 'pgdg.list');
      const msList = join(root, 'sources.list.d', 'microsoft-prod.list');
      const msSources = join(root, 'sources.list.d', 'microsoft-prod.sources');
      const ubuntuText =
        'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu\nSuites: noble\nComponents: main\n';
      const pgdgText =
        'deb [signed-by=/etc/apt/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt noble-pgdg main\n';
      writeFileSync(ubuntu, ubuntuText);
      writeFileSync(pgdg, pgdgText);
      writeFileSync(
        msList,
        'deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n'
      );
      writeFileSync(
        msSources,
        'Types: deb\nURIs: https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\nEnabled: yes\n'
      );

      const run = () =>
        execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
          encoding: 'utf8',
        });
      const first = run();
      expect(first).toContain('disabled third-party sources:');
      expect(first).toContain('microsoft-prod.list');
      expect(first).toContain('microsoft-prod.sources');
      expect(readFileSync(ubuntu, 'utf8')).toBe(ubuntuText);
      expect(readFileSync(pgdg, 'utf8')).toBe(pgdgText);
      expect(readFileSync(msList, 'utf8')).toMatch(
        /^# ca-disabled: unrelated runner repo \(packages\.microsoft\.com\): deb \[arch=amd64/
      );
      expect(readFileSync(msSources, 'utf8')).toContain('Enabled: no');
      expect(readFileSync(msSources, 'utf8')).not.toContain('Enabled: yes');

      // Idempotent on second run.
      const second = run();
      expect(second).not.toContain('disabled third-party sources:');
      expect(readFileSync(msList, 'utf8').match(/ca-disabled:/g)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles folded multiline URIs, indented continuation Enabled: no, uppercase HTTPS/:443, and fails closed on mixed Ubuntu+Microsoft stanzas', () => {
    const run = (root: string) =>
      execFileSync('python3', ['scripts/ci/ubuntu-apt-mirror.py', '--root', root], {
        encoding: 'utf8',
        stdio: 'pipe',
      });

    // 1. Folded multiline URIs:
    const rootMultiline = mkdtempSync(join(tmpdir(), 'ca-apt-ms-multi-'));
    try {
      mkdirSync(join(rootMultiline, 'sources.list.d'));
      const ms = join(rootMultiline, 'sources.list.d', 'ms-folded.sources');
      writeFileSync(
        ms,
        'Types: deb\nURIs:\n  https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\n'
      );
      run(rootMultiline);
      expect(readFileSync(ms, 'utf8')).toContain('\nEnabled: no\n');
    } finally {
      rmSync(rootMultiline, { recursive: true, force: true });
    }

    // 2. Indented `  Enabled: no` continuation line inside another field must NOT trick the parser.
    const rootIndented = mkdtempSync(join(tmpdir(), 'ca-apt-ms-indent-'));
    try {
      mkdirSync(join(rootIndented, 'sources.list.d'));
      const ms = join(rootIndented, 'sources.list.d', 'ms-indented.sources');
      writeFileSync(
        ms,
        [
          'Types: deb',
          'URIs: https://packages.microsoft.com/ubuntu/24.04/prod',
          'Suites: noble',
          'Components: main',
          'Description: Microsoft repo',
          '  Enabled: no',
          '',
        ].join('\n')
      );
      run(rootIndented);
      const after = readFileSync(ms, 'utf8');
      expect(after).toMatch(/^Enabled: no$/m);
    } finally {
      rmSync(rootIndented, { recursive: true, force: true });
    }

    // 3. Uppercase HTTPS://PACKAGES.MICROSOFT.COM:443/...
    const rootUpper = mkdtempSync(join(tmpdir(), 'ca-apt-ms-upper-'));
    try {
      mkdirSync(join(rootUpper, 'sources.list.d'));
      const ms = join(rootUpper, 'sources.list.d', 'ms-upper.sources');
      writeFileSync(
        ms,
        'Types: deb\nURIs: HTTPS://PACKAGES.MICROSOFT.COM:443/ubuntu/24.04/prod\nSuites: noble\nComponents: main\n'
      );
      run(rootUpper);
      expect(readFileSync(ms, 'utf8')).toMatch(/^Enabled: no$/m);
    } finally {
      rmSync(rootUpper, { recursive: true, force: true });
    }

    // 4. Mixed Ubuntu + Microsoft URI stanza must fail closed without disabling Ubuntu.
    const rootMixed = mkdtempSync(join(tmpdir(), 'ca-apt-ms-mixed-'));
    try {
      mkdirSync(join(rootMixed, 'sources.list.d'));
      const mixed = join(rootMixed, 'sources.list.d', 'mixed.sources');
      const mixedText =
        'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\n';
      writeFileSync(mixed, mixedText);
      expect(() => run(rootMixed)).toThrow(/mixed-URI stanza/i);
      expect(readFileSync(mixed, 'utf8')).not.toContain('Enabled: no');
    } finally {
      rmSync(rootMixed, { recursive: true, force: true });
    }
  });
});

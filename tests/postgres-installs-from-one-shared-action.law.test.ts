/**
 * LAW: POSTGRESQL IS INSTALLED BY ONE SHARED INSTALLER, WITH BOUNDED RETRIES
 * (2026-11-07).
 *
 * About seventy jobs inlined "Install PostgreSQL 17 from the signed PGDG
 * source only". Each copy failed alone when the network blinked: the key
 * download died with curl (55) SSL EOF several times a day (#9950 moved the
 * key into the checkout), and the apt-get update/install calls had no retry.
 * Every workflow now uses .github/actions/install-postgres-17 (or runs its
 * install.sh), so the retry and the trust controls live in one file.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const WF = join(ROOT, '.github/workflows');
const ACTION = join(ROOT, '.github/actions/install-postgres-17');
const SH = readFileSync(join(ACTION, 'install.sh'), 'utf8');

const UBUNTU_KEY = '/usr/share/keyrings/ubuntu-archive-keyring.gpg';
const ubuntuSource = (extra = '', uri = 'https://archive.ubuntu.com/ubuntu') =>
  `Types: deb\nURIs: ${uri}\nSuites: resolute resolute-updates\nComponents: main universe\nSigned-By: ${UBUNTU_KEY}\n${extra}`;

function withSelectedSources(
  files: Record<string, string>,
  inspect: (result: {
    status: number | null;
    stdout: string;
    stderr: string;
    output: string;
  }) => void
) {
  const box = mkdtempSync(join(tmpdir(), 'pg-signed-sources-'));
  const output = join(box, 'private');
  try {
    mkdirSync(join(box, 'sources.list.d'));
    mkdirSync(output);
    for (const [file, contents] of Object.entries(files)) writeFileSync(join(box, file), contents);
    const start = SH.indexOf('pg_select_ubuntu_sources() {');
    expect(start).toBeGreaterThan(0);
    const selector = SH.slice(start, SH.indexOf('\n}\n', start) + 3);
    const result = spawnSync(
      'bash',
      ['-c', `${selector}\npg_select_ubuntu_sources "$SOURCE_ROOT" "$SELECTED_SOURCES"`],
      {
        encoding: 'utf8',
        env: { ...process.env, SOURCE_ROOT: box, SELECTED_SOURCES: output },
      }
    );
    inspect({ ...result, output });
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

describe('one shared PostgreSQL installer', () => {
  it('no workflow inlines its own PGDG install', () => {
    const inline: string[] = [];
    let users = 0;
    for (const f of readdirSync(WF).filter((n) => /\.ya?ml$/.test(n))) {
      const raw = readFileSync(join(WF, f), 'utf8');
      if (
        /apt\.postgresql\.org|Dir::Etc::sourceparts|pgdg\.sources|apt\.postgresql\.org\.sh/.test(
          raw
        )
      )
        inline.push(f);
      users += (raw.match(/\.github\/actions\/install-postgres-17/g) ?? []).length;
    }
    expect(inline).toEqual([]);
    expect(users).toBeGreaterThanOrEqual(70);
  });

  it('the action runs exactly the shared script', () => {
    const action = parse(readFileSync(join(ACTION, 'action.yml'), 'utf8'));
    expect(action.runs.using).toBe('composite');
    expect(action.runs.steps).toHaveLength(1);
    expect(action.runs.steps[0].run).toBe('bash "$GITHUB_ACTION_PATH/install.sh"');
    expect(action.runs.steps[0].env.PG_PACKAGES).toBe('${{ inputs.packages }}');
    expect(action.inputs.packages.default).toBe('postgresql-17');
  });

  it('keeps apt to the signed Ubuntu and PGDG sources, the checkout key and no default cluster', () => {
    expect(SH).toContain('-o "Dir::Etc::sourcelist=/dev/null"');
    expect(SH).toContain('-o "Dir::Etc::sourceparts=$pg_sources"');
    expect(SH).toContain('pg_select_ubuntu_sources /etc/apt "$pg_sources"');
    expect(SH).toContain('sudo install -m 0644 "$PG_KEY_SRC" "$PG_KEY_DST"');
    expect(SH).toContain(
      "printf 'create_main_cluster = false\\n' | sudo tee /etc/postgresql-common/createcluster.conf"
    );
    expect(SH.indexOf('create_main_cluster')).toBeLessThan(SH.lastIndexOf('"${pg_packages[@]}"'));
    expect(SH).not.toMatch(
      /--insecure|--allow-unauthenticated|trusted=yes|AllowInsecureRepositories/
    );
  });

  it.each(['', 'Enabled: no\n' + ubuntuSource()])(
    'finds active signed Ubuntu entries outside an empty or disabled conventional file: %j',
    (conventional) => {
      withSelectedSources(
        {
          'sources.list.d/ubuntu.sources': conventional,
          'sources.list.d/provider.sources': ubuntuSource('Architectures: amd64\n'),
          'sources.list.d/browser.sources':
            'Types: deb\nURIs: https://example.com/browser\nSuites: stable\nComponents: main\n',
        },
        ({ status, stderr, stdout, output }) => {
          expect(status, stderr).toBe(0);
          expect(stdout).toContain('1 active entries from provider.sources');
          expect(readdirSync(output)).toEqual(['ubuntu.sources']);
          expect(readFileSync(join(output, 'ubuntu.sources'), 'utf8')).toBe(
            ubuntuSource('Architectures: amd64\n')
          );
        }
      );
    }
  );

  it('selects individual signed Ubuntu stanzas while excluding third-party stanzas in the same file', () => {
    withSelectedSources(
      {
        'sources.list.d/provider.sources':
          ubuntuSource() +
          '\nTypes: deb\nURIs: https://example.com/vendor\nSuites: stable\nComponents: main\n' +
          '\n' +
          ubuntuSource('', 'https://security.ubuntu.com/ubuntu'),
      },
      ({ status, stderr, output }) => {
        expect(status, stderr).toBe(0);
        const selected = readFileSync(join(output, 'ubuntu.sources'), 'utf8');
        expect(selected).toContain('https://archive.ubuntu.com/ubuntu');
        expect(selected).toContain('https://security.ubuntu.com/ubuntu');
        expect(selected).not.toContain('example.com');
      }
    );
  });

  it.each(['sources.list', 'sources.list.d/provider.list'])(
    'reads active signed legacy entries from %s without importing unrelated repositories',
    (file) => {
      const entry = `deb [arch=amd64 signed-by=${UBUNTU_KEY}] https://archive.ubuntu.com/ubuntu resolute main universe`;
      withSelectedSources(
        {
          [file]: `# ${entry}\n${entry}\ndeb https://example.com/vendor stable main\n`,
        },
        ({ status, stderr, output }) => {
          expect(status, stderr).toBe(0);
          expect(readdirSync(output)).toEqual(['ubuntu.list']);
          expect(readFileSync(join(output, 'ubuntu.list'), 'utf8')).toBe(entry + '\n');
        }
      );
    }
  );

  it.each(['deb822', 'legacy'])(
    'narrows an implicit Ubuntu signing authority to the archive key: %s',
    (format) => {
      const file = format === 'deb822' ? 'sources.list.d/provider.sources' : 'sources.list';
      const source =
        format === 'deb822'
          ? ubuntuSource().replace(`Signed-By: ${UBUNTU_KEY}\n`, '')
          : 'deb [arch=amd64] https://archive.ubuntu.com/ubuntu resolute main universe\n';
      withSelectedSources({ [file]: source }, ({ status, stderr, output }) => {
        expect(status, stderr).toBe(0);
        const selected = readFileSync(join(output, readdirSync(output)[0]), 'utf8');
        expect(selected).toContain(UBUNTU_KEY);
        expect(selected).toContain('resolute');
        expect(selected).toContain('main universe');
      });
    }
  );

  it.each([
    ['no files', {}],
    ['empty', { 'sources.list.d/ubuntu.sources': '' }],
    ['disabled', { 'sources.list.d/ubuntu.sources': ubuntuSource('Enabled: no\n') }],
    [
      'comments',
      {
        'sources.list': '# deb https://archive.ubuntu.com/ubuntu resolute main\n',
      },
    ],
    [
      'source only',
      {
        'sources.list.d/ubuntu.sources': ubuntuSource().replace('Types: deb', 'Types: deb-src'),
      },
    ],
    [
      'look-alike host',
      {
        'sources.list.d/ubuntu.sources': ubuntuSource(
          '',
          'https://archive.ubuntu.com.example/ubuntu'
        ),
      },
    ],
    [
      'look-alike path',
      {
        'sources.list.d/ubuntu.sources': ubuntuSource(
          '',
          'https://archive.ubuntu.com/ubuntu-extra'
        ),
      },
    ],
    ['disabled file extension', { 'sources.list.d/ubuntu.sources.disabled': ubuntuSource() }],
  ])('refuses %s before publishing an empty or unrelated apt view', (_name, files) => {
    withSelectedSources(files as Record<string, string>, ({ status, stderr, output }) => {
      expect(status).toBe(1);
      expect(stderr).toContain('No active Ubuntu binary repository');
      expect(readdirSync(output)).toEqual([]);
    });
  });

  it.each([
    ['wrong signing key', ubuntuSource().replace(UBUNTU_KEY, '/vendor/key.gpg')],
    ['empty signing key', ubuntuSource().replace(UBUNTU_KEY, '')],
    ['multiple signing keys', ubuntuSource().replace(UBUNTU_KEY, UBUNTU_KEY + ' /vendor/key.gpg')],
    ['trusted', ubuntuSource('Trusted: yes\n')],
    ['insecure', ubuntuSource('Allow-Insecure: yes\n')],
    ['weak signatures', ubuntuSource('Allow-Weak: yes\n')],
    ['insecure downgrade', ubuntuSource('Allow-Downgrade-To-Insecure: yes\n')],
    ['expired metadata', ubuntuSource('Check-Valid-Until: no\n')],
    ['unchecked date', ubuntuSource('Check-Date: no\n')],
    [
      'mixed repositories',
      ubuntuSource('', 'https://archive.ubuntu.com/ubuntu https://example.com/vendor'),
    ],
    ['unknown enablement', ubuntuSource('Enabled: perhaps\n')],
  ])('refuses Ubuntu %s without writing a partial source view', (_name, source) => {
    withSelectedSources(
      { 'sources.list.d/provider.sources': source },
      ({ status, stderr, output }) => {
        expect(status).toBe(1);
        expect(stderr).toContain('Cannot assemble signed Ubuntu sources');
        expect(readdirSync(output)).toEqual([]);
      }
    );
  });

  it.each([
    `signed-by=/vendor/key.gpg`,
    `signed-by=${UBUNTU_KEY} trusted=yes`,
    `signed-by=${UBUNTU_KEY} allow-insecure=yes`,
    `signed-by=${UBUNTU_KEY} signed-by=/vendor/key.gpg`,
  ])('refuses an unsafe legacy Ubuntu source: %s', (options) => {
    withSelectedSources(
      {
        'sources.list': `deb [${options}] https://archive.ubuntu.com/ubuntu resolute main\n`,
      },
      ({ status, stderr, output }) => {
        expect(status).toBe(1);
        expect(stderr).toContain('Cannot assemble signed Ubuntu sources');
        expect(readdirSync(output)).toEqual([]);
      }
    );
  });

  it('preserves the shared hosted mirrorlist and its explicit signing key', () => {
    withSelectedSources(
      {
        'sources.list.d/provider.sources': ubuntuSource('', 'mirror+file:/etc/apt/apt-mirrors.txt'),
        'apt-mirrors.txt':
          'https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://us-west-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:2\n',
      },
      ({ status, stderr, output }) => {
        expect(status, stderr).toBe(0);
        expect(readFileSync(join(output, 'ubuntu.sources'), 'utf8')).toBe(
          ubuntuSource('', 'mirror+file:/etc/apt/apt-mirrors.txt')
        );
      }
    );
  });

  it('reports bounded source metadata on refusal without exposing credentials, key paths or comments', () => {
    withSelectedSources(
      {
        'sources.list.d/ubuntu.sources': '',
        'sources.list.d/provider.sources':
          'Types: deb\nEnabled: no\n' +
          'URIs: https://private-user:private-password@provider.example/private-path-token?private-query-token\n' +
          'Suites: resolute\nComponents: main\nSigned-By: /private-key-token/key.gpg\n' +
          '# private-comment-token\n',
      },
      ({ status, stderr, output }) => {
        expect(status).toBe(1);
        expect(stderr).toContain('Ubuntu source inventory:');
        expect(stderr).toContain('"file": "ubuntu.sources"');
        expect(stderr).toContain('"bytes": 0');
        expect(stderr).toContain('"file": "provider.sources"');
        expect(stderr).toContain('"types": ["deb"]');
        expect(stderr).toContain('"enabled": "no"');
        expect(stderr).toContain('"host": "provider.example"');
        expect(stderr).toContain('"credentials": true');
        expect(stderr).toContain('"query": true');
        expect(stderr).toContain('"signing_key": "other"');
        expect(stderr).not.toMatch(/private-(?:user|password|path-token|query-token|key-token|comment-token)/);
        expect(readdirSync(output)).toEqual([]);
      }
    );
  });

  it('bounds refusal inventory to twelve files and four entries per file', () => {
    const source = 'Types: deb\nURIs: https://example.com/vendor\nSuites: stable\nComponents: main\n';
    const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
      `sources.list.d/provider-${i}.sources`, Array(8).fill(source).join('\n'),
    ]));
    withSelectedSources(files, ({ status, stderr, output }) => {
      expect(status).toBe(1);
      const inventory = stderr.split('\n')
        .filter(line => line.startsWith('Ubuntu source inventory: '))
        .map(line => JSON.parse(line.slice('Ubuntu source inventory: '.length)));
      expect(inventory[0]).toEqual({ files: 20, shown: 12, max_entries_per_file: 4 });
      expect(inventory).toHaveLength(13);
      for (const row of inventory.slice(1)) expect(row.entries).toHaveLength(4);
      expect(readdirSync(output)).toEqual([]);
    });
  });

  it.each([
    ['empty', ''],
    ['mixed', 'https://archive.ubuntu.com/ubuntu\nhttps://example.com/vendor\n'],
  ])('refuses an %s Ubuntu mirrorlist', (_name, mirrors) => {
    withSelectedSources(
      {
        'sources.list.d/provider.sources': ubuntuSource('', 'mirror+file:/etc/apt/apt-mirrors.txt'),
        'apt-mirrors.txt': mirrors,
      },
      ({ status, stderr, output }) => {
        expect(status).toBe(1);
        expect(stderr).toContain('Cannot assemble signed Ubuntu sources');
        expect(readdirSync(output)).toEqual([]);
      }
    );
  });

  it('every apt call is retried, bounded, and an index fetch failure fails the update', () => {
    const aptCalls = SH.split('\n').filter(
      (l) => /sudo apt-get /.test(l) && !l.includes('--simulate')
    );
    expect(aptCalls).toHaveLength(4);
    for (const l of aptCalls)
      expect(l.trimStart().startsWith('pg_attempt sudo apt-get "${pg_apt[@]}"'), l).toBe(true);
    expect(SH).toContain('-o "Acquire::Retries=5"');
    expect(SH).toContain('pg_update=(-o "APT::Update::Error-Mode=any")');
    expect(SH).toMatch(/max=\$\{PG_APT_ATTEMPTS:-4\}/);
  });

  it('retries a failing command a bounded number of times, then fails', () => {
    const box = mkdtempSync(join(tmpdir(), 'pg-attempt-'));
    try {
      const fn = SH.slice(
        SH.indexOf('pg_attempt() {'),
        SH.indexOf('\n}\n', SH.indexOf('pg_attempt() {')) + 3
      );
      const counter = join(box, 'n');
      writeFileSync(
        join(box, 'flaky'),
        `#!/bin/bash\nn=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 ))\necho $n > '${counter}'\n[ $n -ge "$1" ]\n`
      );
      chmodSync(join(box, 'flaky'), 0o755);
      const run = (needed: number) => {
        rmSync(counter, { force: true });
        const r = spawnSync('bash', ['-c', `${fn}\npg_attempt "${join(box, 'flaky')}" ${needed}`], {
          encoding: 'utf8',
          env: { ...process.env, PG_APT_ATTEMPTS: '3', PG_APT_DELAY: '0' },
        });
        return { status: r.status, tries: Number(readFileSync(counter, 'utf8')), err: r.stderr };
      };
      expect(run(3)).toMatchObject({ status: 0, tries: 3 });
      const failed = run(9);
      expect(failed).toMatchObject({ status: 1, tries: 3 });
      expect(failed.err).toContain('failed after 3 attempts');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('refuses to run without the checkout key', () => {
    const box = mkdtempSync(join(tmpdir(), 'pg-nokey-'));
    try {
      mkdirSync(join(box, 'tmp'));
      const r = spawnSync('/bin/bash', [join(ACTION, 'install.sh')], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_WORKSPACE: box,
          RUNNER_TEMP: join(box, 'tmp'),
          PATH: '/nonexistent',
        },
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('.github/pgdg/apt.postgresql.org.asc is missing');
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });
  /* 2026-11-27, PR #12304 shard 6: `printf | grep -qx` under pipefail is a
     race. grep -q leaves at its first match, printf can take SIGPIPE writing
     the rest, the pipeline answers 141, and the client went unpinned. The
     installer reads membership from its array instead; no `| grep -q` may
     come back under `set -o pipefail`. */
  it('never decides on a pipe into grep -q, which races under pipefail', () => {
    expect(SH).toContain('set -euo pipefail');
    expect(SH).not.toMatch(/\|\s*grep\s+-[a-zA-Z]*q/);
  });

  it('installs the server minor the native tools are built for, never the newest in the index', () => {
    const start = SH.indexOf('pg_minor_source=');
    const end = SH.indexOf('\n# PGDG can publish an extension rebuild', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = SH.slice(start, end);
    const builder = readFileSync(join(ROOT, 'scripts/ci/build_pg17_isolationtester.py'), 'utf8');
    const minor = /^VERSION = '([0-9.]+)'$/m.exec(builder)?.[1];
    expect(minor).toBeTruthy();
    const next = `${minor!.split('.')[0]}.${Number(minor!.split('.')[1]) + 1}`;
    const run = (offered: string[], packages: string, env: Record<string, string> = {}) => {
      const box = mkdtempSync(join(tmpdir(), 'pg-minor-'));
      writeFileSync(join(box, 'index'), offered.map((v) => `${v}\n`).join(''));
      const script = `
set -euo pipefail
GITHUB_WORKSPACE='${ROOT}'
read -r -a pg_packages <<<'${packages}'
pg_apt=()
apt-cache() {
  [ "$1" = madison ] || return 1
  while IFS= read -r version; do printf '%s | %s | signed\\n' "$2" "$version"; done < '${box}/index'
}
${block}
printf '%s\\n' "\${pg_packages[@]}"
`;
      try {
        return spawnSync('bash', ['-c', script], {
          encoding: 'utf8',
          env: { ...process.env, ...env },
        });
      } finally {
        rmSync(box, { recursive: true, force: true });
      }
    };
    const newestFirst = [
      `${next}-1.pgdg26.04+1`,
      `${minor}-1.pgdg26.04+2`,
      `${minor}-1.pgdg26.04+1`,
    ];
    const pinned = run(
      newestFirst,
      'postgresql-17 postgresql-17-cron postgresql-server-dev-17 zstd'
    );
    expect(pinned.status, pinned.stderr).toBe(0);
    const lines = pinned.stdout.trim().split('\n');
    expect(lines).toContain(`postgresql-17=${minor}-1.pgdg26.04+2`);
    expect(lines).toContain(`postgresql-server-dev-17=${minor}-1.pgdg26.04+2`);
    // The client the server would otherwise pull at the newest minor is pinned with it.
    expect(lines).toContain(`postgresql-client-17=${minor}-1.pgdg26.04+2`);
    expect(lines).toContain('postgresql-17-cron');
    expect(lines).toContain('zstd');
    expect(pinned.stdout).not.toContain(`=${next}-`);

    const clientOnly = run(newestFirst, 'postgresql-client-17');
    expect(clientOnly.stdout.trim().split('\n')).toContain(
      `postgresql-client-17=${minor}-1.pgdg26.04+2`
    );

    const gone = run([`${next}-1.pgdg26.04+1`], 'postgresql-17');
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain(`offers no postgresql-17 build of PostgreSQL ${minor}`);

    // A long listing and a distribution build of the same minor: the reader must take the
    // whole listing (an early exit kills apt-cache under pipefail) and only a PGDG build.
    const long = [
      `${next}-1.pgdg26.04+1`,
      `${minor}-0ubuntu0.26.04.1`,
      `${minor}-1.pgdg26.04+2`,
      ...Array.from({ length: 20000 }, (_, i) => `16.${i}-1.pgdg26.04+1`),
    ];
    const whole = run(long, 'postgresql-17');
    expect(whole.status, whole.stderr).toBe(0);
    expect(whole.stdout.trim().split('\n')).toContain(`postgresql-17=${minor}-1.pgdg26.04+2`);

    const moved = run(newestFirst, 'postgresql-17', { PG_SERVER_MINOR: next });
    expect(moved.stdout).toContain(`postgresql-17=${next}-1.pgdg26.04+1`);
  });

  it.each([
    ['latest', 0, 'postgresql-17-cron', 1],
    ['compatible', 0, 'postgresql-17-cron=1.6.8-1.pgdg26.04+2', 2],
    ['unavailable', 1, 'postgresql-17-cron', 3],
    ['different-upstream', 1, 'postgresql-17-cron', 1],
    ['bounded', 1, 'postgresql-17-cron', 6],
    ['explicit', 0, 'postgresql-17-cron=1.6.8-1.pgdg26.04+2', 0],
  ] as const)(
    'resolves the complete signed package tuple safely: %s',
    (mode, status, selected, attempts) => {
      const box = mkdtempSync(join(tmpdir(), 'pg-compatible-'));
      try {
        const fn = SH.slice(
          SH.indexOf('pg_resolve_cron_build() {'),
          SH.indexOf('\n}\n', SH.indexOf('pg_resolve_cron_build() {')) + 3
        );
        const calls = join(box, 'calls');
        const chosen = join(box, 'chosen');
        writeFileSync(
          join(box, 'apt-get'),
          `#!/bin/bash
printf '%s\\n' "$*" >> "$CALLS"
[ "$MODE" = latest ] && exit 0
[ "$MODE" = compatible ] && [[ "$*" = *postgresql-17-cron=1.6.8-1.pgdg26.04+2* ]] && exit 0
exit 1
`
        );
        writeFileSync(
          join(box, 'apt-cache'),
          `#!/bin/bash
case "$*" in
  *policy*) echo '  Candidate: 1.6.8-1.pgdg26.04+3' ;;
  *madison*)
    if [ "$MODE" = different-upstream ]; then
      echo 'postgresql-17-cron | 1.6.7-1.pgdg26.04+2 | signed'
    elif [ "$MODE" = bounded ]; then
      for n in 2 1 0 9 8 7 6 5; do echo "postgresql-17-cron | 1.6.8-1.pgdg26.04+$n | signed"; done
    else
      echo 'postgresql-17-cron | 1.6.8-1.pgdg26.04+3 | signed'
      echo 'postgresql-17-cron | 1.6.8-1.pgdg26.04+2 | signed'
      echo 'postgresql-17-cron | 1.6.8-1.pgdg26.04+1 | signed'
      echo 'postgresql-17-cron | 1.6.7-1.pgdg26.04+2 | signed'
    fi ;;
esac
`
        );
        chmodSync(join(box, 'apt-get'), 0o755);
        chmodSync(join(box, 'apt-cache'), 0o755);
        const input = mode === 'explicit' ? selected : 'postgresql-17-cron';
        const r = spawnSync(
          'bash',
          [
            '-c',
            `${fn}
pg_packages=(postgresql-17 '${input}' postgresql-server-dev-17 build-essential)
pg_apt=(-o Dir::Etc::sourceparts=signed-only)
pg_resolve_cron_build
result=$?
printf '%s\\n' "\${pg_packages[@]}" > "$CHOSEN"
exit $result
`,
          ],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              PATH: `${box}:/usr/bin:/bin`,
              MODE: mode,
              CALLS: calls,
              CHOSEN: chosen,
            },
          }
        );
        expect(r.status, r.stderr).toBe(status);
        expect(readFileSync(chosen, 'utf8').trim().split('\n')).toEqual([
          'postgresql-17',
          selected,
          'postgresql-server-dev-17',
          'build-essential',
        ]);
        const commands = attempts ? readFileSync(calls, 'utf8').trim().split('\n') : [];
        expect(commands).toHaveLength(attempts);
        for (const command of commands) {
          expect(command).toContain(
            '-o Dir::Etc::sourceparts=signed-only --simulate install --no-install-recommends'
          );
          expect(command).toContain('postgresql-server-dev-17 build-essential');
          expect(command).not.toMatch(/1\.6\.7|--allow-unauthenticated|--allow-downgrades/);
        }
      } finally {
        rmSync(box, { recursive: true, force: true });
      }
    }
  );
  it.each([
    [
      '17.11',
      ['postgresql-17=17.11-*', 'postgresql-client-17=17.11-*', 'postgresql-server-dev-17=17.11-*'],
      0,
      true,
    ],
    ['', ['postgresql-17'], 0, false],
    ['17.11', ['postgresql-17=17.11-*', 'postgresql-server-dev-17=17.11-*'], 1, false],
    [
      '17.11',
      ['postgresql-17=17.12-*', 'postgresql-client-17=17.11-*', 'postgresql-server-dev-17=17.11-*'],
      1,
      false,
    ],
    [
      '18.1',
      ['postgresql-17=18.1-*', 'postgresql-client-17=18.1-*', 'postgresql-server-dev-17=18.1-*'],
      1,
      false,
    ],
  ] as const)(
    'limits fixture replacement to its explicit complete pinned tuple: %s %j',
    (version, packages, status, allowed) => {
      const fn = SH.slice(
        SH.indexOf('pg_fixture_install_policy() {'),
        SH.indexOf('\n}\n', SH.indexOf('pg_fixture_install_policy() {')) + 3
      );
      const args = packages.map((value) => `'${value}'`).join(' ');
      const r = spawnSync(
        'bash',
        [
          '-c',
          `${fn}\npg_packages=(${args})\npg_fixture_install_policy\nresult=$?\nprintf '%s' "\${pg_fixture_install_options[*]-}"\nexit $result`,
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, PG_FIXTURE_VERSION: version },
        }
      );
      expect(r.status, r.stderr).toBe(status);
      expect(r.stdout).toBe(allowed ? '--allow-downgrades' : '');
    }
  );
});

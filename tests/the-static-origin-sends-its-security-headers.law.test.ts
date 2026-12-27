/**
 * LAW: the static origin sends its security headers, because the publisher
 * installs the reviewed web server config and then reads the headers back.
 * ===========================================================================
 * WHAT HAPPENED (2026-12-08). An OWASP ZAP passive scan found that
 * https://ca-static.smarter.poker sent no Strict-Transport-Security, no
 * X-Content-Type-Options and no Referrer-Policy. infra/ca-origin/Caddyfile
 * declared all three. The only job that ever wrote /etc/caddy/Caddyfile was
 * bootstrap-record-gateway (component private-record-bootstrap), which is
 * held and has never run, and an ordinary publish moved /srv/club-arena and
 * nothing else. Players arrive through smarter.poker, which sends the
 * headers itself; the direct origin was the gap.
 *
 * THE FIX. publish-to-origin installs the reviewed site config through its
 * existing pinned session as a compare-and-swap (validate with the host's own
 * Caddy, reload, previous bytes back on failure) and then reads the headers
 * from outside. The scripts below are run for real here, against stand-ins
 * for caddy, systemctl and curl.
 *
 * WHO READS THIS (CLAUDE.md 10.86 rule 3). This file runs in `Client Unit
 * Tests (vitest)`, a required context. The header read itself has two
 * readers: the publisher job (fails when it owns the config and the headers
 * are missing) and the hourly production integrity audit through
 * .github/scripts/origin-contract.sh. "Could not read" is exit 3 in both and
 * is never reported as missing or as present (10.86 rule 1).
 *
 * Registry: docs/laws.d/the-static-origin-sends-its-security-headers.md
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

const TRANSACTION = '.github/workflows/publish-club-arena-transaction.yml';
const INSTALLER = '.github/scripts/origin-config-install.sh';
const READER = '.github/scripts/origin-security-headers.sh';
const TARGET = 'infra/ca-origin/private-record-gateway.caddy-preimage';
const SUCCESSOR = 'infra/ca-origin/Caddyfile';
// The site config with the eight header lines removed. Until 2026-12-27 that
// was the 2026-10-27 host bytes (cbf77db4...). The prerender try_files change
// moved the site rewrite, so the predecessor the installer tests reconstruct
// is the current target without those eight lines.
const OBSERVED = '63cf953611a246993d950ad8f75ab2decf811bca7ed05367fc4f4423e0cf111d';
const OBSERVED_2026_10_27 = 'cbf77db44f27c7d3640362be6e8271218a85ec3ba808973b89930515f2931d79';

const HEADERS = [
  'header Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"',
  'header X-Content-Type-Options "nosniff"',
  'header Referrer-Policy "strict-origin-when-cross-origin"',
  "header Content-Security-Policy \"default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://us.i.posthog.com https://us-assets.i.posthog.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.supabase.co https://smarter.poker https://*.smarter.poker https://storage.googleapis.com https://lh3.googleusercontent.com; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://smarter.poker https://*.smarter.poker wss://*.smarter.poker https://us.i.posthog.com data: blob:; media-src 'self' blob: data: https://*.supabase.co; worker-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests\"",
  'header X-Frame-Options "SAMEORIGIN"',
  'header Permissions-Policy "geolocation=(self), microphone=(self), camera=(self), display-capture=(self), autoplay=(self), fullscreen=(self), payment=(), usb=(), serial=(), bluetooth=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=(), interest-cohort=()"',
  'header Cross-Origin-Opener-Policy "same-origin-allow-popups"',
  'header Cross-Origin-Resource-Policy "same-site"',
];

const temporary: string[] = [];
const scratch = () => {
  const directory = mkdtempSync(join(tmpdir(), 'origin-headers-'));
  temporary.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const executable = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

describe('LAW - the reviewed origin config declares the headers in both images', () => {
  const target = read(TARGET);
  const successor = read(SUCCESSOR);

  it('declares the same eight security headers on the site and on its gateway successor', () => {
    for (const line of HEADERS) {
      expect(target.split('\n').filter((l) => l.trim() === line)).toHaveLength(1);
      expect(successor.split('\n').filter((l) => l.trim() === line)).toHaveLength(1);
    }
  });

  it('is the observed host config plus exactly those eight lines', () => {
    const without = target
      .split('\n')
      .filter((line) => !HEADERS.includes(line.trim()))
      .join('\n');
    expect(sha(without)).toBe(OBSERVED);
    expect(read(INSTALLER)).toContain(OBSERVED);
    expect(read(INSTALLER)).toContain(OBSERVED_2026_10_27);
  });

  it('sets SAMEORIGIN clickjacking protection and never DENY, preserving World Hub same-origin framing', () => {
    for (const source of [target, successor]) {
      const active = source
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n');
      expect(active).toContain('header X-Frame-Options "SAMEORIGIN"');
      expect(active).not.toMatch(/X-Frame-Options\s+"?DENY/i);
      expect(active).toContain("frame-ancestors 'self'");
      expect(active).toContain("object-src 'none'");
      expect(active).toContain('header Cross-Origin-Opener-Policy "same-origin-allow-popups"');
      expect(active).toContain('header Cross-Origin-Resource-Policy "same-site"');
    }
  });
});

describe('LAW - the one publisher installs the config and reads the headers back', () => {
  const job = parse(read(TRANSACTION)).jobs['publish-to-origin'];
  const names: string[] = job.steps.map((step: { name?: string }) => step.name ?? '');
  const step = (name: string) => job.steps[names.indexOf(name)];
  const install = 'Install the reviewed origin web server config';
  const verify = 'Verify the origin sends its security headers';
  const hold = 'Hold this publication to the origin config it installed';

  it('runs both steps once the bundle is proved, after its rollback and before the key is removed', () => {
    const order = [
      'Verify the origin serves this bundle',
      'Restore the previously verified release after any publish failure',
      install,
      verify,
      'Remove origin credentials and control sockets',
      'Preserve original publisher verdict evidence',
      'Upload immutable original publisher verdict',
      hold,
    ].map((name) => names.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The recording steps never end the job, so the verdict evidence (whose
    // steps run only on success) is always written; the hold step fails last.
    for (const name of [install, verify]) expect(step(name).run).not.toMatch(/\bexit 1\b/);
    for (const name of [install, verify, hold]) {
      expect(names.filter((n) => n === name)).toHaveLength(1);
      expect(step(name).if).toBe("steps.verified.outcome == 'success'");
      expect(step(name)['continue-on-error']).toBeUndefined();
    }
  });

  it('pipes the tracked installer over the pinned session with a config test, and names "could not run"', () => {
    const run: string = step(install).run;
    expect(run).toContain(`< ${INSTALLER}`);
    expect(run).toContain(`TARGET=${TARGET}`);
    expect(run).toContain('sudo -n /bin/bash -s --');
    for (const option of [
      'StrictHostKeyChecking=yes',
      'IdentitiesOnly=yes',
      'BatchMode=yes',
      'ConnectTimeout=',
    ])
      expect(run).toContain(option);
    expect(run).toContain('OUTCOME=could-not-run');
    const installer = read(INSTALLER);
    expect(installer).toMatch(/"\$CADDY" validate --config "\$NEXT" --adapter caddyfile/);
    expect(installer.indexOf('validate --config')).toBeLessThan(
      installer.indexOf('mv -f -- "$NEXT"')
    );
  });

  it('fails the publish when it owns the config and the headers are missing, and never calls unread "missing"', () => {
    const run: string = step(verify).run;
    expect(run).toContain(`bash ${READER} "$ORIGIN_URL"`);
    expect(run).toMatch(/3\)\s*\n\s*echo "verdict=could-not-read"/);
    expect(step(verify).env.ORIGIN_CONFIG).toBe('${{ steps.origin_config.outputs.outcome }}');
    const gate = step(hold);
    expect(gate.env.ORIGIN_CONFIG).toBe('${{ steps.origin_config.outputs.outcome }}');
    expect(gate.env.ORIGIN_HEADERS).toBe('${{ steps.origin_headers.outputs.verdict }}');
    const decide = (config: string, headers: string) =>
      spawnSync('bash', ['-c', gate.run], {
        encoding: 'utf8',
        env: { ...process.env, ORIGIN_CONFIG: config, ORIGIN_HEADERS: headers },
      }).status;
    expect(decide('installed', 'missing')).toBe(1);
    expect(decide('current', 'missing')).toBe(1);
    expect(decide('restore-failed', 'present')).toBe(1);
    expect(decide('installed', 'present')).toBe(0);
    expect(decide('installed', 'could-not-read')).toBe(0);
    expect(decide('refused-unknown-host-config', 'missing')).toBe(0);
    expect(decide('could-not-run', 'missing')).toBe(0);
  });

  it('gives the hourly audit the same reader, with the same third answer', () => {
    const contract = read('.github/scripts/origin-contract.sh');
    expect(contract).toContain('origin-security-headers.sh" https://ca-static.smarter.poker');
    expect(contract).toMatch(/3\) fail "COULD NOT READ/);
    expect(read('.github/workflows/production-integrity-audit.yml')).toContain(
      'bash .github/scripts/origin-contract.sh'
    );
  });
});

describe('LAW - the header reader has three answers', () => {
  const full = [
    'strict-transport-security: max-age=63072000; includeSubDomains; preload',
    'X-Content-Type-Options: nosniff',
    'referrer-policy: strict-origin-when-cross-origin',
    "content-security-policy: default-src 'self'; frame-ancestors 'self'; object-src 'none'",
    'x-frame-options: SAMEORIGIN',
    'permissions-policy: geolocation=(self), usb=()',
    'cross-origin-opener-policy: same-origin-allow-popups',
    'cross-origin-resource-policy: same-site',
  ];
  const answer = (status: string, headers: string[]) => {
    const directory = scratch();
    writeFileSync(join(directory, 'response'), [`HTTP/2 ${status}`, ...headers, ''].join('\r\n'));
    // Stand-in for curl: writes the canned header block where -D points and
    // prints the status the way -w '%{http_code}' does.
    executable(
      join(directory, 'curl'),
      [
        'out=""; while [ "$#" -gt 0 ]; do if [ "$1" = "-D" ]; then out="$2"; fi; shift; done',
        `cat "${join(directory, 'response')}" > "$out"`,
        `printf '%s' "${status}"`,
      ].join('\n')
    );
    return spawnSync('bash', [join(ROOT, READER), 'https://origin.invalid'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        ORIGIN_HEADER_TRIES: '1',
        ORIGIN_HEADER_PAUSE: '0',
      },
    });
  };

  it('PRESENT is exit 0', () => {
    const result = answer('200', full);
    expect(result.stdout).toContain('origin security headers: PRESENT');
    expect(result.status).toBe(0);
  });

  it('MISSING is exit 1, for an absent header and for a weakened one', () => {
    const absent = answer('200', full.slice(1));
    expect(absent.stdout).toMatch(/strict-transport-security\s+MISSING/);
    expect(absent.status).toBe(1);
    const weak = answer('200', ['strict-transport-security: max-age=300', ...full.slice(1)]);
    expect(weak.stdout).toContain('TOO WEAK');
    expect(weak.status).toBe(1);
    expect(answer('200', []).status).toBe(1);
  });

  it('COULD NOT READ is exit 3 and is never worded as missing', () => {
    const result = answer('502', []);
    expect(result.stdout).toContain('origin security headers: COULD NOT READ');
    expect(result.stdout).not.toMatch(/MISSING/);
    expect(result.status).toBe(3);
  });
});

describe('LAW - the installer is a compare-and-swap that keeps the old config on failure', () => {
  const targetBytes = readFileSync(join(ROOT, TARGET));
  const observedBytes = Buffer.from(
    targetBytes
      .toString('utf8')
      .split('\n')
      .filter((line) => !HEADERS.includes(line.trim()))
      .join('\n')
  );
  const successorBytes = readFileSync(join(ROOT, SUCCESSOR));
  const successorSha = sha(successorBytes);
  // The gateway Caddyfile the origin was found serving on 2026-12-10:
  // infra/ca-origin/Caddyfile as of 81f95acbe2 (2026-11-05), byte for byte.
  const gatewayBytes = readFileSync(
    join(ROOT, 'tests/fixtures/ca-origin/gateway-caddyfile-2026-11-05.Caddyfile')
  );

  // THE INSTALLER RUNS ON THE LINUX ORIGIN HOST (2026-12-11). It stages with
  // GNU `chown --reference` / `chmod --reference`, which BSD macOS userland
  // does not have, so on a Mac every install read "refused-no-staging" and
  // four of these laws failed every full local pre-push. The test runs it
  // with the host's userland: GNU coreutils first when this is not Linux and
  // Homebrew's gnubin is installed. On Linux, and in CI, PATH is unchanged.
  const linuxUserlandPath = (): string => {
    const path = process.env.PATH ?? '';
    if (process.platform === 'linux') return path;
    for (const gnubin of [
      '/opt/homebrew/opt/coreutils/libexec/gnubin',
      '/usr/local/opt/coreutils/libexec/gnubin',
    ]) {
      if (existsSync(join(gnubin, 'chown'))) return `${gnubin}:${path}`;
    }
    return path;
  };

  const install = (
    host: Buffer,
    options: {
      validate?: number;
      reload?: number;
      served?: string[];
      successorBase64?: string;
    } = {}
  ) => {
    const directory = scratch();
    const caddyfile = join(directory, 'Caddyfile');
    writeFileSync(caddyfile, host);
    const log = join(directory, 'calls.log');
    const served = options.served ?? [
      'strict-transport-security: x',
      'x-content-type-options: nosniff',
      'referrer-policy: x',
      "content-security-policy: default-src 'self'; frame-ancestors 'self'; object-src 'none'",
      'x-frame-options: SAMEORIGIN',
      'permissions-policy: usb=()',
      'cross-origin-opener-policy: same-origin-allow-popups',
      'cross-origin-resource-policy: same-site',
    ];
    const env = {
      ...process.env,
      PATH: linuxUserlandPath(),
      ORIGIN_CADDYFILE: caddyfile,
      ORIGIN_CADDY: executable(
        join(directory, 'caddy'),
        `echo "caddy $*" >> "${log}"; exit ${options.validate ?? 0}`
      ),
      ORIGIN_SYSTEMCTL: executable(
        join(directory, 'systemctl'),
        // Only the FIRST reload takes the configured result: the reload that
        // follows a put-back is the previous config and succeeds.
        `echo "systemctl $*" >> "${log}"; if [ "$(grep -c '^systemctl' "${log}")" = "1" ]; then exit ${options.reload ?? 0}; fi; exit 0`
      ),
      ORIGIN_CURL: executable(
        join(directory, 'curl'),
        `printf 'HTTP/2 200\\r\\n${served.map((line) => `${line}\\r\\n`).join('')}\\r\\n'`
      ),
    };
    const result = spawnSync(
      'bash',
      [
        join(ROOT, INSTALLER),
        targetBytes.toString('base64'),
        sha(targetBytes),
        successorSha,
        options.successorBase64 ?? successorBytes.toString('base64'),
      ],
      { encoding: 'utf8', env }
    );
    let calls = '';
    try {
      calls = readFileSync(log, 'utf8');
    } catch {
      calls = '';
    }
    return {
      status: result.status,
      verdict: /^ORIGIN_CONFIG=(.+)$/m.exec(result.stdout)?.[1],
      after: readFileSync(caddyfile),
      calls,
    };
  };

  it('reads its local proof without a pipe into a reader that exits on its first match', () => {
    // Under pipefail, `printf ... | grep -q` or `| head -1` can kill the writer
    // with SIGPIPE when the reader exits first: a served header then reads as
    // missing and a good install is put back (PR #13092, 2026-12-10).
    const proof = read(INSTALLER).split('PROOF=could-not-read')[1].split('verdict installed')[0];
    expect(proof).toContain('<<< "$HEADERS"');
    expect(proof).not.toMatch(/\$HEADERS"?\s*\|/);
    expect(proof).not.toMatch(/\|\s*(head\b|grep\s+-[a-z]*q)/);
  });

  it('replaces the observed host config, after the config test, and reloads', () => {
    const result = install(observedBytes);
    expect(result.verdict).toBe('installed');
    expect(result.status).toBe(0);
    expect(result.after.equals(targetBytes)).toBe(true);
    expect(result.calls.indexOf('caddy validate')).toBeGreaterThanOrEqual(0);
    expect(result.calls.indexOf('caddy validate')).toBeLessThan(
      result.calls.indexOf('systemctl reload caddy')
    );
  });

  it('replaces the gateway config the origin was found serving with the reviewed successor, never the site-only target', () => {
    expect(sha(gatewayBytes)).toBe(
      'e0193cd9856ad1cd925959343ff0309cb31ffc073c394b0406a3bd175c851d70'
    );
    const installer = read(INSTALLER);
    expect(installer).toContain(sha(gatewayBytes));
    const result = install(gatewayBytes);
    expect(result.verdict).toBe('installed');
    expect(result.status).toBe(0);
    expect(result.after.equals(successorBytes)).toBe(true);
    expect(result.after.equals(targetBytes)).toBe(false);
    expect(result.calls.indexOf('caddy validate')).toBeLessThan(
      result.calls.indexOf('systemctl reload caddy')
    );
  });

  it('leaves the gateway host untouched when the successor bytes do not arrive as reviewed', () => {
    for (const successorBase64 of ['', Buffer.from('not the reviewed file').toString('base64')]) {
      const result = install(gatewayBytes, { successorBase64 });
      expect(result.verdict).toBe('refused-target-transport');
      expect(result.status).toBe(3);
      expect(result.after.equals(gatewayBytes)).toBe(true);
      expect(result.calls).toBe('');
    }
  });

  it('never lists the current target or successor as a config to replace', () => {
    const installer = read(INSTALLER);
    expect(installer).not.toContain(successorSha);
    expect(installer).not.toContain(sha(targetBytes));
  });

  it('does nothing when the host already runs the target or its gateway successor', () => {
    for (const host of [targetBytes, readFileSync(join(ROOT, SUCCESSOR))]) {
      const result = install(host);
      expect(result.verdict).toBe('current');
      expect(result.status).toBe(0);
      expect(result.after.equals(host)).toBe(true);
      expect(result.calls).toBe('');
    }
  });

  it('refuses a host file it was not reviewed to replace and leaves every byte', () => {
    const aggregate = Buffer.concat([observedBytes, Buffer.from('\nother.example {\n}\n')]);
    const result = install(aggregate);
    expect(result.verdict).toBe('refused-unknown-host-config');
    expect(result.status).toBe(3);
    expect(result.after.equals(aggregate)).toBe(true);
    expect(result.calls).toBe('');
  });

  it('refuses a target the host Caddy rejects, before anything is swapped or reloaded', () => {
    const result = install(observedBytes, { validate: 1 });
    expect(result.verdict).toBe('refused-invalid-target');
    expect(result.status).toBe(3);
    expect(result.after.equals(observedBytes)).toBe(true);
    expect(result.calls).not.toContain('systemctl');
  });

  it('puts the previous config back when the reload fails', () => {
    const result = install(observedBytes, { reload: 1 });
    expect(result.verdict).toBe('restored');
    expect(result.status).toBe(1);
    expect(result.after.equals(observedBytes)).toBe(true);
  });

  it('puts the previous config back when the reloaded site still sends no headers', () => {
    const result = install(observedBytes, { served: ['x-robots-tag: noindex, nofollow'] });
    expect(result.verdict).toBe('restored');
    expect(result.status).toBe(1);
    expect(result.after.equals(observedBytes)).toBe(true);
  });
});

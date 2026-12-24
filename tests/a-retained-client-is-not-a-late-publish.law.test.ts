import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/* 2026-12-23: main 39a63d775 changed no client file. Its publisher (run
   51451967712) kept c06a00e2c on purpose and proved it on both origins; 41
   minutes later the Production Integrity Audit went red saying production was
   behind. */

const AUDIT = resolve(__dirname, '..', '.github/scripts/audit-publish-provenance.sh');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

/** A repository whose main is `ageMinutes` old and one commit past the served build. */
function audit(retention: string, ageMinutes = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'client-audit-'));
  dirs.push(dir);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_STEP_SUMMARY: '',
  };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...args],
      {
        cwd: dir,
        env: {
          ...env,
          GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - ageMinutes * 60} +0000`,
        },
      }
    )
      .toString()
      .trim();
  const executable = (path: string, body: string) => {
    writeFileSync(join(dir, path), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, path), 0o755);
  };
  git('init', '-q');
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
  cpSync(AUDIT, join(dir, 'audit.sh'));
  writeFileSync(
    join(dir, 'scripts/ci/client-runtime-retention.mjs'),
    `import { writeFileSync } from 'node:fs';
writeFileSync('asked', process.argv.slice(2).join(' '));
${retention}`
  );
  git('commit', '-q', '--allow-empty', '-m', 'served');
  const served = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'main');
  const head = git('rev-parse', 'HEAD');
  executable('bin/curl', `echo '{"ca_sha":"${served}"}'`);
  executable('bin/gh', `echo '{"status":"completed","conclusion":"success","url":"u"}'`);
  const run = spawnSync('bash', ['audit.sh'], {
    cwd: dir,
    env: { ...env, PATH: `${join(dir, 'bin')}:${env.PATH}` },
    encoding: 'utf8',
  });
  let asked = '';
  try {
    asked = execFileSync('cat', [join(dir, 'asked')], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
  } catch {
    // Never asked.
  }
  return { status: run.status, out: run.stdout, asked, served, head };
}

describe('the client audit reads the publisher receipt before it says BEHIND', () => {
  it('passes when the publisher proved it kept the served build', () => {
    const r = audit('');
    expect(r.out).toContain('RETAINED');
    expect(r.status).toBe(0);
    expect(r.asked, 'asked about these exact two commits').toBe(
      `focused-harness ${r.served} ${r.head}`
    );
  });

  it('stays red, and says why, when that proof refuses', () => {
    const r = audit(
      `console.error('The complete client backlog differs from its receipt.'); process.exitCode = 1;`
    );
    expect(r.out).toContain('CLIENT RELEASE BEHIND');
    expect(r.out).toContain('The complete client backlog differs from its receipt.');
    expect(r.status).toBe(1);
  });

  it('does not ask while main is inside its publication budget', () => {
    const r = audit('', 5);
    expect(r.out).toContain('IN FLIGHT');
    expect(r.asked).toBe('');
  });
});

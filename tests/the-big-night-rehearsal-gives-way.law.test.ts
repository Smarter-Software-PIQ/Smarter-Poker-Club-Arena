import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE BIG-NIGHT REHEARSAL MEASURES AND GETS OUT OF THE WAY (2026-12-25).
 *
 * It plays a Nightly 35K sized event on the Backup engine and reports hand delay, add-ons served and lost replies.
 * It runs on the host that certifies releases, so it may never touch production, hold that host while a certification
 * wants it, or leave a certification a copy this event ran on.
 */
const ROOT = join(__dirname, '..');
const PLAYER = 'operations/ops-mac/big_night_rehearsal.py';
const source = readFileSync(join(ROOT, PLAYER), 'utf8');

/** Runs `code` with the module loaded as `m`, its state folder a temp one, and pgrep answering `pgrepExit`. */
function run(code: string, pgrepExit = 1): string {
  const dir = mkdtempSync(join(tmpdir(), 'bignight-'));
  writeFileSync(
    join(dir, 'driver.py'),
    `import importlib.util, json, sys, time, types
spec = importlib.util.spec_from_file_location('m', ${JSON.stringify(join(ROOT, PLAYER))})
m = importlib.util.module_from_spec(spec); sys.dont_write_bytecode = True; spec.loader.exec_module(m)
m.STATE = ${JSON.stringify(dir)}
real = m.subprocess
m.subprocess = types.SimpleNamespace(run=lambda *a, **k: types.SimpleNamespace(returncode=${pgrepExit}, stdout='', stderr=''))
def lease(doc): open(m.STATE + '/run-lease.json', 'w').write(doc)
${code}
`
  );
  return execFileSync('python3', ['-I', join(dir, 'driver.py')], { encoding: 'utf8' }).trim();
}

describe('the big-night rehearsal gives way to a certification', () => {
  it('sees a free host only when nothing runs and nobody holds it', () => {
    expect(run('print(m.certification_present())')).toBe('None');
    expect(
      run(
        "lease(json.dumps({'runId': '1', 'expiresAt': time.time() - 5}))\nprint(m.certification_present())"
      )
    ).toBe('None');
  });

  it('is told by a held lease, a running command, or a lease it cannot read', () => {
    expect(
      run(
        "lease(json.dumps({'runId': '77', 'expiresAt': time.time() + 600}))\nprint(m.certification_present())"
      )
    ).toContain('77');
    expect(run('print(m.certification_present())', 0)).toContain('running');
    expect(run("lease('{')\nprint(m.certification_present())")).toContain('could not be read');
  });

  it('never takes the lease, and asks again in every wait', () => {
    expect(source).not.toMatch(/run-lease\.json['"]?,\s*['"][wa]/);
    expect(source).not.toContain('club-arena-standby-lease.lock');
    const loops = source.split('certification_present()').length - 1;
    expect(loops).toBeGreaterThanOrEqual(4); // the definition, the start, every entry batch, every watch step
  });

  it('spends the copy before it writes one row, so no build is judged on it', () => {
    const body = source.slice(source.indexOf('def run(args)'));
    expect(body.indexOf('spend_copy(sha)')).toBeGreaterThan(0);
    expect(body.indexOf('spend_copy(sha)')).toBeLessThan(body.indexOf('create_event(args)'));
    const spent = JSON.parse(
      run(
        "open(m.STATE + '/database.json', 'w').write(json.dumps({'restoreValidated': True, 'restoredAt': 'x'}))\nm.spend_copy('abc')\nprint(open(m.STATE + '/database.json').read())"
      )
    );
    expect(spent).toMatchObject({
      restoreValidated: false,
      restoredAt: 'x',
      spentBy: { sha: 'abc', by: 'big-night-rehearsal' },
    });
  });
});

describe('the big-night rehearsal cannot reach production or a release', () => {
  it('speaks only to the local Backup, behind the egress lock', () => {
    expect(source).toContain("'systemctl', 'is-active', '--quiet', 'standby-egress-lock'");
    expect(source.match(/https?:\/\/[^'"\s)]+/g)).toEqual(['http://127.0.0.1:18080']);
    expect(source).not.toMatch(
      /supabase\.co|DATABASE_URL|SERVICE_ROLE_KEY|5\.161\.252\.33|kuklfnapbkmacvwxktbh/
    );
  });

  it('no release path reads it: a slow night is a report, not a refusal', () => {
    for (const file of [
      '.github/workflows/backup-engine.yml',
      '.github/workflows/stage-engine-release.yml',
      'server/standby/standby-engine.sh',
    ])
      expect(readFileSync(join(ROOT, file), 'utf8')).not.toMatch(/big[-_]night/i);
  });
});

describe('what it reports', () => {
  it('reads a p95 from the histogram of the run alone', () => {
    const line = (le: string, n: number) =>
      `poker_db_rpc_duration_ms_bucket{rpc_group="hand_commit",le="${le}"} ${n}`;
    const before = [line('100', 1000), line('500', 1000), line('+Inf', 1000)].join('\\n');
    const after = [line('100', 1090), line('500', 1100), line('+Inf', 1100)].join('\\n');
    expect(
      Number(run(`print(m.quantile('''${before}''', '''${after}''', 'hand_commit', 0.95))`))
    ).toBe(300);
    expect(run(`print(m.quantile('', '', 'hand_commit', 0.95))`)).toBe('None');
  });

  it('counts lost replies by kind', () => {
    expect(
      JSON.parse(
        run(
          `print(json.dumps(m.lost('poker_db_lost_replies_total{kind="deadline"} 7\\npoker_db_lost_replies_total{kind="network"} 0')))`
        )
      )
    ).toEqual({ deadline: 7, network: 0 });
  });
});

/**
 * LAW: the road-to-the-inbox probe publishes from inside a total network
 * blackout, before anything that needs the database, and before systemd kills
 * the collector (2026-12-18, incidents e2e05fc7 and e3a900aa).
 *
 * The unit is killed at TimeoutStartSec=45s. The probe used to run after two
 * 25 s database reads and asked its hosts one after another: with every
 * destination black-holed it published at about 70 s, so the alarm for "this
 * host has no internet" could not be raised by a host with no internet.
 *
 * Runs the real collector with a stand-in curl. No real waiting is measured:
 * the stand-in proves the order (no database read starts before the result is
 * on disk) and the overlap (each outside call waits for the other two).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'server/scripts/collect-monitoring-health.sh');
const collector = readFileSync(SCRIPT, 'utf8');
const installer = readFileSync(join(ROOT, 'server/scripts/install-engine-supervisor.sh'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'road-blackout-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function blackout(env: Record<string, string>) {
  const caseDir = mkdtempSync(join(dir, 'case-'));
  const bin = join(caseDir, 'bin');
  const textfiles = join(caseDir, 'textfile');
  const calls = join(caseDir, 'calls');
  mkdirSync(bin);
  mkdirSync(calls);
  writeFileSync(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
case "$*" in
  *smarter.poker/api/health*|*1.1.1.1/cdn-cgi/trace*|*dns.google/resolve*)
    : > "${calls}/outside.$$"
    for _ in $(seq 1 100); do
      [ "$(ls "${calls}" | grep -c '^outside')" -ge 3 ] && { : > "${calls}/together"; break; }
      sleep 0.1
    done
    printf 'sp-probe 000 0.000000\\n'
    exit 28 ;;
  *)
    [ -f "${textfiles}/smarter_poker_web_health.prom" ] || : > "${calls}/database-read-came-first"
    exit 28 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  spawnSync('bash', [SCRIPT], {
    env: { PATH: `${bin}:${process.env.PATH}`, TEXTFILE_DIR: textfiles, ...env },
    encoding: 'utf8',
  });
  const called = spawnSync('ls', [calls], { encoding: 'utf8' }).stdout.split('\n');
  return { out: readFileSync(join(textfiles, 'smarter_poker_web_health.prom'), 'utf8'), called };
}

describe('the road alarm reports from inside a blackout', () => {
  it('publishes before any database read, with its three calls overlapping', () => {
    const envFile = join(dir, 'engine.env');
    writeFileSync(envFile, 'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=k\n');
    const { out, called } = blackout({ ENGINE_ENV_FILE: envFile });
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 0$/m);
    expect(out).toMatch(/^smarter_poker_monitoring_host_egress_ok 0$/m);
    expect(called).toContain('together');
    expect(called).not.toContain('database-read-came-first');
  }, 60_000);

  it('publishes even when the engine env file cannot be read', () => {
    const { out } = blackout({ ENGINE_ENV_FILE: join(dir, 'absent.env') });
    expect(out).toMatch(/^smarter_poker_monitoring_host_egress_ok 0$/m);
  }, 60_000);

  it('reads the expiry dates together, so they cannot outlive the kill before the money gauges', () => {
    const unit = installer.slice(installer.indexOf('club-arena-money-health.service" <<'));
    const kill = Number(/TimeoutStartSec=(\d+)s/.exec(unit)![1]);
    const hub = Number(/WEB_HEALTH_TIMEOUT_SEC:-(\d+)\}/.exec(collector)![1]);
    const expiry = Number(/EXPIRY_READ_TIMEOUT_SEC:-(\d+)\}/.exec(collector)![1]);
    // The registry list, then all registrations at once, then all certificates.
    expect(hub + 3 * expiry).toBeLessThanOrEqual(kill - 20);
    const block = collector.slice(
      collector.indexOf('DOMAIN_EXPIRY_OUT="'),
      collector.indexOf('\nBODY=$(')
    );
    expect(block.match(/--max-time "\$EXPIRY_READ_TIMEOUT_SEC"/g)).toHaveLength(3);
    expect(block).not.toMatch(/--max-time \d/);
    expect(block.match(/&\n(?:\s+fi\n)?\s+done\n\s+wait\n/g)).toHaveLength(2);
  });

  it('keeps the longest outside wait far below the kill', () => {
    const unit = installer.slice(installer.indexOf('club-arena-money-health.service" <<'));
    const kill = Number(/TimeoutStartSec=(\d+)s/.exec(unit)![1]);
    const hub = Number(/WEB_HEALTH_TIMEOUT_SEC:-(\d+)\}/.exec(collector)![1]);
    const control = Number(/--max-time (\d+) "\$control_url"/.exec(collector)![1]);
    expect(Math.max(hub, control)).toBeLessThanOrEqual(kill / 3);
  });
});

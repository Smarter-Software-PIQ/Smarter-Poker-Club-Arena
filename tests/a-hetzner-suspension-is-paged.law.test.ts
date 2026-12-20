/**
 * LAW: A HETZNER SUSPENSION IS PAGED IN TWO MINUTES, AND NAMES ITS CAUSE
 * (2026-12-18, the Hetzner suspension incident).
 *
 * Hetzner suspended the account for an overdue invoice (the payment was
 * returned by the bank). All seven servers kept running, but Hetzner blocked
 * their public IPv4 and IPv6 (hcloud: public_net.ipv4.blocked = true). The
 * engine, the Backup standby and ca-static were unreachable from 04:50:53 to
 * about 10:18 Chicago, five and a half hours, before anyone found the cause:
 * the outside probe saw the first failure but called the whole 4 to 6 AM
 * window quiet, what it declared at 06:00 had no owner page and its Messenger
 * escalation is never sent, Alertmanager's EngineDown runs on a blocked host,
 * and nothing read the flag that names the cause.
 *
 * Pinned here (the behaviour itself is proved on PostgreSQL 17 by
 * scripts/ci/test-a-hetzner-suspension-is-paged.py):
 *  1. the ops Mac reads every server's blocked flag with its own hcloud
 *     context every minute, off Hetzner, and reports an unreadable list as
 *     ok=false, never as "nothing blocked";
 *  2. one critical HetznerPublicIpBlocked per episode carries the exact
 *     instruction and pages the owner (kind hetzner_blocked);
 *  3. EngineUnreachableFromOutside pages (kind engine_unreachable) after 2
 *     minutes of failed outside probes, at 2 minutes inside a quiet window
 *     when a server is blocked, 15 otherwise, and names the cause;
 *  4. a silent watch warns, pages nobody, and is never read as an all-clear;
 *  5. every page resolves on its own condition, and nothing here runs on a
 *     Hetzner host or on a GitHub schedule.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261218173638_a_hetzner_suspension_is_paged_in_two_minutes.sql'
);
const CLASSES = read(
  'supabase/migrations/20261218173836_hetzner_network_alerts_are_engine_crash_incidents.sql'
);
const WATCHER = join(ROOT, 'operations/ops-mac/hetzner_network_watch.py');
const PLIST = read(
  'operations/ops-mac/launchd/com.smarter-poker.hetzner-network-watch.plist.template'
);
const SETUP = read('operations/ops-mac/setup.sh');
const WORKFLOW = read('.github/workflows/a-hetzner-suspension-is-paged.yml');
const INSTRUCTION =
  'account suspension (usually an unpaid or returned invoice). Do not reboot or re-IP; pay the open invoice at accounts.hetzner.com.';

const dir = mkdtempSync(join(tmpdir(), 'hetzner-watch-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runWatcher(hcloudScript: string): {
  status: number | null;
  reading: Record<string, unknown>;
  sql: string;
} {
  const hcloud = join(dir, `hcloud-${Math.random().toString(36).slice(2)}`);
  writeFileSync(hcloud, hcloudScript);
  chmodSync(hcloud, 0o755);
  const r = spawnSync('python3', ['-B', WATCHER, '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, HCLOUD_BIN: hcloud, HETZNER_WATCH_LOG: join(dir, 'watch.log') },
  });
  const [line, sql] = r.stdout.trim().split('\n');
  return { status: r.status, reading: JSON.parse(line), sql };
}

const server = (name: string, blocked: boolean) => ({
  id: 1,
  name,
  status: 'running',
  public_net: { ipv4: { ip: '192.0.2.1', blocked }, ipv6: { ip: '2001:db8::/64', blocked } },
});

describe('the ops Mac reads every server blocked flag, off Hetzner', () => {
  it('reads the flags from hcloud server list with the smarter-poker context', () => {
    const json = JSON.stringify([
      server('club-arena-engine', true),
      server('ca-static-origin-cpx11', false),
    ]);
    const { status, reading, sql } = runWatcher(
      `#!/bin/sh\n[ "$*" = "--context smarter-poker server list -o json" ] || exit 64\ncat <<'J'\n${json}\nJ\n`
    );
    expect(status).toBe(0);
    expect(sql).toBe("SELECT public.fn_ca_hetzner_network_report(:'r'::jsonb);");
    expect(reading.ok).toBe(true);
    expect(reading.servers).toEqual([
      {
        id: 1,
        name: 'club-arena-engine',
        status: 'running',
        ipv4: '192.0.2.1',
        ipv4_blocked: true,
        ipv6: '2001:db8::/64',
        ipv6_blocked: true,
      },
      {
        id: 1,
        name: 'ca-static-origin-cpx11',
        status: 'running',
        ipv4: '192.0.2.1',
        ipv4_blocked: false,
        ipv6: '2001:db8::/64',
        ipv6_blocked: false,
      },
    ]);
  });

  it('reports a list it could not read as ok=false with the error, never as nothing blocked', () => {
    const refused = runWatcher(
      '#!/bin/sh\necho "hcloud: unauthorized (unauthorized)" >&2\nexit 1\n'
    );
    expect(refused.reading).toMatchObject({
      ok: false,
      error: 'hcloud server list exited 1: hcloud: unauthorized (unauthorized)',
    });
    expect(refused.reading).not.toHaveProperty('servers');
    expect(runWatcher('#!/bin/sh\necho "[]"\n').reading).toMatchObject({
      ok: false,
      error: 'hcloud server list returned no servers',
    });
    expect(runWatcher('#!/bin/sh\necho "not json"\n').reading).toMatchObject({ ok: false });
  });

  it('runs every minute as a launchd service on the Mac, installed by setup.sh', () => {
    expect(PLIST).toContain('<string>com.smarter-poker.hetzner-network-watch</string>');
    expect(PLIST).toMatch(/<key>StartInterval<\/key><integer>60<\/integer>/);
    expect(PLIST).toContain('hetzner_network_watch.py');
    expect(SETUP).toContain('hetzner_network_watch.py');
    expect(SETUP).toMatch(/for L in [^\n]*com\.smarter-poker\.hetzner-network-watch/);
  });
});

describe('a blocked public IP pages the owner with the instruction (20261218173638)', () => {
  it('is one transaction with a live proof and a probe that replays the incident, and no em dash', () => {
    expect(MIGRATION).toMatch(/^BEGIN;$/m);
    expect(MIGRATION).toMatch(/^COMMIT;$/m);
    expect(MIGRATION).toMatch(/^-- @live-proof: \(/m);
    expect(MIGRATION).toContain('-- @probe-for: public.fn_ca_hetzner_network_report');
    expect(MIGRATION).toContain('-- @probe-for: public.fn_ca_hetzner_network_watch');
    expect(MIGRATION).toContain("RAISE EXCEPTION 'a blocked reading did not page the owner'");
    expect(MIGRATION).not.toContain('\u2014');
    expect(CLASSES).not.toContain('\u2014');
  });

  it('says exactly what the owner must do', () => {
    expect(MIGRATION).toContain(`'Hetzner has blocked the public IP of '`);
    expect(MIGRATION).toContain(`': ${INSTRUCTION}'`);
  });

  it('maps the two critical alerts, and only those, to their own page kinds', () => {
    expect(MIGRATION).toContain(
      "WHEN p_source = ''hetzner-network-watch'' AND p_alertname = ''HetznerPublicIpBlocked'' AND p_severity = ''critical'' THEN ''hetzner_blocked''"
    );
    expect(MIGRATION).toContain(
      "WHEN p_source = ''hetzner-network-watch'' AND p_alertname = ''EngineUnreachableFromOutside'' AND p_severity = ''critical'' THEN ''engine_unreachable''"
    );
    expect(MIGRATION).toContain("WHEN ''hetzner_blocked'' THEN ''Hetzner Blocked Our Servers''");
    expect(MIGRATION).toContain(
      "WHEN ''engine_unreachable'' THEN ''Engine Unreachable From Outside''"
    );
    expect(MIGRATION).toMatch(/'HetznerNetworkWatchSilent', 'firing', 'warning'/);
    expect(MIGRATION).not.toMatch(/fn_raise_notification\s*\(/);
  });

  it('pages an unreachable engine at 2 minutes, 15 inside a quiet window unless a server is blocked', () => {
    expect(MIGRATION).toContain("c_page_after constant interval := interval '2 minutes'");
    expect(MIGRATION).toContain("c_quiet_page_after constant interval := interval '15 minutes'");
    expect(MIGRATION).toContain('a blocked server pages at 2 minutes whatever the clock says');
    expect(MIGRATION).toContain("' Cause: ' || smarter_private.ca_hetzner_blocked_sentence(");
    expect(MIGRATION).toContain('so this is not an account suspension.');
    expect(MIGRATION).toContain('Whether Hetzner has blocked the servers is unknown');
  });

  it('resolves each page only on its own measured condition', () => {
    expect(MIGRATION).toContain('Unknown is never "nothing is blocked": the open page stays open.');
    expect(MIGRATION).toContain('engine.smarter.poker/health answered from outside again by');
    expect(MIGRATION).toContain('Hetzner reports every public IP of all %s servers unblocked');
  });

  it('runs from pg_cron every minute, and only the service role may call it', () => {
    expect(MIGRATION).toContain(
      "PERFORM cron.schedule('ca-hetzner-network-watch-1m', '* * * * *',\n    'SELECT public.fn_ca_hetzner_network_watch();');"
    );
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_hetzner_network_report(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_hetzner_network_watch(timestamptz) FROM PUBLIC, anon, authenticated;'
    );
  });
});

describe('the three alerts are classified, and the proof runs on every change (20261218173836)', () => {
  it('is one data-only transaction with a live proof', () => {
    expect(CLASSES).toMatch(/^-- @live-proof: \(/m);
    expect(CLASSES).not.toMatch(/^\s*(create|alter|drop|grant|revoke|truncate)\b/im);
    for (const [name, cls] of [
      ['HetznerPublicIpBlocked', 'engine_crash'],
      ['EngineUnreachableFromOutside', 'engine_crash'],
      ['HetznerNetworkWatchSilent', 'monitoring_self'],
    ]) {
      expect(CLASSES).toContain(`SELECT 50, 'hetzner-network-watch', '${name}', '%', '${cls}',`);
    }
  });

  it('proves the migration on PostgreSQL 17 on every pull request that touches it, with no timer', () => {
    expect(WORKFLOW).toContain('python3 scripts/ci/test-a-hetzner-suspension-is-paged.py');
    expect(WORKFLOW).not.toMatch(/^\s*schedule:/m);
    expect(WORKFLOW).toContain(
      'supabase/migrations/20261218173638_a_hetzner_suspension_is_paged_in_two_minutes.sql'
    );
    expect(WORKFLOW).toContain('operations/ops-mac/hetzner_network_watch.py');
  });
});

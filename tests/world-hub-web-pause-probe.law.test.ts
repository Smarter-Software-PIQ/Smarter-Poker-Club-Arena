/**
 * LAW: World Hub web availability and Vercel billing pauses (HTTP 402 /
 * DEPLOYMENT_DISABLED) are probed directly from engine-01 into their own
 * independent textfile, and PagerDeliveryFailing documents HTTP 402 causes
 * (incident e00ab6af, 2026-12-02).
 *
 * Runs the real server/scripts/collect-monitoring-health.sh with a stand-in
 * curl covering: (1) HTTP 402 + x-vercel-error: DEPLOYMENT_DISABLED even when
 * the DB snapshot times out, (2) HTTP 200 healthy, and (3) network transport
 * error failing closed without publishing a fake paused=0.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'server/scripts/collect-monitoring-health.sh');
const RULES = readFileSync(join(ROOT, 'infra/monitoring/alert-rules.yml'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'web-pause-probe-'));
const envFile = join(dir, 'engine.env');
writeFileSync(envFile, 'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-key\n');

function runCollector(
  mode:
    | 'paused_402'
    | 'healthy_200'
    | 'network_err'
    | 'tls_err'
    | 'dns_err'
    | 'isolated'
    | 'host_dns'
    | 'unread'
) {
  const caseDir = join(dir, mode);
  const bin = join(caseDir, 'bin');
  const textfiles = join(caseDir, 'textfile');
  rmSync(caseDir, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'curl'),
    // Like real curl, it reports its -w line on failure too.
    `#!/usr/bin/env bash
say() { printf 'sp-probe %s %s\\n' "$1" "$2"; } # http code, name lookup seconds
case "$*" in
  *127.0.0.1:8080/health*) printf '%s' '{"horseWorkSchedule":{"cashAdmissionContract":"cash-population/v1","policyFingerprint":1}}' ;;
  *fn_lightning_admission_policy*) printf '%s' '[{"fingerprint":10}]' ;;
  *fn_monitoring_health_snapshot*) echo 'timeout' >&2; exit 28 ;;
  *smarter.poker/api/health*)
    case "${mode}" in
      paused_402)
        printf 'HTTP/2 402\\r\\nx-vercel-error: DEPLOYMENT_DISABLED\\r\\n'
        say 402 0.004
        exit 0
        ;;
      healthy_200)
        printf 'HTTP/2 200\\r\\ncontent-type: application/json\\r\\n'
        say 200 0.004
        exit 0
        ;;
      network_err)
        say 000 0.004; exit 7
        ;;
      tls_err)
        say 000 0.004; exit 35
        ;;
      dns_err|host_dns)
        say 000 0.000000; exit 6
        ;;
      isolated)
        say 000 0.000000; exit 28
        ;;
      unread)
        say 000 0.004; exit 7
        ;;
    esac
    ;;
  *1.1.1.1/cdn-cgi/trace*)
    case "${mode}" in
      isolated) say 000 0.00002; exit 28 ;;
      dns_err) say 000 0.00002; exit 7 ;;
      unread) exit 127 ;;
      *) say 200 0.00002 ;;
    esac ;;
  *dns.google/resolve*)
    case "${mode}" in
      isolated) say 000 0.000000; exit 28 ;;
      host_dns) say 000 0.000000; exit 6 ;;
      unread) exit 127 ;;
      *) say 200 0.004 ;;
    esac ;;
  *) exit 7 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const res = spawnSync('bash', [SCRIPT], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      ENGINE_ENV_FILE: envFile,
      TEXTFILE_DIR: textfiles,
    },
    encoding: 'utf8',
  });
  return { res, webFile: join(textfiles, 'smarter_poker_web_health.prom') };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('World Hub Vercel pause probe and PagerDeliveryFailing diagnostics', () => {
  it('flags HTTP 402 DEPLOYMENT_DISABLED into its own textfile even when DB snapshot times out', () => {
    const { res, webFile } = runCollector('paused_402');
    expect(res.status).not.toBe(0); // DB snapshot still fails closed
    expect(existsSync(webFile)).toBe(true);
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_http_status 402$/m);
    expect(out).toMatch(/^smarter_poker_web_deployment_paused 1$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 1$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collected_timestamp_seconds \d+$/m);
  });

  it('publishes paused=0 and status=200 on a healthy response', () => {
    const { webFile } = runCollector('healthy_200');
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_http_status 200$/m);
    expect(out).toMatch(/^smarter_poker_web_deployment_paused 0$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 1$/m);
  });

  it('fails closed on network transport error: collect_ok=0 and no fake paused=0', () => {
    const { webFile } = runCollector('network_err');
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 0$/m);
    expect(out).not.toMatch(/^smarter_poker_web_deployment_paused\b/m);
    expect(out).not.toMatch(/^smarter_poker_web_http_status\b/m);
  });

  it('names the transport failure kind (2026-12-09 lapsed-domain TLS failure, incident 567fc8dd)', () => {
    const kinds = (out: string) =>
      Object.fromEntries(
        [...out.matchAll(/^smarter_poker_web_probe_failure\{kind="(\w+)"\} (\d)$/gm)].map((m) => [
          m[1],
          m[2],
        ])
      );
    const tls = readFileSync(runCollector('tls_err').webFile, 'utf8');
    expect(tls).toMatch(/^smarter_poker_web_health_collect_ok 0$/m);
    expect(tls).toMatch(/^smarter_poker_web_probe_curl_exit_code 35$/m);
    expect(kinds(tls)).toEqual({ dns: '0', connect: '0', tls: '1', timeout: '0', other: '0' });

    const dns = readFileSync(runCollector('dns_err').webFile, 'utf8');
    expect(dns).toMatch(/^smarter_poker_web_probe_curl_exit_code 6$/m);
    expect(kinds(dns)).toEqual({ dns: '1', connect: '0', tls: '0', timeout: '0', other: '0' });

    const conn = readFileSync(runCollector('network_err').webFile, 'utf8');
    expect(kinds(conn)).toEqual({ dns: '0', connect: '1', tls: '0', timeout: '0', other: '0' });

    const ok = readFileSync(runCollector('healthy_200').webFile, 'utf8');
    expect(ok).toMatch(/^smarter_poker_web_probe_curl_exit_code 0$/m);
    expect(kinds(ok)).toEqual({ dns: '0', connect: '0', tls: '0', timeout: '0', other: '0' });
  });

  it('tells a host with no internet apart from a smarter.poker that is down (2026-12-18, e2e05fc7 and e3a900aa)', () => {
    const egress = (mode: Parameters<typeof runCollector>[0]) =>
      /^smarter_poker_monitoring_host_egress_ok (\d)$/m.exec(
        readFileSync(runCollector(mode).webFile, 'utf8')
      )?.[1];
    expect(egress('isolated')).toBe('0'); // nothing outside answers
    expect(egress('tls_err')).toBe('1'); // only smarter.poker fails
    expect(egress('dns_err')).toBe('1'); // the second control host is enough
    expect(egress('healthy_200')).toBe('1');
  });

  it('tells broken lookups on the host apart from a smarter.poker name that is gone', () => {
    const read = (mode: Parameters<typeof runCollector>[0], gauge: string) =>
      new RegExp(`^smarter_poker_monitoring_host_${gauge} (\\d)$`, 'm').exec(
        readFileSync(runCollector(mode).webFile, 'utf8')
      )?.[1];
    expect(read('host_dns', 'egress_ok')).toBe('1'); // the address still answers
    expect(read('host_dns', 'dns_ok')).toBe('0');
    expect(read('dns_err', 'dns_ok')).toBe('1'); // only smarter.poker does not resolve
    expect(read('healthy_200', 'dns_ok')).toBe('1');
  });

  it('leaves a control it could not read out, and never calls it a lost connection', () => {
    const out = readFileSync(runCollector('unread').webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 0$/m);
    expect(out).not.toMatch(/^smarter_poker_monitoring_host_egress_ok\b/m);
  });

  it('puts no file between the answer and the reading, so a full disk cannot fake one', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    const probe = source.slice(
      source.indexOf('PROBE_FORMAT='),
      source.indexOf('WEB_HEALTH_RENDERED=')
    );
    expect(probe).not.toMatch(/mktemp|> "\$/);
    expect(source).toContain('|| WEB_HEALTH_RENDERED=""');
  });

  it('lets an agent read every side of the road live, without a deploy', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/deploy-monitoring.yml'), 'utf8');
    for (const metric of [
      'web_health_collect_ok',
      'monitoring_host_egress_ok',
      'monitoring_host_dns_ok',
    ]) {
      expect(workflow).toContain(`query 'smarter_poker_${metric}'`);
    }
  });

  it('says so when the probe itself stops reporting', () => {
    const block = /- alert: RoadProbeMetricsStale\n([\s\S]*?)runbook:/.exec(RULES)?.[1] ?? '';
    expect(block).toContain('time() - smarter_poker_web_health_collected_timestamp_seconds > 600');
    expect(block).toContain('or absent(smarter_poker_web_health_collected_timestamp_seconds)');
    const owners = JSON.parse(
      readFileSync(join(ROOT, 'infra/monitoring/alert-owners.json'), 'utf8')
    );
    expect(owners.alerts.RoadProbeMetricsStale?.incidentClass).toBe('monitoring_pipeline');
  });

  it('never blames smarter.poker when the monitoring host itself is cut off', () => {
    const rules = RULES.split(/\n\s+- alert: /).filter((b) =>
      b.startsWith('WorldHubUnreachableFromMonitoring\n')
    );
    expect(rules).toHaveLength(3);
    const [hub, host, lookups] = rules;
    const EGRESS_DOWN = 'max_over_time(smarter_poker_monitoring_host_egress_ok[5m]) == 0';
    const DNS_DOWN = 'max_over_time(smarter_poker_monitoring_host_dns_ok[5m]) == 0';
    expect(hub).toContain(`unless ${EGRESS_DOWN}`);
    expect(hub).toContain(`unless ${DNS_DOWN}`);
    expect(hub).toContain('reason: world_hub_unreachable');
    expect(host).toContain(`and ${EGRESS_DOWN}`);
    expect(host).toContain('reason: monitoring_host_isolated');
    expect(host).toContain('This does not mean smarter.poker is down');
    expect(host).toContain('unpaid invoice');
    expect(lookups).toContain(`and ${DNS_DOWN}`);
    expect(lookups).toContain(`unless ${EGRESS_DOWN}`);
    expect(lookups).toContain('reason: monitoring_host_dns');
    expect(lookups).toContain('This does not mean smarter.poker is down');
  });

  it('WorldHubUnreachableFromMonitoring alerts on a probe with no HTTP status, and PagerDeliveryFailing points at it', () => {
    const block =
      /- alert: WorldHubUnreachableFromMonitoring\n([\s\S]*?)\n\s+- name: monitoring-canary/.exec(
        RULES
      )?.[1] ?? '';
    expect(block).toContain('max_over_time(smarter_poker_web_health_collect_ok[5m]) == 0');
    // Held on each reading, so a flapping control cannot restart the clock.
    expect(block).not.toMatch(/^\s*smarter_poker_web_health_collect_ok == 0/m);
    expect(block).toContain('severity: critical');
    expect(block).toContain('smarter_poker_web_probe_failure');
    expect(block).toContain('rdap.namecheap.com/domain/smarter.poker');
    expect(block).not.toMatch(/page:\s*sms/);

    const pager =
      /- alert: PagerDeliveryFailing\n([\s\S]*?)\n\s+- alert: CriticalEmailDeliveryFailing/.exec(
        RULES
      )?.[1] ?? '';
    expect(pager).toContain('WorldHubUnreachableFromMonitoring');
    expect(pager).toContain('567fc8dd');

    const owners = JSON.parse(
      readFileSync(join(ROOT, 'infra/monitoring/alert-owners.json'), 'utf8')
    );
    expect(owners.alerts.WorldHubUnreachableFromMonitoring?.incidentClass).toBe(
      'monitoring_pipeline'
    );
  });

  it('PagerDeliveryFailing explicitly documents HTTP 402 DEPLOYMENT_DISABLED alongside 401/403 and 503', () => {
    const block =
      /- alert: PagerDeliveryFailing\n([\s\S]*?)\n\s+- alert: CriticalEmailDeliveryFailing/.exec(
        RULES
      )?.[1] ?? '';
    expect(block).toContain('HTTP 402');
    expect(block).toContain('DEPLOYMENT_DISABLED');
    expect(block).toContain('vercel.com/smarter-poker/~/settings/invoices');
  });

  it('VercelDeploymentFailed alerts critically on smarter_poker_web_deployment_paused == 1 and routes to email-critical', () => {
    const block =
      /- alert: VercelDeploymentFailed\n([\s\S]*?)\n\s+(?:# THE PAGER|- alert: WorldHubUnreachableFromMonitoring)/.exec(
        RULES
      )?.[1] ?? '';
    expect(block).toContain('smarter_poker_web_deployment_paused == 1');
    expect(block).toContain('for: 2m');
    expect(block).toContain('severity: critical');
    expect(block).toContain('component: web');
    expect(block).toContain('reason: deployment_paused');
    expect(block).toContain('vercel.com/smarter-poker/~/settings/invoices');

    const alertmanager = readFileSync(join(ROOT, 'infra/monitoring/alertmanager.yml'), 'utf8');
    expect(alertmanager).toMatch(/severity="critical"[\s\S]*?receiver:\s*email-critical/);
  });
});

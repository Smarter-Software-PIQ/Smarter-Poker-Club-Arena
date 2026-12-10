/**
 * LAW: A PRODUCTION DOMAIN IS WATCHED BEFORE IT LAPSES, AND THE MESSAGE THAT
 * THE PAGER IS DOWN DOES NOT DEPEND ON THE NAME THAT WENT DOWN
 * (2026-12-10, incident 567fc8dd).
 *
 * The smarter.poker registration (NameCheap; Vercel only hosts the zone)
 * lapsed at 09:58:59 Chicago on 2026-12-09. The registrar parked the name and
 * the site, every API call and every Alertmanager delivery failed until it
 * was renewed. The critical email fallback went to admin@smarter.poker, a
 * mailbox on the same parked name. Nothing had warned about the date.
 *
 * Pinned here, against the real collector with a stand-in curl:
 *  1. collect-monitoring-health.sh reads each domain's expiration from RDAP
 *     (IANA bootstrap) into its own textfile, keeps the last known date and
 *     says check_ok 0 when a lookup fails, and looks up at most every six
 *     hours;
 *  2. DomainRegistrationExpiresWithin30Days (critical, inbox, no email) and
 *     DomainRegistrationExpiresWithin7Days (critical, owner email) alert on
 *     it, and DomainRegistrationExpiryUnreadable says when they are blind;
 *  3. the delivery-loss email goes to an address NOT on smarter.poker, and
 *     only the three delivery-loss alerts reach it (owner decision
 *     2026-12-10: no engine, drill, cutover or routine noise to the owner).
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'server/scripts/collect-monitoring-health.sh');
const RULES = parse(readFileSync(join(ROOT, 'infra/monitoring/alert-rules.yml'), 'utf8'));
const AM_TEXT = readFileSync(join(ROOT, 'infra/monitoring/alertmanager.yml'), 'utf8');
const AM = parse(AM_TEXT);
const dir = mkdtempSync(join(tmpdir(), 'domain-expiry-'));
const envFile = join(dir, 'engine.env');
writeFileSync(envFile, 'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-key\n');

const BOOTSTRAP = JSON.stringify({
  services: [
    [['poker'], ['https://rdap.poker.example/rdap/']],
    [['com'], ['https://rdap.com.example/']],
  ],
});
const rdap = (iso: string) =>
  JSON.stringify({
    events: [
      { eventAction: 'registration', eventDate: '2025-12-09T15:58:59Z' },
      { eventAction: 'expiration', eventDate: iso },
    ],
  });

function stubCurl(caseDir: string, comAnswers: boolean) {
  const bin = join(caseDir, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = join(caseDir, 'curl.log');
  writeFileSync(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
echo "$*" >> '${log}'
out=""; prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then out="$arg"; fi
  prev="$arg"
done
case "$*" in
  *data.iana.org/rdap/dns.json*) printf '%s' '${BOOTSTRAP}' > "$out" ;;
  *rdap.poker.example/rdap/domain/smarter.poker*) printf '%s' '${rdap('2027-12-09T15:58:59.26Z')}' > "$out" ;;
  *rdap.com.example/domain/bekavactrading.com*)
    if [ "${comAnswers ? 1 : 0}" = 1 ]; then printf '%s' '${rdap('2027-04-13T13:42:06Z')}' > "$out"; else echo 429 >&2; exit 22; fi ;;
  *) exit 7 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  return { bin, log };
}

function run(caseName: string, opts: { comAnswers: boolean; textfiles?: string }) {
  const caseDir = join(dir, caseName);
  const textfiles = opts.textfiles ?? join(caseDir, 'textfile');
  const { bin, log } = stubCurl(caseDir, opts.comAnswers);
  const res = spawnSync('bash', [SCRIPT], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      ENGINE_ENV_FILE: envFile,
      TEXTFILE_DIR: textfiles,
      DOMAIN_EXPIRY_DOMAINS: 'smarter.poker bekavactrading.com',
    },
    encoding: 'utf8',
  });
  const file = join(textfiles, 'smarter_poker_domain_expiry.prom');
  return {
    res,
    file,
    out: existsSync(file) ? readFileSync(file, 'utf8') : '',
    calls: existsSync(log) ? readFileSync(log, 'utf8') : '',
  };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the collector reads every production domain expiration', () => {
  const shared = join(dir, 'shared-textfile');

  it('publishes each expiration from RDAP through the IANA bootstrap', () => {
    const { out } = run('first', { comAnswers: true, textfiles: shared });
    expect(out).toMatch(
      /^smarter_poker_domain_expiry_timestamp_seconds\{domain="smarter\.poker"\} 1828367939$/m
    );
    expect(out).toMatch(
      /^smarter_poker_domain_expiry_timestamp_seconds\{domain="bekavactrading\.com"\} 1807623726$/m
    );
    expect(out).toMatch(/^smarter_poker_domain_expiry_check_ok\{domain="smarter\.poker"\} 1$/m);
    expect(out).toMatch(/^smarter_poker_domain_expiry_collected_timestamp_seconds \d+$/m);
  });

  it('looks up at most every six hours', () => {
    const { calls } = run('fresh', { comAnswers: true, textfiles: shared });
    expect(calls).not.toContain('rdap');
  });

  it('keeps the last known date and says check_ok 0 when a lookup fails, never inventing one', () => {
    const file = join(shared, 'smarter_poker_domain_expiry.prom');
    const old = new Date(Date.now() - 7 * 3600 * 1000);
    utimesSync(file, old, old);
    const { out, calls } = run('stale', { comAnswers: false, textfiles: shared });
    expect(calls).toContain('rdap.com.example/domain/bekavactrading.com');
    expect(out).toMatch(
      /^smarter_poker_domain_expiry_check_ok\{domain="bekavactrading\.com"\} 0$/m
    );
    expect(out).toMatch(
      /^smarter_poker_domain_expiry_timestamp_seconds\{domain="bekavactrading\.com"\} 1807623726$/m
    );
    expect(out).toMatch(/^smarter_poker_domain_expiry_check_ok\{domain="smarter\.poker"\} 1$/m);
  });

  it('publishes no expiration at all for a domain it has never read', () => {
    const { out } = run('never', { comAnswers: false });
    expect(out).not.toMatch(/domain_expiry_timestamp_seconds\{domain="bekavactrading\.com"\}/);
    expect(out).toMatch(
      /^smarter_poker_domain_expiry_check_ok\{domain="bekavactrading\.com"\} 0$/m
    );
  });

  it('watches smarter.poker and the delivery-loss email domain by default', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    const defaults =
      /DOMAIN_EXPIRY_DOMAINS="\$\{DOMAIN_EXPIRY_DOMAINS:-([^}]*)\}"/.exec(script)?.[1] ?? '';
    expect(defaults.split(/\s+/)).toEqual(
      expect.arrayContaining(['smarter.poker', 'bekavactrading.com'])
    );
  });
});

type Rule = { alert?: string; expr: string; labels?: Record<string, string> };
const rules: Rule[] = RULES.groups.flatMap((g: { rules: Rule[] }) => g.rules);
const rule = (name: string) => rules.find((r) => r.alert === name);

describe('the alerts fire before the name lapses', () => {
  it('raises a critical alert 30 days out and another 7 days out', () => {
    for (const [name, days] of [
      ['DomainRegistrationExpiresWithin30Days', 30],
      ['DomainRegistrationExpiresWithin7Days', 7],
    ] as const) {
      const r = rule(name);
      expect(r, name).toBeTruthy();
      expect(r!.expr).toContain('smarter_poker_domain_expiry_timestamp_seconds - time()');
      expect(r!.expr).toContain(`< ${days} * 86400`);
      expect(r!.labels?.severity).toBe('critical');
    }
  });

  it('says when the expiration cannot be read, so silence is never an all-clear', () => {
    const r = rule('DomainRegistrationExpiryUnreadable');
    expect(r?.expr).toContain('smarter_poker_domain_expiry_check_ok');
    expect(r?.expr).toContain('absent(smarter_poker_domain_expiry_collected_timestamp_seconds)');
  });
});

describe('the delivery-loss email does not share the failure domain, and carries nothing else', () => {
  type Route = { receiver: string; matchers?: string[]; continue?: boolean; routes?: Route[] };
  const routes: Route[] = AM.route.routes;
  const receiver = AM.receivers.find((r: { name: string }) => r.name === 'email-delivery-loss');

  it('goes to an address on a domain other than smarter.poker', () => {
    const to: string[] = receiver.email_configs.map((c: { to: string }) => c.to);
    expect(to.length).toBe(1);
    for (const address of to) expect(address.toLowerCase()).not.toMatch(/smarter\.poker$/);
  });

  it('is reached only by the three delivery-loss alerts, at most once a day', () => {
    const reaching = routes.filter((r) => r.receiver === 'email-delivery-loss');
    expect(reaching.length).toBe(1);
    const [route] = reaching as (Route & { repeat_interval: string })[];
    expect(route.matchers).toEqual([
      'alertname=~"PagerDeliveryFailing|WorldHubUnreachableFromMonitoring|DomainRegistrationExpiresWithin7Days"',
      'severity="critical"',
    ]);
    expect(route.repeat_interval).toBe('24h');
  });

  it('keeps the 30-day notice out of the hourly critical email', () => {
    const quiet = routes.findIndex((r) =>
      (r.matchers ?? []).includes('alertname="DomainRegistrationExpiresWithin30Days"')
    );
    const critical = routes.findIndex(
      (r) => r.receiver === 'email-critical' && (r.matchers ?? []).includes('severity="critical"')
    );
    expect(quiet).toBeGreaterThan(-1);
    expect(quiet).toBeLessThan(critical);
    expect(routes[quiet].receiver).toBe('null-receiver');
    expect(routes[quiet].continue).toBe(false);
  });
});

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
 *     only the delivery-loss and expiry alerts reach it (owner decision
 *     2026-12-10: no engine, drill, cutover or routine noise to the owner).
 *
 * Extended 2026-12-17 (a lapsing domain or certificate reaches the owner):
 *  4. DomainRegistrationExpiresWithin21Days (critical) emails the owner daily
 *     and, with the 7-day alert, pages him through the owner page route
 *     (kind domain_renewal, migration 20261217184459), because a renewal is
 *     a payment only he can make; it never reaches the hourly email;
 *  5. the collector reads the TLS certificate each production host serves
 *     into its own textfile the same way (last known date kept, check_ok 0
 *     on failure, at most every six hours), TlsCertificateExpiresWithin21Days
 *     (inbox) and TlsCertificateExpiresWithin7Days (critical, owner page kind
 *     certificate_expiry, daily email) alert on it and
 *     TlsCertificateExpiryUnreadable says when they are blind.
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
  *https://engine.smarter.poker/*) echo '*  expire date: Mar 13 09:41:07 2027 GMT' >&2 ;;
  *https://auth.smarter.poker/*) echo '*  start date: Dec 17 00:00:00 2026 GMT' >&2; exit 35 ;;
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
      TLS_EXPIRY_HOSTS: 'engine.smarter.poker auth.smarter.poker',
    },
    encoding: 'utf8',
  });
  const file = join(textfiles, 'smarter_poker_domain_expiry.prom');
  const tlsFile = join(textfiles, 'smarter_poker_tls_cert_expiry.prom');
  return {
    res,
    file,
    out: existsSync(file) ? readFileSync(file, 'utf8') : '',
    tls: existsSync(tlsFile) ? readFileSync(tlsFile, 'utf8') : '',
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

describe('the collector reads the certificate every production host serves', () => {
  const shared = join(dir, 'tls-textfile');

  it('publishes the end date of the served certificate, and check_ok 0 where none was read', () => {
    const { tls } = run('tls-first', { comAnswers: true, textfiles: shared });
    expect(tls).toMatch(
      /^smarter_poker_tls_cert_expiry_timestamp_seconds\{cert_host="engine\.smarter\.poker"\} 1804930867$/m
    );
    expect(tls).toMatch(
      /^smarter_poker_tls_cert_expiry_check_ok\{cert_host="engine\.smarter\.poker"\} 1$/m
    );
    expect(tls).toMatch(
      /^smarter_poker_tls_cert_expiry_check_ok\{cert_host="auth\.smarter\.poker"\} 0$/m
    );
    expect(tls).not.toMatch(
      /tls_cert_expiry_timestamp_seconds\{cert_host="auth\.smarter\.poker"\}/
    );
    expect(tls).toMatch(/^smarter_poker_tls_cert_expiry_collected_timestamp_seconds \d+$/m);
  });

  it('reads at most every six hours and keeps the last end date when a read fails', () => {
    const fresh = run('tls-fresh', { comAnswers: true, textfiles: shared });
    expect(fresh.calls).not.toContain('https://engine.smarter.poker/');
    const file = join(shared, 'smarter_poker_tls_cert_expiry.prom');
    const old = new Date(Date.now() - 7 * 3600 * 1000);
    utimesSync(file, old, old);
    const bin = join(dir, 'tls-fail', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\nexit 7\n');
    chmodSync(join(bin, 'curl'), 0o755);
    spawnSync('bash', [SCRIPT], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        ENGINE_ENV_FILE: envFile,
        TEXTFILE_DIR: shared,
        DOMAIN_EXPIRY_DOMAINS: 'smarter.poker',
        TLS_EXPIRY_HOSTS: 'engine.smarter.poker auth.smarter.poker',
      },
      encoding: 'utf8',
    });
    const tls = readFileSync(file, 'utf8');
    expect(tls).toMatch(
      /^smarter_poker_tls_cert_expiry_check_ok\{cert_host="engine\.smarter\.poker"\} 0$/m
    );
    expect(tls).toMatch(
      /^smarter_poker_tls_cert_expiry_timestamp_seconds\{cert_host="engine\.smarter\.poker"\} 1804930867$/m
    );
  });

  it('watches the site, Commander, the bus, the engine, the static origin and sign-in by default', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    const defaults = /TLS_EXPIRY_HOSTS="\$\{TLS_EXPIRY_HOSTS:-([^}]*)\}"/.exec(script)?.[1] ?? '';
    expect(defaults.split(/\s+/)).toEqual([
      'smarter.poker',
      'commander.smarter.poker',
      'bus.smarter.poker',
      'engine.smarter.poker',
      'ca-static.smarter.poker',
      'auth.smarter.poker',
    ]);
  });
});

type Rule = { alert?: string; expr: string; labels?: Record<string, string> };
const rules: Rule[] = RULES.groups.flatMap((g: { rules: Rule[] }) => g.rules);
const rule = (name: string) => rules.find((r) => r.alert === name);

describe('no expiry series carries a label the scrape target already sets', () => {
  // Prometheus renames a textfile label that collides with a target label
  // (host="engine-01", role="engine" on node_engine01, plus instance and
  // job) to exported_<name>. On 2026-12-17 the certificate series used host,
  // went live as exported_host, and every certificate alert would have named
  // engine-01 instead of the certificate. Any expiry series must use its own
  // label names.
  const PROM = parse(readFileSync(join(ROOT, 'infra/monitoring/prometheus.yml'), 'utf8'));
  const job = PROM.scrape_configs.find((c: { job_name: string }) => c.job_name === 'node_engine01');
  const reserved = new Set<string>(['instance', 'job']);
  for (const sc of job.static_configs)
    for (const k of Object.keys(sc.labels ?? {})) reserved.add(k);

  it('knows the target labels it must avoid', () => {
    expect(reserved.has('host')).toBe(true);
  });

  it('writes no domain or certificate series with a reserved label', () => {
    const { out, tls } = run('label-collisions', { comAnswers: true });
    const labels = [...`${out}\n${tls}`.matchAll(/^[a-z_]+\{([^}]*)\}/gm)].flatMap((m) =>
      [...m[1].matchAll(/([a-zA-Z_]+)="/g)].map((l) => l[1])
    );
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.filter((l) => reserved.has(l))).toEqual([]);
  });

  it('has every expiry alert name its subject by the label the series carries', () => {
    for (const r of rules.filter((x) => /^(Domain|TlsCertificate)/.test(x.alert ?? ''))) {
      const text = JSON.stringify((r as { annotations?: unknown }).annotations ?? {});
      for (const name of reserved) expect(text).not.toContain(`$labels.${name} `);
    }
  });
});

describe('the alerts fire before the name lapses', () => {
  it('raises a critical alert 30, 21 and 7 days out', () => {
    for (const [name, days] of [
      ['DomainRegistrationExpiresWithin30Days', 30],
      ['DomainRegistrationExpiresWithin21Days', 21],
      ['DomainRegistrationExpiresWithin7Days', 7],
    ] as const) {
      const r = rule(name);
      expect(r, name).toBeTruthy();
      expect(r!.expr).toContain('smarter_poker_domain_expiry_timestamp_seconds - time()');
      expect(r!.expr).toContain(`< ${days} * 86400`);
      expect(r!.labels?.severity).toBe('critical');
    }
  });

  it('warns 21 days before a certificate ends and goes critical at 7', () => {
    for (const [name, days, severity] of [
      ['TlsCertificateExpiresWithin21Days', 21, 'warning'],
      ['TlsCertificateExpiresWithin7Days', 7, 'critical'],
    ] as const) {
      const r = rule(name);
      expect(r, name).toBeTruthy();
      expect(r!.expr).toContain('smarter_poker_tls_cert_expiry_timestamp_seconds - time()');
      expect(r!.expr).toContain(`< ${days} * 86400`);
      expect(r!.labels?.severity).toBe(severity);
    }
    const blind = rule('TlsCertificateExpiryUnreadable');
    expect(blind?.expr).toContain('smarter_poker_tls_cert_expiry_check_ok');
    expect(blind?.expr).toContain(
      'absent(smarter_poker_tls_cert_expiry_collected_timestamp_seconds)'
    );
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

  it('is reached only by the delivery-loss and expiry alerts, at most once a day', () => {
    const reaching = routes.filter((r) => r.receiver === 'email-delivery-loss');
    expect(reaching.length).toBe(2);
    const [road, expiry] = reaching as (Route & { repeat_interval: string; group_by: string[] })[];
    expect(road.matchers).toEqual([
      'alertname=~"PagerDeliveryFailing|WorldHubUnreachableFromMonitoring"',
      'severity="critical"',
    ]);
    // One outage is one email: the cause arrives beside the symptom (2026-12-18).
    expect(road.group_by).toEqual(['cluster']);
    expect(expiry.matchers).toEqual([
      'alertname=~"DomainRegistrationExpiresWithin21Days|DomainRegistrationExpiresWithin7Days|TlsCertificateExpiresWithin7Days"',
      'severity="critical"',
    ]);
    for (const route of [road, expiry]) expect(route.repeat_interval).toBe('24h');
  });

  it.each(['DomainRegistrationExpiresWithin30Days', 'DomainRegistrationExpiresWithin21Days'])(
    'keeps %s out of the hourly critical email on its own exact-match route',
    (alertname) => {
      // The deploy's routing guard compares exact matchers only. Folding the
      // live 30-day matcher into a regex read as deleting it and refused the
      // 2026-12-17 monitoring deploy, so each notice keeps its own route.
      const quiet = routes.findIndex((r) =>
        (r.matchers ?? []).includes(`alertname="${alertname}"`)
      );
      const critical = routes.findIndex(
        (r) => r.receiver === 'email-critical' && (r.matchers ?? []).includes('severity="critical"')
      );
      expect(quiet).toBeGreaterThan(-1);
      expect(quiet).toBeLessThan(critical);
      expect(routes[quiet].receiver).toBe('null-receiver');
      expect(routes[quiet].continue).toBe(false);
    }
  );
});

describe('a lapsing domain or certificate reaches the owner (20261217184459)', () => {
  const sql = readFileSync(
    join(
      ROOT,
      'supabase/migrations/20261217184459_a_lapsing_domain_or_certificate_reaches_the_owner.sql'
    ),
    'utf8'
  );

  it('is one transaction with a live proof and a probe, and no em dash', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_owner_page_kind$/m);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('maps the 21- and 7-day domain alerts and the 7-day certificate alert to their own page kinds', () => {
    expect(sql).toContain(
      "WHEN p_source = ''alertmanager'' AND p_alertname IN (''DomainRegistrationExpiresWithin21Days'', ''DomainRegistrationExpiresWithin7Days'') AND p_severity = ''critical'' THEN ''domain_renewal''"
    );
    expect(sql).toContain(
      "WHEN p_source = ''alertmanager'' AND p_alertname = ''TlsCertificateExpiresWithin7Days'' AND p_severity = ''critical'' THEN ''certificate_expiry''"
    );
    expect(sql).toContain("WHEN ''domain_renewal'' THEN ''Domain Renewal Due''");
    expect(sql).toContain("WHEN ''certificate_expiry'' THEN ''Certificate Renewal Failed''");
    expect(sql).toContain(
      "INSERT INTO public.ca_owner_page_state (kind) VALUES ('domain_renewal'), ('certificate_expiry')"
    );
    expect(sql).toMatch(/'hand_delay', 'domain_renewal', 'certificate_expiry'\)\) NOT VALID;/);
    expect(sql).toContain('VALIDATE CONSTRAINT ca_owner_page_state_kind_check');
  });

  it('adds no Messenger message to the owner: only the governed page route', () => {
    expect(sql).not.toMatch(/fn_send_message|messages\b.*INSERT|INSERT INTO public\.messages/i);
    expect(sql).not.toMatch(/PERFORM public\.fn_raise_notification/);
  });

  it('proves a firing 21-day domain row pages the owner, then unwinds', () => {
    expect(sql).toContain("'probe-20261217184459'");
    expect(sql).toContain("RAISE EXCEPTION 'a firing 21-day domain alert did not page the owner'");
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind'");
  });
});

describe('the four new expiry alerts are monitoring_self incidents (20261217185313)', () => {
  const sql = readFileSync(
    join(
      ROOT,
      'supabase/migrations/20261217185313_expiry_alerts_are_monitoring_self_incidents.sql'
    ),
    'utf8'
  );

  it('is one data-only transaction with a live proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP)\s+(TABLE|FUNCTION|INDEX|TRIGGER)\b/i);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it.each([
    'DomainRegistrationExpiresWithin21Days',
    'TlsCertificateExpiresWithin21Days',
    'TlsCertificateExpiresWithin7Days',
    'TlsCertificateExpiryUnreadable',
  ])('classifies %s as monitoring_self', (name) => {
    expect(sql).toContain(`SELECT 100, '%', '${name}', '%', 'monitoring_self',`);
  });

  it('is installed by the classification hardening test on its rebuilt controller chain', () => {
    const script = readFileSync(
      join(ROOT, 'scripts/ci/test-reliability-alert-classification-hardening.py'),
      'utf8'
    );
    expect(script).toContain("'20261217185313_expiry_alerts_are_monitoring_self_incidents.sql',");
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assessDomainRegistration,
  domainRegistrationDigestLines,
  readDomainRegistration,
  DOMAIN_SOURCES,
} from '../../.github/scripts/domain-registration-readiness.mjs';

const nowMs = Date.parse('2026-12-09T18:00:00Z');
const day = 86_400_000;
const expected = ['ns1.vercel-dns.com.', 'ns2.vercel-dns.com.'];
const parking = ['ns1.lander.d.parity.domains.', 'ns2.lander.d.parity.domains.'];
const dateAt = (offset) => new Date(nowMs + offset).toISOString();
const rdap = (expiry = dateAt(365 * day)) => ({
  objectClassName: 'domain',
  ldhName: 'SMARTER.POKER',
  entities: [
    { roles: ['registrar'], publicIds: [{ type: 'IANA Registrar ID', identifier: '1068' }] },
  ],
  events: [
    { eventAction: 'last changed', eventDate: '2005-01-01T00:00:00Z' },
    { eventAction: 'last update of RDAP database', eventDate: '2005-01-01T00:00:00Z' },
    { eventAction: 'registrar expiration', eventDate: expiry },
  ],
});
const dns = (servers = expected) => ({
  Status: 0,
  TC: false,
  Question: [{ name: 'smarter.poker.', type: 2 }],
  Answer: servers.map((data) => ({ name: 'smarter.poker.', type: 2, TTL: 3600, data })),
});
const observation = (body) => ({
  retrievedAt: dateAt(0),
  httpDate: new Date(nowMs).toUTCString(),
  httpAge: '0',
  body,
});
const observations = () => ({
  registrar: observation(rdap()),
  google: observation(dns()),
  cloudflare: observation(dns()),
});
const assess = (input) => assessDomainRegistration(input, { nowMs });

test('valid registrar expiry and exact normalized resolver sets pass; old RDAP change dates are not stale', () => {
  const input = observations();
  input.google.body = dns(['NS2.VERCEL-DNS.COM.', 'ns1.vercel-dns.com', 'ns1.vercel-dns.com.']);
  const report = assess(input);
  assert.equal(report.status, 'OK');
  assert.equal(report.registration.status, 'valid');
  assert.equal(report.registration.freshness, 'fresh');
  assert.equal(report.delegation.status, 'expected');
  assert.deepEqual(report.delegation.resolvers[0].nameservers, [
    'ns1.vercel-dns.com',
    'ns2.vercel-dns.com',
  ]);
  assert.match(
    domainRegistrationDigestLines(report).join('\n'),
    /do not verify account auto-renew or payment/
  );
});

test('warns inclusively at 30 days, at expiration, and after expiration', () => {
  for (const [offset, expectedStatus] of [
    [30 * day, 'expiring'],
    [day, 'expiring'],
    [0, 'expired'],
    [-day, 'expired'],
  ]) {
    const input = observations();
    input.registrar.body = rdap(dateAt(offset));
    const report = assess(input);
    assert.equal(report.status, 'ATTENTION');
    assert.equal(report.registration.status, expectedStatus);
    assert.match(
      domainRegistrationDigestLines(report).join('\n'),
      /Verify the current registration and renewal receipt/
    );
  }
  const input = observations();
  input.registrar.body = rdap(dateAt(30 * day + 1));
  assert.equal(assess(input).status, 'OK');
});

test('the observed December 9 registrar expiry stays attention despite a later registry expiry', () => {
  const input = observations();
  input.registrar.body = rdap('2026-12-09T15:58:59Z');
  input.registrar.body.events.push({
    eventAction: 'expiration',
    eventDate: '2027-12-09T15:58:59Z',
  });
  const report = assess(input);
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.registration.status, 'expired');
  assert.equal(report.registration.registryExpiration, '2027-12-09T15:58:59.000Z');
  const text = domainRegistrationDigestLines(report).join('\n');
  assert.match(text, /reported date has passed/);
  assert.match(text, /does not prove that a renewal failed/);
  assert.match(text, /registry extension does not establish registrar renewal or payment/);
});

test('unknown, wrong-authority and conflicting registrar records never pass or substitute registry expiry', () => {
  const bodies = [
    null,
    {},
    { ...rdap(), ldhName: 'other.poker' },
    { ...rdap(), objectClassName: 'entity' },
    { ...rdap(), entities: [] },
    { ...rdap(), entities: [{ roles: 'registrar', publicIds: {} }] },
    { ...rdap(), events: [{ eventAction: 'expiration', eventDate: dateAt(365 * day) }] },
    rdap('not-a-date'),
    rdap('2027-02-30T00:00:00Z'),
  ];
  for (const body of bodies) {
    const input = observations();
    input.registrar.body = body;
    const report = assess(input);
    assert.equal(report.status, 'ATTENTION');
    assert.equal(report.registration.status, 'unknown');
  }
  const input = observations();
  input.registrar.body.events.push({
    eventAction: 'registrar expiration',
    eventDate: dateAt(366 * day),
  });
  const report = assess(input);
  assert.match(report.registration.error, /conflict/);
  assert.equal(report.registration.expirationCandidates.length, 2);
  assert.match(
    domainRegistrationDigestLines(report).join('\n'),
    /Conflicting registrar expiration dates:/
  );
});

test('a conflicting current registrar cannot be hidden behind one Namecheap identity', () => {
  const input = observations();
  input.registrar.body.entities.push({
    roles: ['registrar'],
    publicIds: [{ type: 'IANA Registrar ID', identifier: '9999' }],
  });
  const report = assess(input);
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.registration.status, 'unknown');
  assert.match(report.registration.error, /identity is unverified/);
});

test('optional registry dates are preserved separately and cannot hide conflicting source data', () => {
  const input = observations();
  input.registrar.body.events.push(
    { eventAction: 'expiration', eventDate: dateAt(364 * day) },
    { eventAction: 'expiration', eventDate: dateAt(366 * day) }
  );
  const report = assess(input);
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.registration.expiration, dateAt(365 * day));
  assert.match(report.registration.registryExpirationError, /conflict/);
  assert.match(domainRegistrationDigestLines(report)[0], /registry expiration events conflict/);
});

test('stale HTTP evidence, a missing timestamp and future clock claims stay explicit attention', () => {
  for (const patch of [
    { retrievedAt: dateAt(-day - 1) },
    { httpDate: new Date(nowMs - day - 1000).toUTCString() },
    { httpAge: '86401' },
    { httpDate: null },
    { httpAge: 'invalid' },
    { retrievedAt: dateAt(301_000) },
  ]) {
    const input = observations();
    Object.assign(input.registrar, patch);
    const report = assess(input);
    assert.equal(report.status, 'ATTENTION');
    assert.notEqual(report.registration.freshness, 'fresh');
    assert.equal(report.registration.expiration, dateAt(365 * day));
  }
  const input = observations();
  input.google.httpAge = '86401';
  assert.equal(assess(input).delegation.status, 'unknown');
});

test('HTTP cache age cannot outlive the returned DNS TTL and still qualify as current', () => {
  for (const patch of [
    { httpAge: '3602' },
    { httpDate: new Date(nowMs - 3602_000).toUTCString() },
  ]) {
    const input = observations();
    Object.assign(input.google, patch);
    const report = assess(input);
    assert.equal(report.status, 'ATTENTION');
    assert.equal(report.delegation.status, 'unknown');
    assert.equal(report.delegation.resolvers[0].freshness, 'stale');
  }
});

test('parking, changed NS sets and disagreement are reported without guessing a cause', () => {
  for (const servers of [
    parking,
    ['ns1.vercel-dns.com.'],
    [...expected, 'ns3.example.net.'],
    ['ns1.vercel-dns.com.attacker.test.', 'ns2.vercel-dns.com.attacker.test.'],
  ]) {
    const input = observations();
    input.google.body = dns(servers);
    input.cloudflare.body = dns(servers);
    assert.equal(assess(input).delegation.status, 'drift');
    assert.equal(assess(input).status, 'ATTENTION');
  }
  const input = observations();
  input.cloudflare.body = dns(parking);
  const report = assess(input);
  assert.equal(report.delegation.status, 'conflict');
  const text = domainRegistrationDigestLines(report).join('\n');
  assert.match(text, /CONFLICT/);
  assert.match(text, /ns1\.lander\.d\.parity\.domains/);
  assert.doesNotMatch(text, /hijack|payment failed|auto-renew failed/);
});

test('DNS status, empty/mistyped answers, question mismatch, truncation and invalid TTL are unknown', () => {
  const bodies = [
    null,
    {},
    { ...dns(), Status: 2 },
    { ...dns(), Status: 3 },
    { ...dns(), Status: '0' },
    { ...dns(), Answer: [] },
    { ...dns(), TC: true },
    { ...dns(), TC: undefined },
    { ...dns(), Question: [{ name: 'other.poker.', type: 2 }] },
    { ...dns(), Question: [{ name: 'smarter.poker.', type: 1 }] },
    { ...dns(), Answer: [{ name: 'smarter.poker.', type: 1, TTL: 60, data: '5.161.252.33' }] },
    { ...dns(), Answer: [{ name: 'other.poker.', type: 2, TTL: 60, data: expected[0] }] },
    { ...dns(), Answer: [{ name: 'smarter.poker.', type: 2, TTL: -1, data: expected[0] }] },
    dns(['bad\nname.example']),
  ];
  for (const body of bodies) {
    const input = observations();
    input.google.body = body;
    const report = assess(input);
    assert.equal(report.status, 'ATTENTION');
    assert.equal(report.delegation.status, 'unknown');
    assert.ok(report.delegation.resolvers[0].error);
  }
});

const fixtureFetch =
  (calls, replacements = {}) =>
  async (url, options) => {
    const source = DOMAIN_SOURCES.find((item) => item.url === url);
    assert.ok(source, 'only the three maintained public URLs are read');
    calls.push({ url, options });
    const body = source.id === 'registrar' ? rdap() : dns();
    return (
      replacements[source.id] ??
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { date: new Date(nowMs).toUTCString(), age: '0' },
      })
    );
  };

test('collector issues exactly three bounded unauthenticated GETs and emits no response body or credentials', async () => {
  const calls = [];
  const report = await readDomainRegistration({ fetchFn: fixtureFetch(calls), now: () => nowMs });
  assert.equal(report.status, 'OK');
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((call) => call.url)).size, 3);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.headers['cache-control'], 'no-cache');
  }
  assert.equal(report.registration.body, undefined);
});

test('HTTP errors, malformed and oversized JSON stay unknown while the other sources still report', async () => {
  for (const [response, error] of [
    [new Response('rate limited', { status: 429 }), 'http_429'],
    [new Response('not JSON'), 'invalid_json'],
    [new Response('x'.repeat(65_537)), 'response_too_large'],
  ]) {
    const calls = [];
    const report = await readDomainRegistration({
      fetchFn: fixtureFetch(calls, { registrar: response }),
      now: () => nowMs,
    });
    assert.equal(report.status, 'ATTENTION');
    assert.equal(report.registration.error, error);
    assert.equal(report.delegation.status, 'expected');
    assert.equal(calls.length, 3);
  }
});

test('request timeouts finish without retries and cannot produce a healthy result', async () => {
  let attempts = 0;
  const fetchFn = async (_url, { signal }) => {
    attempts++;
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    );
  };
  const report = await readDomainRegistration({ fetchFn, now: () => nowMs, timeoutMs: 20 });
  assert.equal(attempts, 3);
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.registration.error, 'request_timeout');
  assert.ok(report.delegation.resolvers.every((source) => source.error === 'request_timeout'));
  await assert.rejects(
    readDomainRegistration({ fetchFn, timeoutMs: 5001 }),
    /between 1 and 5000ms/
  );
});

test('the same request deadline also bounds a body that stalls after its headers', async () => {
  const fetchFn = async (_url, { signal }) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'));
          signal.addEventListener('abort', () => controller.error(new Error('aborted')), {
            once: true,
          });
        },
      }),
      { headers: { date: new Date(nowMs).toUTCString() } }
    );
  const report = await readDomainRegistration({ fetchFn, now: () => nowMs, timeoutMs: 20 });
  assert.equal(report.status, 'ATTENTION');
  assert.equal(report.registration.error, 'request_timeout');
  assert.ok(report.delegation.resolvers.every((source) => source.error === 'request_timeout'));
});

test('existing digest invokes the section before its notification excerpt; existing CI runs tests without a new cadence', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const digest = read('.github/scripts/estate-digest.mjs');
  assert.match(digest, /from '\.\/domain-registration-readiness\.mjs'/);
  assert.match(
    digest,
    /tryStep\('domain registration', async \(\) => \{\s*domainRegistrationReport = await readDomainRegistration\(\);/
  );
  assert.match(
    digest,
    /if \(domainRegistrationReport.status === 'ATTENTION'\) \{\s*item\(domainRegistrationDigestLines\(domainRegistrationReport\)\[0\]\);/
  );
  assert.ok(
    digest.indexOf("tryStep('domain registration'") < digest.indexOf("section('Publish truth')")
  );
  assert.ok(
    digest.indexOf("section('Domain registration')") > digest.indexOf("section('Publish truth')")
  );
  assert.match(
    digest,
    /for \(const line of domainRegistrationDigestLines\(domainRegistrationReport\)\) item\(line\);/
  );
  assert.equal((digest.match(/await readDomainRegistration\(\)/g) ?? []).length, 1);
  const workflow = read('.github/workflows/estate-digest.yml');
  assert.equal((workflow.match(/^\s*-\s*cron:/gm) ?? []).length, 1);
  assert.match(workflow, /cron: '7 11 \* \* \*'/);
  assert.match(
    read('.github/workflows/ci.yml'),
    /run: node --test tests\/operations\/domain-registration-readiness\.test\.mjs/
  );
});

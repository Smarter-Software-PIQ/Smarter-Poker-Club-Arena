import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TLS_HOSTS,
  evaluateTlsCert,
  evaluateDnsPosture,
  checkDnsSecurity,
  runDriftCheck,
} from './check-tls-dns-drift.mjs';

test('TLS_HOSTS covers all four production domains', () => {
  assert.deepEqual(TLS_HOSTS, [
    'smarter.poker',
    'commander.smarter.poker',
    'engine.smarter.poker',
    'ca-static.smarter.poker',
  ]);
});

test('evaluateTlsCert classifies healthy, expiring, expired, and missing certs', () => {
  const now = Date.parse('2026-12-12T00:00:00Z');
  const healthy = evaluateTlsCert('smarter.poker', { valid_to: 'Mar 01 00:00:00 2027 GMT' }, now, 21);
  assert.equal(healthy.level, 'ok');
  assert.ok(healthy.daysLeft > 21);

  const soon = evaluateTlsCert('engine.smarter.poker', { valid_to: 'Dec 25 00:00:00 2026 GMT' }, now, 21);
  assert.equal(soon.level, 'warn');

  const expired = evaluateTlsCert('ca-static.smarter.poker', { valid_to: 'Dec 01 00:00:00 2026 GMT' }, now, 21);
  assert.equal(expired.level, 'critical');

  const missing = evaluateTlsCert('commander.smarter.poker', null, now, 21);
  assert.equal(missing.level, 'drift');
});

test('evaluateDnsPosture requires DMARC p=reject, CAA records, and clean social.smarter.poker resolution', () => {
  const ok = evaluateDnsPosture({
    dmarcTxt: [['v=DMARC1; p=reject; rua=mailto:dmarc@smarter.poker']],
    caaRecords: [{ critical: 0, issue: 'letsencrypt.org' }],
    socialResolution: { ok: true, summary: 'A 76.76.21.21' },
  });
  assert.ok(ok.every((r) => r.level === 'ok'));

  const drifted = evaluateDnsPosture({
    dmarcTxt: [['v=DMARC1; p=none; rua=mailto:dmarc@smarter.poker']],
    caaRecords: [],
    socialResolution: { ok: false, error: 'ENOTFOUND' },
  });
  assert.equal(drifted.filter((r) => r.level !== 'ok').length, 3);
  assert.match(drifted[0].msg, /drifted away from p=reject/i);
  assert.match(drifted[1].msg, /Missing CAA/i);
  assert.match(drifted[2].msg, /ENOTFOUND/);
});

test('checkDnsSecurity detects dangling CNAME on social.smarter.poker', async () => {
  const res = await checkDnsSecurity({
    resolveTxt: async () => [['v=DMARC1; p=reject']],
    resolveCaa: async () => [{ critical: 0, issue: 'letsencrypt.org' }],
    resolve4: async () => {
      const err = new Error('not found');
      err.code = 'ENOTFOUND';
      throw err;
    },
    resolveCname: async () => ['dangling.example.net'],
  });
  const social = res.find((r) => r.target === 'dns:social.smarter.poker');
  assert.equal(social.level, 'drift');
  assert.match(social.msg, /dangling\.example\.net/);
});

test('runDriftCheck aggregates TLS and DNS results', async () => {
  const { all, findings } = await runDriftCheck({
    hosts: ['smarter.poker'],
    checkTls: async (host) => ({ level: 'ok', target: `tls:${host}`, msg: 'ok' }),
    checkDns: async () => [{ level: 'drift', target: 'dns:CAA:smarter.poker', msg: 'missing' }],
  });
  assert.equal(all.length, 2);
  assert.equal(findings.length, 1);
});

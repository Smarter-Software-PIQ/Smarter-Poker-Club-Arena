#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  TLS CERTIFICATE EXPIRY & DNS SECURITY DRIFT MONITOR (2026-12-12)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Read-only audit checking:
 *   1. Live TLS certificate validity & remaining days (>= 21d) on:
 *        - smarter.poker
 *        - commander.smarter.poker
 *        - engine.smarter.poker
 *        - ca-static.smarter.poker
 *   2. Authoritative DNS security records:
 *        - _dmarc.smarter.poker TXT contains v=DMARC1 and p=reject
 *        - smarter.poker CAA record set is present and non-empty
 *        - social.smarter.poker resolves cleanly (guards against dangling CNAME)
 *
 * Runs alongside check-secrets-expiry.mjs in secrets-expiry.yml. Never prints
 * secret values and never fails the workflow job (alarms open/update a single
 * `security-drift` GitHub issue when GH_TOKEN_ISSUES is present).
 */

import tls from 'node:tls';
import dns from 'node:dns/promises';
import { pathToFileURL } from 'node:url';

export const TLS_HOSTS = [
  'smarter.poker',
  'commander.smarter.poker',
  'engine.smarter.poker',
  'ca-static.smarter.poker',
];

export const WARN_DAYS = Number(process.env.TLS_WARN_DAYS || 21);
const DAY_MS = 86_400_000;
const TLS_TIMEOUT_MS = 10_000;

export function evaluateTlsCert(host, cert, nowMs = Date.now(), warnDays = WARN_DAYS) {
  if (!cert || !cert.valid_to) {
    return {
      level: 'drift',
      target: `tls:${host}`,
      msg: 'TLS peer returned no certificate validity window',
    };
  }
  const expiresMs = Date.parse(cert.valid_to);
  if (!Number.isFinite(expiresMs)) {
    return {
      level: 'drift',
      target: `tls:${host}`,
      msg: `Unparseable certificate valid_to: ${cert.valid_to}`,
    };
  }
  const daysLeft = Math.floor((expiresMs - nowMs) / DAY_MS);
  const iso = new Date(expiresMs).toISOString().slice(0, 10);
  if (daysLeft < 0) {
    return {
      level: 'critical',
      target: `tls:${host}`,
      msg: `TLS certificate EXPIRED ${-daysLeft} day(s) ago (${iso})`,
    };
  }
  if (daysLeft <= warnDays) {
    return {
      level: 'warn',
      target: `tls:${host}`,
      msg: `TLS certificate expires in ${daysLeft} day(s) (${iso}, warn <= ${warnDays}d)`,
    };
  }
  return {
    level: 'ok',
    target: `tls:${host}`,
    daysLeft,
    expires: iso,
    msg: `valid (${daysLeft}d remaining, expires ${iso})`,
  };
}

export function checkTlsHost(host, timeoutMs = TLS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const socket = tls.connect(
      {
        host,
        port: 443,
        servername: host,
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        done(evaluateTlsCert(host, cert));
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      done({
        level: 'drift',
        target: `tls:${host}`,
        msg: `TLS handshake timed out after ${timeoutMs}ms`,
      });
    });
    socket.on('error', (err) => {
      done({
        level: 'critical',
        target: `tls:${host}`,
        msg: `TLS verification failed: ${err.code || err.message}`,
      });
    });
  });
}

export function evaluateDnsPosture({ dmarcTxt, caaRecords, socialResolution }) {
  const results = [];

  // 1. DMARC p=reject on _dmarc.smarter.poker
  const joined = (dmarcTxt || []).map((chunks) =>
    Array.isArray(chunks) ? chunks.join('') : String(chunks)
  );
  const dmarc = joined.find((rec) => /v\s*=\s*DMARC1/i.test(rec));
  if (!dmarc) {
    results.push({
      level: 'critical',
      target: 'dns:_dmarc.smarter.poker',
      msg: 'Missing v=DMARC1 TXT record on _dmarc.smarter.poker',
    });
  } else if (!/;\s*p\s*=\s*reject(?:\s*;|\s*$)/i.test(dmarc)) {
    results.push({
      level: 'critical',
      target: 'dns:_dmarc.smarter.poker',
      msg: `DMARC policy drifted away from p=reject: ${dmarc}`,
    });
  } else {
    results.push({
      level: 'ok',
      target: 'dns:_dmarc.smarter.poker',
      msg: 'DMARC p=reject present',
    });
  }

  // 2. CAA on smarter.poker
  if (!Array.isArray(caaRecords) || caaRecords.length === 0) {
    results.push({
      level: 'drift',
      target: 'dns:CAA:smarter.poker',
      msg: 'Missing CAA records on smarter.poker (any CA could issue certificates)',
    });
  } else {
    const issuers = caaRecords
      .map((r) => r.issue || r.issuewild || r.iodef || '')
      .filter(Boolean)
      .join(', ');
    results.push({
      level: 'ok',
      target: 'dns:CAA:smarter.poker',
      msg: `${caaRecords.length} CAA record(s) present (${issuers || 'configured'})`,
    });
  }

  // 3. social.smarter.poker resolution (dangling CNAME / subdomain takeover check)
  if (!socialResolution || !socialResolution.ok) {
    results.push({
      level: 'drift',
      target: 'dns:social.smarter.poker',
      msg: `social.smarter.poker failed clean resolution: ${socialResolution?.error || 'no records'}`,
    });
  } else {
    results.push({
      level: 'ok',
      target: 'dns:social.smarter.poker',
      msg: `resolves cleanly (${socialResolution.summary})`,
    });
  }

  return results;
}

export async function checkDnsSecurity(resolver = dns) {
  let dmarcTxt = [];
  try {
    dmarcTxt = await resolver.resolveTxt('_dmarc.smarter.poker');
  } catch {
    dmarcTxt = [];
  }

  let caaRecords = [];
  try {
    caaRecords = await resolver.resolveCaa('smarter.poker');
  } catch {
    caaRecords = [];
  }

  let socialResolution = { ok: false, error: 'unresolved' };
  try {
    const addrs = await resolver.resolve4('social.smarter.poker');
    if (Array.isArray(addrs) && addrs.length > 0) {
      socialResolution = { ok: true, summary: `A ${addrs.join(',')}` };
    }
  } catch (errA) {
    try {
      const cnames = await resolver.resolveCname('social.smarter.poker');
      if (Array.isArray(cnames) && cnames.length > 0) {
        socialResolution = {
          ok: false,
          error: `CNAME ${cnames.join(',')} has no live A target (${errA.code || errA.message})`,
        };
      } else {
        socialResolution = { ok: false, error: errA.code || errA.message };
      }
    } catch {
      socialResolution = { ok: false, error: errA.code || errA.message };
    }
  }

  return evaluateDnsPosture({ dmarcTxt, caaRecords, socialResolution });
}

export async function runDriftCheck(opts = {}) {
  const hosts = opts.hosts ?? TLS_HOSTS;
  const checkTls = opts.checkTls ?? checkTlsHost;
  const checkDns = opts.checkDns ?? checkDnsSecurity;

  const tlsResults = await Promise.all(hosts.map((h) => checkTls(h)));
  const dnsResults = await checkDns();
  const all = [...tlsResults, ...dnsResults];
  const findings = all.filter((r) => r.level !== 'ok');
  return { all, findings };
}

async function reportIssueIfConfigured(findings) {
  const token = process.env.GH_TOKEN_ISSUES || process.env.GITHUB_TOKEN || '';
  const repo = process.env.REPO || 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  if (!token || findings.length === 0) return;

  const gh = async (path, init = {}) => {
    const resp = await fetch(`https://api.github.com${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    return resp.json();
  };

  try {
    await gh(`/repos/${repo}/labels`, {
      method: 'POST',
      body: JSON.stringify({ name: 'security-drift', color: 'B60205' }),
    }).catch(() => {});

    const body = [
      'Automated read-only TLS & DNS security posture check (`scripts/ci/check-tls-dns-drift.mjs`).',
      '',
      '## Detected drift',
      '',
      ...findings.map((f) => `- **[${f.level.toUpperCase()}] ${f.target}**: ${f.msg}`),
      '',
      `Checked at: ${new Date().toISOString()}`,
    ].join('\n');

    const title = `TLS / DNS security drift (${new Date().toISOString().slice(0, 10)})`;
    const existing = await gh(`/repos/${repo}/issues?state=open&labels=security-drift&per_page=1`);
    if (Array.isArray(existing) && existing.length > 0) {
      await gh(`/repos/${repo}/issues/${existing[0].number}`, {
        method: 'PATCH',
        body: JSON.stringify({ title, body }),
      });
      console.log(`[tls-dns-drift] updated issue #${existing[0].number}`);
    } else {
      const created = await gh(`/repos/${repo}/issues`, {
        method: 'POST',
        body: JSON.stringify({ title, body, labels: ['security-drift'] }),
      });
      console.log(`[tls-dns-drift] created issue #${created.number}`);
    }
  } catch (err) {
    console.log(`[tls-dns-drift] issue delivery failed: ${err.message}`);
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const { all, findings } = await runDriftCheck();
  console.log(`[tls-dns-drift] checked ${all.length} TLS/DNS assertions (warn <= ${WARN_DAYS}d).`);
  for (const r of all) {
    console.log(`  [${r.level}] ${r.target}: ${r.msg}`);
  }
  await reportIssueIfConfigured(findings);
  process.exit(0);
}

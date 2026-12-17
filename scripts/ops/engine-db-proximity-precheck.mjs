#!/usr/bin/env node
// engine-db-proximity-precheck.mjs: measure, before any cutover, how much
// closer a candidate engine host sits to the production database than the
// serving engine host, and what that does to the hand boundary.
//
// Read-only. It runs a short probe on each host over the fail-closed ssh
// aliases (BatchMode, IdentitiesOnly, ConnectTimeout; one attempt, never a
// retry: a refused login trips fail2ban), reads the public /health, and
// optionally asks public Globalping probes in the Midwest for player RTT.
// The probe prints no environment and no command line; the only key it uses
// is the PUBLISHABLE Supabase key that already ships in the client bundle
// (read from .github/workflows/auto-deploy-hetzner.yml).
//
//   node scripts/ops/engine-db-proximity-precheck.mjs --candidate ca-engine-next
//   node scripts/ops/engine-db-proximity-precheck.mjs --candidate ca-engine-next --player-probes --json-out /tmp/x.json
//   node scripts/ops/engine-db-proximity-precheck.mjs --baseline-only
//
// Exit 0 GO, 1 NO-GO, 2 could not measure. Runbook:
// docs/ops/engine-db-proximity-runbook.md
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  boundaryModel,
  parseProbe,
  summarize,
  THRESHOLDS,
  verdict,
} from './engine-db-proximity-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT_REF = 'kuklfnapbkmacvwxktbh';
const POOLERS = ['aws-0-us-west-2.pooler.supabase.com', 'aws-1-us-west-2.pooler.supabase.com'];
const HEALTH_URL = 'https://engine.smarter.poker/health';
const MIDWEST = [
  'Chicago',
  'Milwaukee',
  'Detroit',
  'Des Moines',
  'St Louis',
  'Kansas City',
  'Indianapolis',
  'Minneapolis',
];

function parseArgs(argv) {
  const a = {
    baseline: 'ca-engine',
    candidate: null,
    samples: 30,
    playerProbes: false,
    jsonOut: null,
    baselineOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--candidate') a.candidate = argv[++i];
    else if (k === '--baseline') a.baseline = argv[++i];
    else if (k === '--samples') a.samples = Math.max(5, Math.min(200, Number(argv[++i]) || 30));
    else if (k === '--player-probes') a.playerProbes = true;
    else if (k === '--json-out') a.jsonOut = argv[++i];
    else if (k === '--baseline-only') a.baselineOnly = true;
    else if (k === '-h' || k === '--help') a.help = true;
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

function publishableKey() {
  const wf = readFileSync(join(ROOT, '.github/workflows/auto-deploy-hetzner.yml'), 'utf8');
  const m = wf.match(/sb_publishable_[A-Za-z0-9_]+/);
  if (!m) throw new Error('no publishable key in auto-deploy-hetzner.yml');
  return m[0];
}

/** The probe each host runs: python3 from stdin, prints one JSON line. */
function remoteProbe(samples, key) {
  return `
import json, socket, ssl, time, http.client, urllib.request
out = {"errors": [], "poolerTcp": {}, "rest": []}
def md(path):
    try:
        with urllib.request.urlopen("http://169.254.169.254/hetzner/v1/metadata/" + path, timeout=2) as r:
            return r.read().decode().strip()
    except Exception as e:
        out["errors"].append("metadata %s: %s" % (path, type(e).__name__))
        return None
out["region"] = md("region")
out["availabilityZone"] = md("availability-zone")
out["hostname"] = md("hostname")
for host in ${JSON.stringify(POOLERS)}:
    xs = []
    try:
        addr = socket.getaddrinfo(host, 5432, socket.AF_INET, socket.SOCK_STREAM)[0][4]
        for _ in range(${samples}):
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM); s.settimeout(3)
            t = time.perf_counter(); s.connect(addr); xs.append((time.perf_counter() - t) * 1000); s.close()
    except Exception as e:
        out["errors"].append("pooler %s: %s" % (host, type(e).__name__))
    out["poolerTcp"][host] = xs
ref = "${PROJECT_REF}.supabase.co"
try:
    c = http.client.HTTPSConnection(ref, timeout=5, context=ssl.create_default_context())
    c.request("GET", "/cdn-cgi/trace"); body = c.getresponse().read().decode()
    out["cfColo"] = next((l.split("=", 1)[1] for l in body.splitlines() if l.startswith("colo=")), None)
    hdr = {"apikey": "${key}", "connection": "keep-alive"}
    for i in range(${samples} + 1):
        t = time.perf_counter()
        c.request("GET", "/auth/v1/health", headers=hdr)
        r = c.getresponse(); r.read()
        ms = (time.perf_counter() - t) * 1000
        if i > 0: out["rest"].append({"ms": ms, "status": r.status})
    c.close()
except Exception as e:
    out["errors"].append("rest: %s" % type(e).__name__)
print(json.dumps(out))
`;
}

/** One fail-closed ssh attempt: one pinned key (-i), BatchMode, IdentitiesOnly, ConnectTimeout. The alias must already carry BatchMode and IdentitiesOnly in ~/.ssh/config. */
function runOnHost(alias, script) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) throw new Error(`not an ssh alias: ${alias}`);
  const g = spawnSync('ssh', ['-G', alias], { encoding: 'utf8' });
  const cfg = g.stdout ?? '';
  if (!/^batchmode yes$/m.test(cfg) || !/^identitiesonly yes$/m.test(cfg)) {
    return {
      ok: false,
      error: `${alias}: ~/.ssh/config block is not fail-closed (needs BatchMode yes and IdentitiesOnly yes); not connecting`,
    };
  }
  const hostname = (cfg.match(/^hostname (\S+)$/m) ?? [])[1] ?? null;
  // The one pinned key the alias names, passed explicitly as well.
  const identities = [...cfg.matchAll(/^identityfile (\S+)$/gm)].map((m) => m[1]);
  if (identities.length !== 1) {
    return {
      ok: false,
      hostname,
      error: `${alias}: expected exactly one IdentityFile, found ${identities.length}; not connecting`,
    };
  }
  const r = spawnSync(
    'ssh',
    [
      '-i',
      identities[0].replace(/^~(?=\/)/, process.env.HOME ?? '~'),
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'ConnectTimeout=10',
      alias,
      'python3 -',
    ],
    {
      input: script,
      encoding: 'utf8',
      timeout: 240_000,
    }
  );
  if (r.status !== 0) {
    return {
      ok: false,
      hostname,
      error: `${alias}: ssh exited ${r.status}; NOT retrying (fail2ban). ${String(r.stderr ?? '').split('\n')[0]}`,
    };
  }
  return { ok: true, hostname, text: r.stdout };
}

function tcpConnectMs(host, port, n) {
  return new Promise((resolve) => {
    const xs = [];
    const one = () => {
      if (xs.length >= n) return resolve(xs);
      const t = process.hrtime.bigint();
      const s = net.connect({ host, port, timeout: 3000 });
      const done = (ok) => {
        if (ok) xs.push(Number(process.hrtime.bigint() - t) / 1e6);
        s.destroy();
        if (!ok) return resolve(xs);
        setTimeout(one, 50);
      };
      s.once('connect', () => done(true));
      s.once('timeout', () => done(false));
      s.once('error', () => done(false));
    };
    one();
  });
}

async function globalping(target) {
  const body = {
    type: 'ping',
    target,
    locations: MIDWEST.map((magic) => ({ magic, limit: 1 })),
    measurementOptions: { packets: 6, protocol: 'TCP', port: 443 },
  };
  const post = await fetch('https://api.globalping.io/v1/measurements', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const { id } = await post.json();
  if (!id) return null;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const d = await (await fetch(`https://api.globalping.io/v1/measurements/${id}`)).json();
    if (d.status === 'finished') {
      return d.results.map((r) => ({
        city: r.probe.city,
        state: r.probe.state,
        avgMs: r.result?.stats?.avg ?? null,
      }));
    }
  }
  return null;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help || (!a.candidate && !a.baselineOnly)) {
    console.log(
      'usage: engine-db-proximity-precheck.mjs --candidate <ssh alias> [--baseline ca-engine] [--samples 30] [--player-probes] [--json-out file] | --baseline-only'
    );
    process.exit(a.help ? 0 : 2);
  }
  const script = remoteProbe(a.samples, publishableKey());
  const report = { at: new Date().toISOString(), thresholds: THRESHOLDS };

  const b = runOnHost(a.baseline, script);
  report.baseline = b.ok
    ? { alias: a.baseline, ip: b.hostname, ...parseProbe(b.text) }
    : { alias: a.baseline, ok: false, error: b.error };
  if (!b.ok) console.error(b.error);
  if (a.candidate) {
    const c = runOnHost(a.candidate, script);
    report.candidate = c.ok
      ? { alias: a.candidate, ip: c.hostname, ...parseProbe(c.text) }
      : { alias: a.candidate, ok: false, error: c.error };
    if (!c.ok) console.error(c.error);
  }

  // Player side: the Ops Mac sits in the Chicago area, where most players are.
  report.playerRtt = {};
  if (report.baseline.ip)
    report.playerRtt.baseline = summarize(await tcpConnectMs(report.baseline.ip, 443, 10));
  if (report.candidate?.ip)
    report.playerRtt.candidate = summarize(await tcpConnectMs(report.candidate.ip, 443, 10));
  if (a.playerProbes) {
    report.playerProbes = {};
    for (const side of ['baseline', 'candidate']) {
      const ip = report[side]?.ip;
      if (ip) report.playerProbes[side] = await globalping(ip).catch(() => null);
    }
  }

  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(10_000) });
    report.health = await res.json();
  } catch (e) {
    report.health = null;
    console.error(`health unreadable: ${e?.message ?? e}`);
  }

  const v = a.candidate
    ? verdict({
        baseline: report.baseline,
        candidate: report.candidate,
        playerRtt: {
          baselineP50: report.playerRtt.baseline?.p50,
          candidateP50: report.playerRtt.candidate?.p50,
        },
      })
    : { go: null, measured: report.baseline.ok, reasons: [], savedMsPerRoundTrip: null };
  report.verdict = v;
  report.boundary = boundaryModel(report.health, v.savedMsPerRoundTrip ?? 0);
  const healthForFile = report.health;
  delete report.health;

  const line = (side) => {
    const s = report[side];
    if (!s) return;
    if (!s.ok)
      return console.log(`${side.padEnd(9)} ${s.alias}: FAILED ${s.error ?? s.errors?.join('; ')}`);
    console.log(
      `${side.padEnd(9)} ${s.alias} ${s.region}/${s.availabilityZone} cf=${s.cfColo}  REST warm p10/p50/p90 ${s.restWarm.p10}/${s.restWarm.p50}/${s.restWarm.p90} ms (n=${s.restWarm.n})  pooler TCP p50 ${s.poolerTcp.p50} ms  player(Mac) TCP p50 ${report.playerRtt[side]?.p50 ?? 'n/a'} ms`
    );
  };
  line('baseline');
  line('candidate');
  if (report.playerProbes) {
    for (const [side, rows] of Object.entries(report.playerProbes)) {
      if (rows)
        console.log(
          `players ${side}: ` +
            rows
              .map((r) => `${r.city} ${r.avgMs === null ? 'n/a' : Math.round(r.avgMs)}`)
              .join(', ')
        );
    }
  }
  if (report.boundary.ok) {
    console.log(
      `engine transit floor ${report.boundary.transitFloorMs} ms; saved per round trip ${report.boundary.savedMsPerRoundTrip} ms`
    );
    for (const [mode, m] of Object.entries(report.boundary.modes)) {
      console.log(
        `  ${mode}: gap p50 ${m.gapP50Ms} / p95 ${m.gapP95Ms} / max ${m.gapMaxMs} ms (rest ${m.restMs}); pre-deal ${m.preDealRoundTrips} RT ${m.preDealP50Ms} -> ${m.preDealProjectedMs} ms; post-hand ${m.postHandRoundTrips} RT ${m.postHandP50Ms} -> ${m.postHandProjectedMs} ms`
      );
    }
  }
  if (a.candidate) console.log(v.go ? 'VERDICT: GO' : `VERDICT: NO-GO (${v.reasons.join('; ')})`);
  if (a.jsonOut)
    writeFileSync(
      a.jsonOut,
      JSON.stringify({ ...report, healthNextHandGap: healthForFile?.nextHandGap ?? null }, null, 2)
    );
  process.exit(!v.measured ? 2 : a.candidate ? (v.go ? 0 : 1) : 0);
}

main().catch((e) => {
  console.error(e?.stack ?? String(e));
  process.exit(2);
});

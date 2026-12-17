// engine-db-proximity-lib.mjs: pure helpers for engine-db-proximity-precheck.mjs.
//
// The engine (Hetzner) talks to the production database (Supabase
// PokerIQ-Production, AWS us-west-2) one round trip at a time, and several
// round trips run one after another at every hand boundary. These helpers turn
// raw probe samples and the live /health nextHandGap phase data into the
// numbers the host-move decision rests on: transit per round trip on each
// host, round trips per boundary phase, and the milliseconds a candidate host
// would save. No I/O lives here so the arithmetic is tested on its own
// (tests/operations/engine-db-proximity.test.ts).
// Runbook: docs/ops/engine-db-proximity-runbook.md

/** Phases of the between-hands gap that wait on the database before the deal. */
export const PRE_DEAL_DB_PHASES = Object.freeze([
  'load_next_hand_inputs',
  'sit_out_eviction',
  'operator_floor_boundary',
  'allocate_hand_number',
  'load_seats',
  'refresh_blinds',
  'dealing',
]);

/** The post-hand chain (settlement, receipts, post-commit obligations). */
export const POST_HAND_DB_PHASES = Object.freeze(['await_post_hand_tasks']);

/** GO thresholds. A candidate that misses any of them is NO-GO. */
export const THRESHOLDS = Object.freeze({
  candidateRestP50MaxMs: 30, // CF PDX/SEA to us-west-2 measured 14-15 ms p50 (edge logs, 2026-12-17)
  candidatePoolerTcpP50MaxMs: 15, // Hetzner Hillsboro to the us-west-2 pooler measured 5.9 ms (2026-12-17)
  minSavedPerRoundTripMs: 50, // the move is only worth a window if each round trip gets at least this much shorter
  maxPlayerRttIncreaseMs: 45, // Ops Mac (Chicago area) to the engine: +29 ms measured for Hillsboro vs Ashburn
});

export function percentile(values, p) {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  if (xs.length === 1) return xs[0];
  const rank = (p / 100) * (xs.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return xs[lo] + (xs[hi] - xs[lo]) * (rank - lo);
}

export function summarize(values) {
  const xs = (values ?? []).filter((v) => Number.isFinite(v));
  const r = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    n: xs.length,
    min: r(xs.length ? Math.min(...xs) : null),
    p10: r(percentile(xs, 10)),
    p50: r(percentile(xs, 50)),
    p90: r(percentile(xs, 90)),
  };
}

/**
 * Parse the JSON the remote probe prints. A REST sample only counts when the
 * answer came from the project region: 200 from the Auth service health
 * (GET /auth/v1/health, served in us-west-2, a few ms of work). A 401 is
 * answered at the Cloudflare edge before any transit to the region, so it
 * would make a far host look near; it is rejected. (A call to an absent RPC
 * is no probe either: PostgREST spends about 1.5 s building its "did you
 * mean" hint over the schema cache, measured 2026-12-16/17.)
 */
export function parseProbe(text) {
  let raw;
  try {
    raw = JSON.parse(String(text).trim().split('\n').filter(Boolean).pop());
  } catch {
    return { ok: false, error: 'probe output is not JSON' };
  }
  const rest = Array.isArray(raw.rest) ? raw.rest : [];
  const regional = rest.filter((s) => s && s.status === 200).map((s) => s.ms);
  const edgeOnly = rest.filter((s) => s && s.status !== 200).length;
  const pooler = {};
  for (const [host, samples] of Object.entries(raw.poolerTcp ?? {})) {
    pooler[host] = summarize(samples);
  }
  const poolerAll = Object.values(raw.poolerTcp ?? {}).flat();
  const errors = Array.isArray(raw.errors) ? raw.errors : [];
  if (regional.length === 0)
    errors.push(`no REST sample reached the region (non-200 answers: ${edgeOnly})`);
  return {
    ok: regional.length > 0 && poolerAll.length > 0,
    region: raw.region ?? null,
    availabilityZone: raw.availabilityZone ?? null,
    hostname: raw.hostname ?? null,
    cfColo: raw.cfColo ?? null,
    restWarm: summarize(regional),
    restNonRegional: edgeOnly,
    poolerTcp: summarize(poolerAll),
    poolerTcpByHost: pooler,
    errors,
  };
}

/**
 * Round trips per phase, estimated as the phase's p50 divided by the engine's
 * own transit floor (eventDbBulkhead.transitFloorMs). A phase shorter than
 * half a floor is in-memory work and counts zero. savedMsPerRoundTrip is the
 * baseline-minus-candidate REST p50.
 */
export function boundaryModel(health, savedMsPerRoundTrip) {
  const gap = health?.nextHandGap;
  const floor =
    health?.eventDbBulkhead?.transitFloorMs ?? health?.backgroundDbBulkhead?.transitFloorMs ?? null;
  if (!gap || !Number.isFinite(floor) || floor <= 0) {
    return { ok: false, error: 'health has no nextHandGap or transit floor' };
  }
  const saved = Number.isFinite(savedMsPerRoundTrip) ? Math.max(0, savedMsPerRoundTrip) : 0;
  const modes = {};
  const byMode = gap.byMode && Object.keys(gap.byMode).length ? gap.byMode : { all: gap };
  for (const [mode, m] of Object.entries(byMode)) {
    const p50 = m.phaseP50Ms ?? {};
    const rows = [];
    const add = (phase, kind) => {
      const ms = p50[phase];
      if (!Number.isFinite(ms)) return;
      const rtt = ms >= floor / 2 ? Math.round((ms / floor) * 10) / 10 : 0;
      const savedMs = Math.min(ms, Math.round(rtt * saved));
      rows.push({ phase, kind, p50Ms: ms, roundTrips: rtt, savedMs, projectedMs: ms - savedMs });
    };
    PRE_DEAL_DB_PHASES.forEach((p) => add(p, 'pre-deal'));
    POST_HAND_DB_PHASES.forEach((p) => add(p, 'post-hand'));
    const sum = (k, field) => rows.filter((r) => r.kind === k).reduce((a, r) => a + r[field], 0);
    const restMs = gap.restMs ?? null;
    const preDeal = sum('pre-deal', 'p50Ms');
    const preDealProjected = sum('pre-deal', 'projectedMs');
    modes[mode] = {
      samples: m.samples ?? null,
      gapP50Ms: m.p50Ms ?? null,
      gapP95Ms: m.p95Ms ?? null,
      gapMaxMs: m.maxMs ?? null,
      over: m.over ?? null,
      restMs,
      preDealRoundTrips: Math.round(sum('pre-deal', 'roundTrips') * 10) / 10,
      preDealP50Ms: preDeal,
      preDealProjectedMs: preDealProjected,
      postHandRoundTrips: Math.round(sum('post-hand', 'roundTrips') * 10) / 10,
      postHandP50Ms: sum('post-hand', 'p50Ms'),
      postHandProjectedMs: sum('post-hand', 'projectedMs'),
      // The rest is a floor: DB work runs under it, so the p50 gap only moves
      // when the work exceeds the rest. What the move buys is headroom and tail.
      headroomUnderRestMs: restMs === null ? null : restMs - preDeal,
      projectedHeadroomUnderRestMs: restMs === null ? null : restMs - preDealProjected,
      rows,
    };
  }
  return { ok: true, transitFloorMs: floor, savedMsPerRoundTrip: saved, modes };
}

/** GO / NO-GO for a candidate host against the serving baseline. */
export function verdict({ baseline, candidate, playerRtt }) {
  const reasons = [];
  const t = THRESHOLDS;
  if (!baseline?.ok) reasons.push('baseline probe failed');
  if (!candidate?.ok) reasons.push('candidate probe failed');
  if (reasons.length) return { go: false, measured: false, reasons, savedMsPerRoundTrip: null };
  const saved = baseline.restWarm.p50 - candidate.restWarm.p50;
  if (candidate.restWarm.p50 > t.candidateRestP50MaxMs)
    reasons.push(`candidate REST p50 ${candidate.restWarm.p50} ms > ${t.candidateRestP50MaxMs} ms`);
  if (candidate.poolerTcp.p50 > t.candidatePoolerTcpP50MaxMs)
    reasons.push(
      `candidate pooler TCP p50 ${candidate.poolerTcp.p50} ms > ${t.candidatePoolerTcpP50MaxMs} ms`
    );
  if (saved < t.minSavedPerRoundTripMs)
    reasons.push(`saves ${Math.round(saved)} ms per round trip < ${t.minSavedPerRoundTripMs} ms`);
  if (
    playerRtt &&
    Number.isFinite(playerRtt.baselineP50) &&
    Number.isFinite(playerRtt.candidateP50)
  ) {
    const delta = playerRtt.candidateP50 - playerRtt.baselineP50;
    if (delta > t.maxPlayerRttIncreaseMs)
      reasons.push(`player RTT rises ${Math.round(delta)} ms > ${t.maxPlayerRttIncreaseMs} ms`);
  }
  return {
    go: reasons.length === 0,
    measured: true,
    reasons,
    savedMsPerRoundTrip: Math.round(saved * 10) / 10,
  };
}

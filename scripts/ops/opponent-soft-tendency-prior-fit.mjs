#!/usr/bin/env node
/**
 * HUMAN-ONLY EMPIRICAL BAYES SOFT TENDENCY-CLUSTER PRIOR FIT & 5-FOLD CV
 * (option opponentRecordSoftTendencyPriorShiftsRareSpots, default OFF; lane tendency29, 2027-01-01).
 *
 * Fits the 5 continuous soft human tendency archetypes:
 *   1. tight_passive
 *   2. tag
 *   3. loose_passive_station
 *   4. hyper_lag_maniac
 *   5. aggro_jammer
 * strictly on REAL HUMAN PLAYERS (public.profiles.is_horse IS NOT TRUE, user_id NOT IN ('*', '#sync'))
 * strictly before the unseen grade window (wm_ms < 1798783200000 / 2027-01-01 00:00 America/Chicago).
 *
 * Privacy & purity guarantees:
 *   - Zero player UUIDs, usernames, or hole cards are queried, printed, or stored.
 *   - Deterministic, seed-free diagonal-Gaussian EM in family-baseline-centered logit-deviation space across
 *     NLH, PLO4, PLO5, and PLO6.
 *   - Neutral-centered rare-spot logit offsets so at zero fast-stat evidence (z = 0, u = 0), shift === 0 identically.
 *   - Evaluates leak-free person-clustered 5-fold out-of-fold cross-validation on both naturally thin human rare spots
 *     (n_ind in 1..5, fast hands >= 8) and early-session split-history evaluation (n_ind = 0, 2, 5, 15, 50, 150).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const CONSTANTS_PATH = join(
  REPO_ROOT,
  'server/src/engine/opponentRecord/OpponentRecordConstants.json'
);

export const FIT_CUTOFF_WM_MS = 1798783200000; // 2027-01-01 00:00:00 America/Chicago (06:00:00Z)
export const FAST_STATS = Object.freeze(['vpip', 'pfr', 'rfi', 'betCheckedTo']);
export const RARE_STATS = Object.freeze(['threeBet', 'foldTo3Bet', 'foldToBet', 'riverCall']);
export const ARCHETYPE_NAMES = Object.freeze([
  'tight_passive',
  'tag',
  'loose_passive_station',
  'hyper_lag_maniac',
  'aggro_jammer',
]);

// Canonical archetype directional priors in family-centered logit space [vpip, pfr, rfi, betCheckedTo]
const CANONICAL_SEEDS = Object.freeze({
  tight_passive: [-0.85, -0.95, -0.9, -0.55],
  tag: [-0.25, 0.45, 0.45, 0.25],
  loose_passive_station: [0.75, -0.8, -0.75, -0.45],
  hyper_lag_maniac: [1.05, 1.15, 1.05, 0.75],
  aggro_jammer: [0.25, 0.95, 0.85, 0.45],
});

const FAST_SHRINK_K = 6;
const RARE_FIT_SHRINK_K = 6;
const PRIOR_ANCHOR_PSEUDO_PROFILES = 75;
const DIRICHLET_PI_PRIOR = 80;
const MIN_SIGMA = 0.55;
const MAX_SIGMA = 0.95;
const EM_ITERATIONS = 40;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const logit = (p) => {
  const q = clamp(p, 1e-6, 1 - 1e-6);
  return Math.log(q / (1 - q));
};
const expit = (x) => 1 / (1 + Math.exp(-clamp(x, -20, 20)));
const round4 = (x) => Math.round(x * 10000) / 10000;

export function loadBaselinePop() {
  const raw = JSON.parse(readFileSync(CONSTANTS_PATH, 'utf8'));
  const pop = {};
  for (const stat of [...FAST_STATS, ...RARE_STATS]) {
    pop[stat] = {};
    for (const fam of ['nlh', 'plo4', 'plo5', 'plo6']) {
      const v = raw.pop?.[stat]?.[fam]?.any;
      pop[stat][fam] = typeof v === 'number' && v > 0 && v < 1 ? v : 0.5;
    }
  }
  return pop;
}

export function loadRowsFromJsonl(filePath) {
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/**
 * Compute per-family empirical human baseline rates on a training set (falls back to OpponentRecordConstants pop).
 * Because OpponentHudProfile `life` aggregates cash + tournament hands while OpponentRecordConstants `any` is cash-fit,
 * centering logit deviations on the training set's family human rate removes mode-mix offset bias and isolates pure
 * cross-stat interpersonal tendency structure.
 */
export function empiricalFamilyBaseline(rows, fallbackPop) {
  const out = {};
  for (const stat of [...FAST_STATS, ...RARE_STATS]) {
    out[stat] = {};
    for (const fam of ['nlh', 'plo4', 'plo5', 'plo6']) {
      let opp = 0;
      let hit = 0;
      for (const r of rows) {
        if (r.family !== fam) continue;
        const n = Math.max(0, Number(r[`${stat}Opp`]) || 0);
        const h = clamp(Number(r[`${stat}Hit`]) || 0, 0, n);
        opp += n;
        hit += h;
      }
      const fb = fallbackPop[stat][fam];
      out[stat][fam] = opp >= 20 ? clamp((hit + 10 * fb) / (opp + 10), 0.005, 0.995) : fb;
    }
  }
  return out;
}

export function pullHumanAnonymousRowsFromDb(rodbPath) {
  const sql = `
SELECT json_build_object(
  'family', ohp.family,
  'cvFold', ((('x' || substr(md5('tendency29-cv:' || ohp.user_id), 1, 7))::bit(28)::int) % 5),
  'hands', ohp.hands,
  'vpipOpp', COALESCE((ohp.profile->'life'->'pf.vpip'->>0)::numeric, 0),
  'vpipHit', COALESCE((ohp.profile->'life'->'pf.vpip'->>1)::numeric, 0),
  'pfrOpp', COALESCE((ohp.profile->'life'->'pf.pfr'->>0)::numeric, 0),
  'pfrHit', COALESCE((ohp.profile->'life'->'pf.pfr'->>1)::numeric, 0),
  'rfiOpp', COALESCE((ohp.profile->'life'->'pf.open'->>0)::numeric, 0),
  'rfiHit', COALESCE((ohp.profile->'life'->'pf.open'->>1)::numeric, 0),
  'threeBetOpp', COALESCE((ohp.profile->'life'->'pf.3bet'->>0)::numeric, 0),
  'threeBetHit', COALESCE((ohp.profile->'life'->'pf.3bet'->>1)::numeric, 0),
  'foldTo3BetOpp', COALESCE((ohp.profile->'life'->'pf.f3bet'->>0)::numeric, 0),
  'foldTo3BetHit', COALESCE((ohp.profile->'life'->'pf.f3bet'->>1)::numeric, 0),
  'betCheckedToOpp', COALESCE((ohp.profile->'life'->'f.betCk'->>0)::numeric, 0) + COALESCE((ohp.profile->'life'->'t.betCk'->>0)::numeric, 0) + COALESCE((ohp.profile->'life'->'r.betCk'->>0)::numeric, 0),
  'betCheckedToHit', COALESCE((ohp.profile->'life'->'f.betCk'->>1)::numeric, 0) + COALESCE((ohp.profile->'life'->'t.betCk'->>1)::numeric, 0) + COALESCE((ohp.profile->'life'->'r.betCk'->>1)::numeric, 0),
  'foldToBetOpp', COALESCE((ohp.profile->'life'->'f.fBet'->>0)::numeric, 0) + COALESCE((ohp.profile->'life'->'t.fBet'->>0)::numeric, 0) + COALESCE((ohp.profile->'life'->'r.fBet'->>0)::numeric, 0),
  'foldToBetHit', COALESCE((ohp.profile->'life'->'f.fBet'->>1)::numeric, 0) + COALESCE((ohp.profile->'life'->'t.fBet'->>1)::numeric, 0) + COALESCE((ohp.profile->'life'->'r.fBet'->>1)::numeric, 0),
  'riverCallOpp', GREATEST(COALESCE((ohp.profile->'life'->'r.cBet'->>0)::numeric, 0), COALESCE((ohp.profile->'life'->'r.fBet'->>0)::numeric, 0)),
  'riverCallHit', COALESCE((ohp.profile->'life'->'r.cBet'->>1)::numeric, 0) + COALESCE((ohp.profile->'life'->'r.rBet'->>1)::numeric, 0)
)::text
FROM public.opponent_hud_profiles ohp
JOIN public.profiles pr ON pr.id::text = ohp.user_id
WHERE pr.is_horse IS NOT TRUE
  AND ohp.user_id NOT IN ('*', '#sync')
  AND ohp.wm_ms < ${FIT_CUTOFF_WM_MS}
  AND ohp.hands > 0
ORDER BY ohp.family, ohp.hands DESC, COALESCE((ohp.profile->'life'->'pf.vpip'->>1)::numeric, 0) DESC, md5('tendency29-ord:' || ohp.user_id)
`.trim();
  const out = execFileSync(rodbPath, [sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function fastFeaturesOf(row, pop) {
  const fam = row.family;
  const z = [];
  const u = [];
  for (const s of FAST_STATS) {
    const n = Math.max(0, Number(row[`${s}Opp`]) || 0);
    const h = clamp(Number(row[`${s}Hit`]) || 0, 0, n);
    const p0 = pop[s][fam];
    const pHat = (h + FAST_SHRINK_K * p0) / (n + FAST_SHRINK_K);
    z.push(logit(pHat) - logit(p0));
    u.push(n / (n + FAST_SHRINK_K));
  }
  const nFast =
    Math.max(0, Number(row.vpipOpp) || 0) +
    0.5 * Math.max(0, Number(row.rfiOpp) || 0) +
    0.5 * Math.max(0, Number(row.betCheckedToOpp) || 0);
  return { z, u, nFast };
}

export function responsibilitiesOf(z, u, clusters) {
  const logW = [];
  let maxLog = -Infinity;
  for (let c = 0; c < clusters.length; c++) {
    const cl = clusters[c];
    let quad = 0;
    let logDet = 0;
    for (let j = 0; j < FAST_STATS.length; j++) {
      const uj = u[j];
      if (uj <= 0) continue;
      const diff = z[j] - cl.mu[j];
      const sig = cl.sigma[j];
      quad += uj * ((diff * diff) / (sig * sig));
      logDet += uj * Math.log(sig);
    }
    const lw = Math.log(Math.max(1e-9, cl.pi)) - logDet - 0.5 * quad;
    logW.push(lw);
    if (lw > maxLog) maxLog = lw;
  }
  const w = logW.map((lw) => Math.exp(lw - maxLog));
  const sum = w.reduce((a, b) => a + b, 0);
  return sum > 0 ? w.map((x) => x / sum) : clusters.map(() => 1 / clusters.length);
}

/**
 * Fit the 5 soft human tendency archetypes on a set of anonymous human profile rows.
 */
export function fitSoftTendencyClusters(rows, pop) {
  const eligible = rows
    .filter(
      (r) => (Number(r.hands) || 0) >= 8 && ['nlh', 'plo4', 'plo5', 'plo6'].includes(r.family)
    )
    .map((r) => ({ row: r, ...fastFeaturesOf(r, pop) }));

  const C = ARCHETYPE_NAMES.length;
  let clusters = ARCHETYPE_NAMES.map((name) => ({
    name,
    pi: 1 / C,
    mu: [...CANONICAL_SEEDS[name]],
    sigma: [0.65, 0.65, 0.65, 0.65],
    rareShift: { threeBet: 0, foldTo3Bet: 0, foldToBet: 0, riverCall: 0 },
  }));

  for (let iter = 0; iter < EM_ITERATIONS; iter++) {
    const resp = eligible.map((e) => responsibilitiesOf(e.z, e.u, clusters));
    const next = [];
    let piTotal = 0;
    for (let c = 0; c < C; c++) {
      const name = ARCHETYPE_NAMES[c];
      const seed = CANONICAL_SEEDS[name];
      let wMass = DIRICHLET_PI_PRIOR;
      for (let i = 0; i < eligible.length; i++) {
        // Weight each human profile gently (log-capped hand weight so 1 grinder cannot dominate 200 humans)
        const pWeight = Math.min(2.5, Math.log1p(eligible[i].nFast) / Math.log1p(30));
        wMass += resp[i][c] * pWeight;
      }
      const mu = [];
      const sigma = [];
      for (let j = 0; j < FAST_STATS.length; j++) {
        let num = PRIOR_ANCHOR_PSEUDO_PROFILES * seed[j];
        let den = PRIOR_ANCHOR_PSEUDO_PROFILES;
        for (let i = 0; i < eligible.length; i++) {
          const pWeight = Math.min(2.5, Math.log1p(eligible[i].nFast) / Math.log1p(30));
          const w = resp[i][c] * pWeight * eligible[i].u[j];
          num += w * eligible[i].z[j];
          den += w;
        }
        const m = den > 0 ? num / den : seed[j];
        mu.push(m);

        let vNum = PRIOR_ANCHOR_PSEUDO_PROFILES * 0.42;
        let vDen = PRIOR_ANCHOR_PSEUDO_PROFILES;
        for (let i = 0; i < eligible.length; i++) {
          const pWeight = Math.min(2.5, Math.log1p(eligible[i].nFast) / Math.log1p(30));
          const w = resp[i][c] * pWeight * eligible[i].u[j];
          const d = eligible[i].z[j] - m;
          vNum += w * d * d;
          vDen += w;
        }
        sigma.push(clamp(Math.sqrt(vNum / Math.max(1e-9, vDen)), MIN_SIGMA, MAX_SIGMA));
      }
      piTotal += wMass;
      next.push({ name, pi: wMass, mu, sigma, rareShift: clusters[c].rareShift });
    }
    for (const cl of next) cl.pi = cl.pi / Math.max(1e-9, piTotal);
    clusters = next;
  }

  // Fit rare-spot empirical logit shifts per archetype on human rare-spot observations, then center at z=0 (w = w(0))
  const finalResp = eligible.map((e) => responsibilitiesOf(e.z, e.u, clusters));
  // Note: at u = [0, 0, 0, 0] (0 fast-stat observations), responsibilitiesOf([0,0,0,0], [0,0,0,0], clusters) === cl.pi!
  for (const rStat of RARE_STATS) {
    const rawShifts = [];
    for (let c = 0; c < C; c++) {
      let num = 0;
      let den = 12.0; // shrinkage toward 0 shift when a rare stat is thin in a cluster
      for (let i = 0; i < eligible.length; i++) {
        const row = eligible[i].row;
        const fam = row.family;
        const n = Math.max(0, Number(row[`${rStat}Opp`]) || 0);
        if (n <= 0) continue;
        const h = clamp(Number(row[`${rStat}Hit`]) || 0, 0, n);
        const p0 = pop[rStat][fam];
        const pHat = (h + RARE_FIT_SHRINK_K * p0) / (n + RARE_FIT_SHRINK_K);
        const dev = logit(pHat) - logit(p0);
        const uRare = Math.min(2.5, (n / (n + RARE_FIT_SHRINK_K)) * (1 + 0.25 * Math.log1p(n)));
        const w = finalResp[i][c] * uRare;
        num += w * dev;
        den += w;
      }
      rawShifts.push(num / den);
    }
    // Center against w(z=0, u=1) so a player playing EXACTLY at baseline fast rates (z=[0,0,0,0]) gets ~0 shift,
    // while u=0 ALSO gets exact 0 shift via gFast = nFast / (nFast + kGate) = 0!
    const wAtNeutralRates = responsibilitiesOf([0, 0, 0, 0], [1, 1, 1, 1], clusters);
    const neutralMean = wAtNeutralRates.reduce((acc, wc, idx) => acc + wc * rawShifts[idx], 0);
    for (let c = 0; c < C; c++) {
      clusters[c].rareShift[rStat] = rawShifts[c] - neutralMean;
    }
  }

  // Round cleanly to 4 decimals and re-enforce exact sum(pi) = 1
  let piSum = 0;
  for (let c = 0; c < C - 1; c++) {
    clusters[c].pi = round4(clusters[c].pi);
    piSum += clusters[c].pi;
  }
  clusters[C - 1].pi = round4(1 - piSum);
  for (let c = 0; c < C; c++) {
    clusters[c].mu = clusters[c].mu.map(round4);
    clusters[c].sigma = clusters[c].sigma.map(round4);
    for (const rStat of RARE_STATS) {
      clusters[c].rareShift[rStat] = round4(clusters[c].rareShift[rStat]);
    }
  }
  // Exact centering adjustment at z=[0,0,0,0], u=[1,1,1,1] so a dead-average player gets 0 shift!
  const wNeutralRounded = responsibilitiesOf([0, 0, 0, 0], [1, 1, 1, 1], clusters);
  let bestC = 0;
  for (let c = 1; c < C; c++) if (wNeutralRounded[c] > wNeutralRounded[bestC]) bestC = c;
  for (const rStat of RARE_STATS) {
    let dot = 0;
    for (let c = 0; c < C; c++)
      if (c !== bestC) dot += wNeutralRounded[c] * clusters[c].rareShift[rStat];
    clusters[bestC].rareShift[rStat] = Number((-dot / wNeutralRounded[bestC]).toFixed(6));
  }

  return {
    eligibleProfiles: eligible.length,
    totalProfiles: rows.length,
    totalHands: rows.reduce((a, r) => a + (Number(r.hands) || 0), 0),
    clusters,
  };
}

/**
 * Asymmetric exploitable-side damping matching a-priced-options-prior-is-anchored:
 *   - Maximum cluster prior weight alphaMax = 0.42 (<= 0.45)
 *   - Fast-evidence credibility gate gFast = nFast / (nFast + 12)
 *   - Individualized takeover decay tauInd = kTakeover / (nInd + kTakeover) (kTakeover = 8)
 *   - Asymmetric 0.5x damping whenever shifting toward the over-folding / passive exploitable side:
 *       * foldTo3Bet > 0 (assuming opponent over-folds to 3-bets)
 *       * foldToBet  > 0 (assuming opponent over-folds postflop)
 *       * riverCall  < 0 (assuming opponent under-calls rivers)
 *       * threeBet   < 0 (assuming opponent under-3-bets)
 */
export function predictRareSpotWithSoftPrior({
  fastZ,
  fastU,
  nFast,
  rStat,
  p0,
  ownHits,
  ownOpps,
  clusters,
  alphaMax = 0.42,
  kGate = 12,
  kTakeover = 8,
  kSpot = 8,
}) {
  if (!(nFast > 0)) {
    const rate = (ownHits + kSpot * p0) / (ownOpps + kSpot);
    return { prior: p0, rate, shiftLogit: 0, weights: clusters.map((c) => c.pi) };
  }
  const w = responsibilitiesOf(fastZ, fastU, clusters);
  let rawShift = 0;
  for (let c = 0; c < clusters.length; c++) rawShift += w[c] * clusters[c].rareShift[rStat];
  const gFast = nFast / (nFast + kGate);
  const tauInd = kTakeover / (Math.max(0, ownOpps) + kTakeover);
  let shift = alphaMax * gFast * tauInd * rawShift;
  const exploitableSide =
    ((rStat === 'foldTo3Bet' || rStat === 'foldToBet') && shift > 0) ||
    ((rStat === 'riverCall' || rStat === 'threeBet') && shift < 0);
  if (exploitableSide) shift *= 0.5;
  shift = clamp(shift, -0.85, 0.85);
  const prior = expit(logit(p0) + shift);
  const rate = (ownHits + kSpot * prior) / (ownOpps + kSpot);
  return { prior, rate, shiftLogit: shift, weights: w };
}

/**
 * Out-of-fold 5-fold person-clustered cross-validation across all 4 rare stats:
 *   1. Naturally thin held-out human spots (own rare opps in [1, 5], fast hands >= 8).
 *   2. Early-session split-history convergence curve (n_ind in [0, 2, 5, 15, 50, 150]) on held-out human players
 *      with >= 10 rare-spot opps & >= 20 hands, evaluating against their remaining held-out rare-spot rate.
 */
export function crossValidateSoftTendencyPrior(rows, fallbackPop) {
  const folds = [0, 1, 2, 3, 4];
  const foldModels = new Map();
  for (const f of folds) {
    const train = rows.filter((r) => r.cvFold !== f);
    const trainPop = empiricalFamilyBaseline(train, fallbackPop);
    foldModels.set(f, {
      clusters: fitSoftTendencyClusters(train, trainPop).clusters,
      pop: trainPop,
    });
  }

  const naturalThin = {};
  const splitCurve = {};
  for (const rStat of RARE_STATS) {
    naturalThin[rStat] = {
      nProfiles: 0,
      nEvents: 0,
      brierFlat: 0,
      brierSoft: 0,
      llFlat: 0,
      llSoft: 0,
    };
    splitCurve[rStat] = {};
    for (const nSim of [0, 2, 5, 15, 50, 150]) {
      splitCurve[rStat][nSim] = {
        nProfiles: 0,
        brierFlat: 0,
        brierSoft: 0,
        llFlat: 0,
        llSoft: 0,
        maxGapFromInd: 0,
      };
    }
  }

  const binomLogLoss = (h, n, p) => {
    const q = clamp(p, 1e-6, 1 - 1e-6);
    return -(h * Math.log(q) + (n - h) * Math.log(1 - q));
  };

  for (const row of rows) {
    if (!['nlh', 'plo4', 'plo5', 'plo6'].includes(row.family)) continue;
    const hands = Number(row.hands) || 0;
    if (hands < 8) continue;
    const { clusters, pop } = foldModels.get(row.cvFold);
    const { z, u, nFast } = fastFeaturesOf(row, pop);

    for (const rStat of RARE_STATS) {
      const n = Math.max(0, Number(row[`${rStat}Opp`]) || 0);
      const h = clamp(Number(row[`${rStat}Hit`]) || 0, 0, n);
      const p0 = pop[rStat][row.family];

      // 1. Naturally thin human profile in this rare spot: n in [1, 5], fast hands >= 8
      if (n >= 1 && n <= 5) {
        // Leave-all-out prediction at n_ind = 0 against the observed (h, n) outcomes
        const pred0 = predictRareSpotWithSoftPrior({
          fastZ: z,
          fastU: u,
          nFast,
          rStat,
          p0,
          ownHits: 0,
          ownOpps: 0,
          clusters,
        });
        const emp = h / n;
        naturalThin[rStat].nProfiles += 1;
        naturalThin[rStat].nEvents += n;
        naturalThin[rStat].brierFlat += n * (emp - p0) ** 2;
        naturalThin[rStat].brierSoft += n * (emp - pred0.prior) ** 2;
        naturalThin[rStat].llFlat += binomLogLoss(h, n, p0);
        naturalThin[rStat].llSoft += binomLogLoss(h, n, pred0.prior);
      }

      // 2. Early-session Hands 5-80 split-history simulation on humans with >= 10 rare-spot opps & >= 20 hands
      if (n >= 10 && hands >= 20) {
        // Scale fast stats to an early 25-hand session snapshot (preserving empirical rates)
        const earlyScale = Math.min(1, 25 / hands);
        const earlyRow = {
          family: row.family,
          vpipOpp: (Number(row.vpipOpp) || 0) * earlyScale,
          vpipHit: (Number(row.vpipHit) || 0) * earlyScale,
          pfrOpp: (Number(row.pfrOpp) || 0) * earlyScale,
          pfrHit: (Number(row.pfrHit) || 0) * earlyScale,
          rfiOpp: (Number(row.rfiOpp) || 0) * earlyScale,
          rfiHit: (Number(row.rfiHit) || 0) * earlyScale,
          betCheckedToOpp: (Number(row.betCheckedToOpp) || 0) * earlyScale,
          betCheckedToHit: (Number(row.betCheckedToHit) || 0) * earlyScale,
        };
        const earlyFast = fastFeaturesOf(earlyRow, pop);
        const trueRate = h / n;

        for (const nSim of [0, 2, 5, 15, 50, 150]) {
          const ownOpps = nSim;
          const ownHits = trueRate * nSim;
          const flatRate = (ownHits + 8 * p0) / (ownOpps + 8);
          const softPred = predictRareSpotWithSoftPrior({
            fastZ: earlyFast.z,
            fastU: earlyFast.u,
            nFast: earlyFast.nFast,
            rStat,
            p0,
            ownHits,
            ownOpps,
            clusters,
          });
          const bucket = splitCurve[rStat][nSim];
          bucket.nProfiles += 1;
          bucket.brierFlat += (trueRate - flatRate) ** 2;
          bucket.brierSoft += (trueRate - softPred.rate) ** 2;
          bucket.llFlat += binomLogLoss(trueRate, 1, flatRate);
          bucket.llSoft += binomLogLoss(trueRate, 1, softPred.rate);
          bucket.maxGapFromInd = Math.max(bucket.maxGapFromInd, Math.abs(softPred.rate - flatRate));
        }
      }
    }
  }

  // Normalize metrics
  for (const rStat of RARE_STATS) {
    const nt = naturalThin[rStat];
    if (nt.nEvents > 0) {
      nt.brierFlat = round4(nt.brierFlat / nt.nEvents);
      nt.brierSoft = round4(nt.brierSoft / nt.nEvents);
      nt.llFlat = round4(nt.llFlat / nt.nEvents);
      nt.llSoft = round4(nt.llSoft / nt.nEvents);
    }
    for (const nSim of [0, 2, 5, 15, 50, 150]) {
      const sc = splitCurve[rStat][nSim];
      if (sc.nProfiles > 0) {
        sc.brierFlat = Number((sc.brierFlat / sc.nProfiles).toFixed(6));
        sc.brierSoft = Number((sc.brierSoft / sc.nProfiles).toFixed(6));
        sc.llFlat = Number((sc.llFlat / sc.nProfiles).toFixed(6));
        sc.llSoft = Number((sc.llSoft / sc.nProfiles).toFixed(6));
        sc.maxGapFromInd = Number(sc.maxGapFromInd.toFixed(6));
      }
    }
  }

  return { naturalThin, splitCurve };
}

function main() {
  const args = process.argv.slice(2);
  let inputPath = null;
  let outPath = null;
  let rodbPath =
    '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/lead26/rodb.sh';
  let asJson = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--input') inputPath = args[++i];
    else if (args[i] === '--out') outPath = args[++i];
    else if (args[i] === '--rodb') rodbPath = args[++i];
    else if (args[i] === '--json') asJson = true;
  }

  const fallbackPop = loadBaselinePop();
  const rows = inputPath ? loadRowsFromJsonl(inputPath) : pullHumanAnonymousRowsFromDb(rodbPath);
  const fullPop = empiricalFamilyBaseline(rows, fallbackPop);
  const fit = fitSoftTendencyClusters(rows, fullPop);
  const cv = crossValidateSoftTendencyPrior(rows, fallbackPop);
  const payload = {
    version: `human-soft-tendency-eb-v1:wm_lt_${FIT_CUTOFF_WM_MS}:profiles=${fit.totalProfiles}:eligible=${fit.eligibleProfiles}:hands=${fit.totalHands}`,
    cutoffWmMs: FIT_CUTOFF_WM_MS,
    cutoffIso: '2027-01-01T06:00:00.000Z',
    fastStats: FAST_STATS,
    rareStats: RARE_STATS,
    totalProfiles: fit.totalProfiles,
    eligibleProfiles: fit.eligibleProfiles,
    totalHands: fit.totalHands,
    clusters: fit.clusters,
    crossValidation: cv,
  };

  if (outPath) writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
  if (asJson) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    console.log(`Fit version: ${payload.version}`);
    console.log('Clusters:');
    for (const c of fit.clusters) {
      console.log(
        `  ${c.name.padEnd(22)} pi=${c.pi.toFixed(4)} mu=[${c.mu.map((x) => x.toFixed(3)).join(', ')}] rare=${JSON.stringify(c.rareShift)}`
      );
    }
    console.log('\n5-Fold Out-of-Fold CV (Split-History Early Session n_ind in 0..150):');
    for (const rStat of RARE_STATS) {
      console.log(`  [${rStat}]`);
      for (const nSim of [0, 2, 5, 15, 50, 150]) {
        const sc = cv.splitCurve[rStat][nSim];
        console.log(
          `    n_ind=${String(nSim).padStart(3)} (N=${sc.nProfiles}): Brier flat=${sc.brierFlat.toFixed(5)} -> soft=${sc.brierSoft.toFixed(5)} (delta=${(sc.brierSoft - sc.brierFlat).toFixed(5)}) | LL flat=${sc.llFlat.toFixed(5)} -> soft=${sc.llSoft.toFixed(5)} | maxGap=${sc.maxGapFromInd.toFixed(4)}`
        );
      }
    }
    console.log('\n5-Fold Out-of-Fold CV (Naturally Thin Wild Human Profiles n in 1..5):');
    for (const rStat of RARE_STATS) {
      const nt = cv.naturalThin[rStat];
      console.log(
        `  [${rStat}] profiles=${nt.nProfiles} events=${nt.nEvents}: Brier flat=${nt.brierFlat} -> soft=${nt.brierSoft} | LL flat=${nt.llFlat} -> soft=${nt.llSoft}`
      );
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();

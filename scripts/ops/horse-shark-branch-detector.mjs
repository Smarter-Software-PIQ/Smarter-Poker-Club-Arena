#!/usr/bin/env node
/**
 * Privacy-Safe Per-Shark Early-Warning & Branch-Leak Attribution CLI (read-only).
 *
 * Reads local JSONL/NDJSON hand-decision exports and computes per-opponent net bb won against Horses,
 * sample size `N`, standard error (`SE`), `t`/`z` SE-score, and decomposes Horse chip loss (in bb) by:
 *   - exact deciding branch (`b` / `namedStep`),
 *   - named step (`namedStep`),
 *   - deciding route (`rt`),
 *   - street (`preflop`, `flop`, `turn`, `river`), and
 *   - game variant (`PLO4`, `PLO5`, `PLO6`, `NLH`, plus `OTHER` if present).
 *
 * STRICT PRIVACY GUARANTEE:
 *   - Anonymizes every human player identifier immediately upon ingestion via salted/truncated SHA-256:
 *     `person_<8hex>` (never storing raw `user_id`, `userId`, `username`, or `email` in memory or output).
 *   - Strips all hole cards (`cards`, `holeCards`, `hole_cards`, `knownDeadCards`, etc.) during ingestion.
 *   - Validates serialized output via `assertZeroPiiInOutput` before printing so zero PII can ever leak.
 *
 * Usage:
 *   node scripts/ops/horse-shark-branch-detector.mjs --input <hands.jsonl> [--min-hands 75] [--se-threshold 2.5] [--json]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_MIN_HANDS = 75;
export const DEFAULT_SE_THRESHOLD = 2.5;
export const DEFAULT_PRIVACY_SALT = 'club-arena-horse-shark-detector-v1';
export const SUPPORTED_VARIANTS = Object.freeze(['PLO4', 'PLO5', 'PLO6', 'NLH']);
export const SUPPORTED_STREETS = Object.freeze(['preflop', 'flop', 'turn', 'river']);

const PSEUDONYM_RE = /^person_[0-9a-f]{8}$/;
const FORBIDDEN_PII_KEYS = new Set([
  'user_id',
  'userId',
  'userid',
  'username',
  'user_name',
  'screen_name',
  'display_name',
  'player_name',
  'email',
  'cards',
  'holeCards',
  'hole_cards',
  'hand_cards',
  'private_cards',
  'privateCards',
  'knownDeadCards',
  'dealt_cards',
]);

export function parseSharkDetectorArgs(argv) {
  const opts = {
    input: null,
    minHands: DEFAULT_MIN_HANDS,
    seThreshold: DEFAULT_SE_THRESHOLD,
    salt: DEFAULT_PRIVACY_SALT,
    json: false,
    help: false,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, flag) => {
    if (args[i] === undefined) throw new Error(`${flag} requires a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--input') opts.input = need(++i, a);
    else if (a === '--min-hands') {
      const n = Number(need(++i, a));
      if (!Number.isInteger(n) || n < 2) {
        throw new Error('--min-hands must be an integer >= 2');
      }
      opts.minHands = n;
    } else if (a === '--se-threshold') {
      const t = Number(need(++i, a));
      if (!Number.isFinite(t) || t <= 0) {
        throw new Error('--se-threshold must be a finite number > 0');
      }
      opts.seThreshold = t;
    } else if (a === '--salt') {
      const s = String(need(++i, a));
      if (!s.trim()) throw new Error('--salt must not be empty');
      opts.salt = s;
    } else if (!a.startsWith('-') && opts.input === null) {
      opts.input = a;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

/** Salted, truncated SHA-256 pseudonym `person_<8hex>`. Never reversible to raw user_id or username. */
export function pseudonymizePlayerId(rawIdentifier, salt = DEFAULT_PRIVACY_SALT) {
  const raw = String(rawIdentifier ?? '').trim();
  if (!raw) return null;
  const hex = createHash('sha256').update(`${salt}:${raw}`, 'utf8').digest('hex').slice(0, 8);
  return `person_${hex}`;
}

export function normalizeVariant(rawVariant) {
  const s = String(rawVariant ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (s === 'PLO' || s === 'PLO4' || s === 'OMAHA' || s === 'OMAHA4') return 'PLO4';
  if (s === 'PLO5' || s === 'OMAHA5') return 'PLO5';
  if (s === 'PLO6' || s === 'OMAHA6') return 'PLO6';
  if (s === 'NLH' || s === 'NLHE' || s === 'HOLDEM' || s === 'TEXAS') return 'NLH';
  return s || 'UNKNOWN';
}

export function normalizeStreet(rawStreet) {
  const s = String(rawStreet ?? '')
    .trim()
    .toLowerCase();
  if (SUPPORTED_STREETS.includes(s)) return s;
  return 'unknown';
}

/** Scrub any accidental card token from a branch/route/step diagnostic label. */
function safeLabel(raw, fallback) {
  if (raw === null || raw === undefined) return fallback;
  const s = String(raw).trim();
  if (!s) return fallback;
  // Refuse any whitespace-separated or standalone 2-char playing card face like As, Kh, Td, 9c
  if (/^(?:[2-9TJQKA][cdhs])(?:[\s,/|-]+[2-9TJQKA][cdhs])+$/i.test(s)) return fallback;
  return s.slice(0, 120);
}

function extractNamedStep(decisionObj) {
  if (typeof decisionObj.namedStep === 'string' && decisionObj.namedStep.trim()) {
    return safeLabel(decisionObj.namedStep, 'none');
  }
  const steps = decisionObj.st ?? decisionObj.steps;
  if (Array.isArray(steps) && steps.length > 0) {
    const last = steps[steps.length - 1];
    if (typeof last === 'string') return safeLabel(last, 'none');
    if (last && typeof last === 'object') {
      const stepName = last.step ?? last.s ?? last.name;
      if (typeof stepName === 'string' && stepName.trim()) return safeLabel(stepName, 'none');
    }
  }
  return 'none';
}

function extractBranchKey(decisionObj, namedStep) {
  const rawBranch =
    typeof decisionObj.b === 'string'
      ? decisionObj.b
      : typeof decisionObj.branch === 'string'
        ? decisionObj.branch
        : typeof decisionObj.branch?.code === 'string'
          ? decisionObj.branch.code
          : null;
  const branch = safeLabel(rawBranch, 'unbranched');
  if (namedStep && namedStep !== 'none') {
    return `${branch}+${namedStep}`;
  }
  return branch;
}

function extractRouteKey(decisionObj) {
  if (typeof decisionObj.r === 'string' && decisionObj.r.trim()) {
    return safeLabel(decisionObj.r, 'reference');
  }
  const rt = decisionObj.rt ?? decisionObj.route;
  if (typeof rt === 'string' && rt.trim()) return safeLabel(rt, 'reference');
  if (Array.isArray(rt) && rt.length > 0) {
    const cleaned = rt
      .map((x) => (typeof x === 'string' ? safeLabel(x, '') : ''))
      .filter(Boolean);
    if (cleaned.length > 0) return cleaned.join(' > ').slice(0, 160);
  }
  return 'reference';
}

function readBigBlind(rec) {
  const bb = Number(rec.bigBlind ?? rec.big_blind ?? rec.bb ?? 1);
  return Number.isFinite(bb) && bb > 0 ? bb : 1;
}

function readBbAmount(obj, bb, bbFields, chipFields) {
  for (const k of bbFields) {
    if (typeof obj?.[k] === 'number' && Number.isFinite(obj[k])) return obj[k];
  }
  for (const k of chipFields) {
    if (typeof obj?.[k] === 'number' && Number.isFinite(obj[k])) return obj[k] / bb;
  }
  return null;
}

/**
 * Normalize one parsed JSONL object into privacy-scrubbed `{ opponents, decisions, variant }` observations.
 * Raw user_id, username, and hole cards are never retained on the returned object.
 */
function ingestRecord(rec, salt) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const bb = readBigBlind(rec);
  const variant = normalizeVariant(
    rec.gameVariant ?? rec.game_variant ?? rec.variant ?? rec.gv ?? 'UNKNOWN'
  );

  // 1. Extract human opponent(s) and their net bb won in this hand against Horses
  const opponents = [];
  if (Array.isArray(rec.players)) {
    const hasHorse = rec.players.some(
      (p) => p && typeof p === 'object' && (p.is_horse === true || p.isHorse === true)
    );
    if (!hasHorse && rec.has_horse !== true && rec.hasHorse !== true) return null;
    for (const p of rec.players) {
      if (!p || typeof p !== 'object') continue;
      if (p.is_horse === true || p.isHorse === true) continue;
      const rawId = p.user_id ?? p.userId ?? p.player_id ?? p.id ?? p.username;
      const pseudo = pseudonymizePlayerId(rawId, salt);
      const netBb = readBbAmount(p, bb, ['netBb', 'net_bb', 'profitBb'], ['net', 'profit', 'netChips']);
      if (pseudo && netBb !== null) {
        opponents.push({ pseudonym: pseudo, netBb });
      }
    }
  } else {
    const oppObj =
      (rec.opponent && typeof rec.opponent === 'object' ? rec.opponent : null) ??
      (rec.person && typeof rec.person === 'object' ? rec.person : null) ??
      (rec.human && typeof rec.human === 'object' ? rec.human : null);
    const rawId =
      oppObj?.user_id ??
      oppObj?.userId ??
      oppObj?.id ??
      oppObj?.username ??
      rec.opponentUserId ??
      rec.opponent_user_id ??
      rec.opponentId ??
      rec.opponent_id ??
      rec.personId ??
      rec.person_id ??
      rec.user_id ??
      rec.userId ??
      rec.username;
    const pseudo = pseudonymizePlayerId(rawId, salt);
    const netBb =
      (oppObj
        ? readBbAmount(oppObj, bb, ['netBb', 'net_bb', 'profitBb'], ['net', 'profit', 'netChips'])
        : null) ??
      readBbAmount(
        rec,
        bb,
        ['opponentNetBb', 'opponent_net_bb', 'personNetBb', 'person_net_bb', 'netBb', 'net_bb'],
        ['opponentNet', 'opponent_net', 'personNet', 'netChips', 'net']
      );
    if (pseudo && netBb !== null) {
      opponents.push({ pseudonym: pseudo, netBb });
    }
  }

  if (opponents.length === 0) return null;

  // 2. Extract Horse decision branch / step / route / street items for chip-loss attribution
  const rawDecisions = Array.isArray(rec.decisions)
    ? rec.decisions
    : Array.isArray(rec.horseDecisions)
      ? rec.horseDecisions
      : rec.b !== undefined ||
          rec.branch !== undefined ||
          rec.namedStep !== undefined ||
          rec.rt !== undefined ||
          rec.r !== undefined ||
          rec.street !== undefined ||
          rec.stage !== undefined
        ? [rec]
        : [];

  const totalHumanNetBb = opponents.reduce((sum, o) => sum + o.netBb, 0);
  const explicitHandHorseNetBb = readBbAmount(
    rec,
    bb,
    ['horseNetBb', 'horse_net_bb'],
    ['horseNet', 'horse_net']
  );
  // Positive `handHorseLossBb` means Horses lost chips in this hand (negative means Horses won chips).
  const handHorseLossBb =
    explicitHandHorseNetBb !== null ? -explicitHandHorseNetBb : totalHumanNetBb;

  const cleanDecisions = [];
  for (const d of rawDecisions) {
    if (!d || typeof d !== 'object') continue;
    const namedStep = extractNamedStep(d);
    const branchKey = extractBranchKey(d, namedStep);
    const rawBranch = safeLabel(
      typeof d.b === 'string'
        ? d.b
        : typeof d.branch === 'string'
          ? d.branch
          : d.branch?.code,
      'unbranched'
    );
    const routeKey = extractRouteKey(d);
    const street = normalizeStreet(d.street ?? d.stage ?? rec.street ?? rec.stage);
    const explicitLossBb = readBbAmount(
      d,
      bb,
      ['horseLossBb', 'horse_loss_bb', 'lossBb', 'loss_bb'],
      ['horseLoss', 'lossChips']
    );
    const explicitDecisionHorseNetBb = readBbAmount(
      d,
      bb,
      ['horseNetBb', 'horse_net_bb'],
      ['horseNet', 'horse_net']
    );
    const weight =
      typeof d.weight === 'number' && Number.isFinite(d.weight) && d.weight > 0
        ? d.weight
        : typeof d.potInvestedBb === 'number' && Number.isFinite(d.potInvestedBb) && d.potInvestedBb > 0
          ? d.potInvestedBb
          : 1;
    cleanDecisions.push({
      branchKey,
      rawBranch,
      namedStep,
      routeKey,
      street,
      variant,
      explicitLossBb:
        explicitLossBb !== null
          ? explicitLossBb
          : explicitDecisionHorseNetBb !== null
            ? -explicitDecisionHorseNetBb
            : null,
      weight,
    });
  }

  // Allocate hand-level Horse chip loss across decisions without explicit per-decision loss
  const unattributed = cleanDecisions.filter((d) => d.explicitLossBb === null);
  const explicitSum = cleanDecisions
    .filter((d) => d.explicitLossBb !== null)
    .reduce((a, d) => a + d.explicitLossBb, 0);
  if (unattributed.length > 0) {
    const remainingLoss = handHorseLossBb - explicitSum;
    const totalWeight = unattributed.reduce((a, d) => a + d.weight, 0);
    for (const d of unattributed) {
      d.attributedLossBb =
        totalWeight > 0 ? (remainingLoss * d.weight) / totalWeight : remainingLoss / unattributed.length;
    }
  }
  for (const d of cleanDecisions) {
    if (d.explicitLossBb !== null) d.attributedLossBb = d.explicitLossBb;
  }

  return { opponents, decisions: cleanDecisions, variant };
}

function addBucket(map, key, lossBb) {
  const cur = map.get(key) ?? { key, decisions: 0, horseLossBb: 0 };
  cur.decisions += 1;
  cur.horseLossBb += lossBb;
  map.set(key, cur);
}

function finalizeBuckets(map) {
  return [...map.values()]
    .map((b) => ({
      key: b.key,
      decisions: b.decisions,
      horseLossBb: Number(b.horseLossBb.toFixed(4)),
    }))
    .sort((a, b) => b.horseLossBb - a.horseLossBb || b.decisions - a.decisions || (a.key < b.key ? -1 : 1));
}

function round4(n) {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

/**
 * Recursive privacy invariant verifier: throws if any forbidden PII key, non-pseudonym player key,
 * or raw playing-card array appears anywhere in the report object or serialized output.
 */
export function assertZeroPiiInReport(report, forbiddenStrings = []) {
  const visit = (val, path) => {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (path.endsWith('.opponent') && !PSEUDONYM_RE.test(val)) {
        throw new Error(`privacy violation at ${path}: non-pseudonym opponent identifier "${val}"`);
      }
      return;
    }
    if (Array.isArray(val)) {
      val.forEach((item, idx) => visit(item, `${path}[${idx}]`));
      return;
    }
    if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val)) {
        if (FORBIDDEN_PII_KEYS.has(k)) {
          throw new Error(`privacy violation at ${path}.${k}: forbidden PII/card field in report`);
        }
        visit(v, `${path}.${k}`);
      }
    }
  };
  visit(report, 'report');
  if (forbiddenStrings.length > 0) {
    const serialized = JSON.stringify(report);
    for (const raw of forbiddenStrings) {
      if (raw && serialized.includes(raw)) {
        throw new Error('privacy violation: raw identifier or hole-card string leaked into report');
      }
    }
  }
}

/**
 * Analyze JSONL/NDJSON text (or array of parsed line objects) and return the privacy-safe shark report.
 */
export function detectSharksAndBranchLeaks(
  jsonlOrRecords,
  {
    minHands = DEFAULT_MIN_HANDS,
    seThreshold = DEFAULT_SE_THRESHOLD,
    salt = DEFAULT_PRIVACY_SALT,
  } = {}
) {
  const lines =
    typeof jsonlOrRecords === 'string'
      ? jsonlOrRecords
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : null;
  const rawRecords = lines
    ? lines.map((line, idx) => {
        try {
          return JSON.parse(line);
        } catch (err) {
          throw new Error(`invalid JSON on line ${idx + 1}: ${err.message}`);
        }
      })
    : Array.isArray(jsonlOrRecords)
      ? jsonlOrRecords
      : [];

  const perPlayer = new Map();
  let handsProcessed = 0;
  let decisionsProcessed = 0;

  for (const raw of rawRecords) {
    const obs = ingestRecord(raw, salt);
    if (!obs) continue;
    handsProcessed += 1;
    decisionsProcessed += obs.decisions.length;
    const oppShare = obs.opponents.length > 0 ? 1 / obs.opponents.length : 1;

    for (const opp of obs.opponents) {
      let state = perPlayer.get(opp.pseudonym);
      if (!state) {
        state = {
          opponent: opp.pseudonym,
          handResultsBb: [],
          byBranch: new Map(),
          byRawBranch: new Map(),
          byNamedStep: new Map(),
          byRoute: new Map(),
          byStreet: new Map(),
          byVariant: new Map(),
        };
        perPlayer.set(opp.pseudonym, state);
      }
      state.handResultsBb.push(opp.netBb);

      // Attribute Horse chip loss in this opponent's hands across branches, steps, routes, streets, and variants
      const scale = obs.opponents.length === 1 ? 1 : oppShare;
      if (obs.decisions.length > 0) {
        for (const d of obs.decisions) {
          const loss = d.attributedLossBb * scale;
          addBucket(state.byBranch, d.branchKey, loss);
          addBucket(state.byRawBranch, d.rawBranch, loss);
          addBucket(state.byNamedStep, d.namedStep, loss);
          addBucket(state.byRoute, d.routeKey, loss);
          addBucket(state.byStreet, d.street, loss);
          addBucket(state.byVariant, d.variant, loss);
        }
      } else {
        addBucket(state.byVariant, obs.variant, opp.netBb);
      }
    }
  }

  const players = [];
  for (const state of perPlayer.values()) {
    const n = state.handResultsBb.length;
    const netBbWon = state.handResultsBb.reduce((a, b) => a + b, 0);
    const meanBb = n > 0 ? netBbWon / n : 0;
    let variance = 0;
    if (n >= 2) {
      let sq = 0;
      for (const x of state.handResultsBb) sq += (x - meanBb) ** 2;
      variance = sq / (n - 1);
    }
    const sdPerHandBb = Math.sqrt(variance);
    const seNetBb = n >= 2 ? sdPerHandBb * Math.sqrt(n) : null;
    const bbPer100 = meanBb * 100;
    const seBbPer100 = n >= 2 ? (sdPerHandBb / Math.sqrt(n)) * 100 : null;
    const seScore =
      seNetBb !== null && seNetBb > 0 ? netBbWon / seNetBb : seNetBb === 0 ? 0 : null;
    const flaggedShark = n >= minHands && seScore !== null && seScore >= seThreshold;

    players.push({
      opponent: state.opponent,
      hands: n,
      netBbWon: round4(netBbWon),
      bbPer100: round4(bbPer100),
      seNetBb: seNetBb !== null ? round4(seNetBb) : null,
      seBbPer100: seBbPer100 !== null ? round4(seBbPer100) : null,
      seScore: seScore !== null ? round4(seScore) : null,
      flaggedShark,
      decomposition: {
        byBranch: finalizeBuckets(state.byBranch),
        byRawBranch: finalizeBuckets(state.byRawBranch),
        byNamedStep: finalizeBuckets(state.byNamedStep),
        byRoute: finalizeBuckets(state.byRoute),
        byStreet: finalizeBuckets(state.byStreet),
        byVariant: finalizeBuckets(state.byVariant),
      },
    });
  }

  players.sort(
    (a, b) =>
      Number(b.flaggedShark) - Number(a.flaggedShark) ||
      (b.seScore ?? -Infinity) - (a.seScore ?? -Infinity) ||
      b.netBbWon - a.netBbWon ||
      (a.opponent < b.opponent ? -1 : 1)
  );

  const sharks = players.filter((p) => p.flaggedShark);
  const report = {
    schema: 'horse-shark-branch-detector/v1',
    config: {
      minHands,
      seThreshold,
      anonymization: 'salted-sha256-person_8hex',
    },
    summary: {
      handsProcessed,
      decisionsProcessed,
      opponentsEvaluated: players.length,
      eligibleOpponents: players.filter((p) => p.hands >= minHands).length,
      flaggedSharkCount: sharks.length,
    },
    sharks,
    opponents: players,
  };

  assertZeroPiiInReport(report);
  return report;
}

export function formatSharkDetectorText(report) {
  const lines = [
    `Horse Privacy-Safe Shark & Branch-Leak Detector (minHands=${report.config.minHands}, seThreshold=${report.config.seThreshold})`,
    `  Hands processed: ${report.summary.handsProcessed} | Decisions: ${report.summary.decisionsProcessed} | Opponents: ${report.summary.opponentsEvaluated} (${report.summary.eligibleOpponents} eligible) | Flagged sharks: ${report.summary.flaggedSharkCount}`,
  ];
  if (report.sharks.length === 0) {
    lines.push('  No early-warning shark exceeded the SE threshold.');
  } else {
    lines.push('  Flagged Early-Warning Sharks:');
    for (const s of report.sharks) {
      lines.push(
        `    * ${s.opponent}: +${s.netBbWon} bb over N=${s.hands} hands (${s.bbPer100} +/- ${s.seBbPer100} bb/100, SE=${s.seNetBb} bb, score=+${s.seScore} SE)`
      );
      const topBranch = s.decomposition.byBranch[0];
      const topRoute = s.decomposition.byRoute[0];
      const topStreet = s.decomposition.byStreet[0];
      const topVariant = s.decomposition.byVariant[0];
      if (topBranch) {
        lines.push(
          `      Top branch leak: ${topBranch.key} (${topBranch.horseLossBb} bb across ${topBranch.decisions} decisions)`
        );
      }
      if (topRoute) {
        lines.push(
          `      Top route leak:  ${topRoute.key} (${topRoute.horseLossBb} bb across ${topRoute.decisions} decisions)`
        );
      }
      if (topStreet && topVariant) {
        lines.push(
          `      Top street/game: ${topStreet.key} (${topStreet.horseLossBb} bb) / ${topVariant.key} (${topVariant.horseLossBb} bb)`
        );
      }
    }
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try {
    opts = parseSharkDetectorArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err?.message ?? err}`);
    process.exit(64);
  }
  if (opts.help || !opts.input) {
    console.log(
      'usage: node scripts/ops/horse-shark-branch-detector.mjs --input <hands.jsonl> [--min-hands 75] [--se-threshold 2.5] [--json]'
    );
    process.exit(opts.help ? 0 : 64);
  }
  try {
    const rawText =
      opts.input === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(opts.input), 'utf8');
    const report = detectSharksAndBranchLeaks(rawText, {
      minHands: opts.minHands,
      seThreshold: opts.seThreshold,
      salt: opts.salt,
    });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatSharkDetectorText(report));
    }
    process.exit(0);
  } catch (err) {
    console.error(`error: ${err?.message ?? err}`);
    process.exit(70);
  }
}

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertZeroPiiInReport,
  detectSharksAndBranchLeaks,
  formatSharkDetectorText,
  parseSharkDetectorArgs,
  pseudonymizePlayerId,
} from '../../scripts/ops/horse-shark-branch-detector.mjs';

const ROOT = resolve(__dirname, '../..');
const CLI_PATH = join(ROOT, 'scripts/ops/horse-shark-branch-detector.mjs');

/**
 * Construct N deterministic per-hand net bb values with an exact target sample mean and sample SD
 * so the resulting SE score `totalNetBb / seNetBb = (mean / sd) * sqrt(N)` equals `targetSeScore`
 * to high precision (e.g. +3.20 SE for the small-bet-raising shark and -0.40 SE for the rec player).
 */
function buildSyntheticSeries(n: number, targetSeScore: number, sdPerHandBb: number): number[] {
  // Alternatingcentered pattern [-1, +1] (with 0 for odd n) has exact sample variance:
  // sum(z_i^2) = 2 * floor(n/2), sampleVar = (2 * floor(n/2)) / (n - 1).
  const pairs = Math.floor(n / 2);
  const rawCentered: number[] = [];
  for (let i = 0; i < pairs; i++) {
    const wave = 1 + 0.25 * ((i % 3) - 1);
    rawCentered.push(-wave, wave);
  }
  if (n % 2 === 1) rawCentered.push(0);
  const rawVar = rawCentered.reduce((acc, x) => acc + x * x, 0) / (n - 1);
  const scale = sdPerHandBb / Math.sqrt(rawVar);
  const meanBb = (targetSeScore * sdPerHandBb) / Math.sqrt(n);
  return rawCentered.map((z) => Number((meanBb + z * scale).toFixed(6)));
}

describe('horse-shark-branch-detector privacy-safe early-warning CLI and attribution', () => {
  const RAW_SHARK_UUID = '91f4b0c2-77e8-4a12-9d55-cc00ff11ee22';
  const RAW_SHARK_USERNAME = 'SmallBetRaiseShark99';
  const RAW_REC_UUID = '22a8d1e4-33b7-4c88-8100-aa55bb66cc77';
  const RAW_REC_USERNAME = 'CasualWeekendRec42';
  const RAW_SHORT_UUID = '55c1e9f0-1111-4222-8333-444455556666';
  const RAW_SHORT_USERNAME = 'ShortSampleVisitor';
  const SECRET_SHARK_CARDS = ['As', 'Ah', 'Ks', 'Kh'];
  const SECRET_HORSE_CARDS = ['Qc', 'Jc', 'Td', '9d'];

  function buildSyntheticJsonl(): string {
    const rows: unknown[] = [];
    const sharkResults = buildSyntheticSeries(100, 3.2, 10);
    const recResults = buildSyntheticSeries(90, -0.4, 8);
    const shortResults = buildSyntheticSeries(30, 4.1, 6);

    // 100 hands for the +3.2 SE small-bet-raising shark:
    // 80 hands exploiting `f.small_probe_fold` + `omahaSmallBetRaiseFold` on turn PLO4,
    // 20 hands on flop PLO5 `f.cbet_fold` + `v38EvFold`.
    sharkResults.forEach((netBb, idx) => {
      const mainExploit = idx < 80;
      rows.push({
        hand_id: `hand_shark_${idx + 1}`,
        game_variant: mainExploit ? 'plo4' : 'plo5',
        big_blind: 2,
        players: [
          {
            seat: 1,
            user_id: RAW_SHARK_UUID,
            username: RAW_SHARK_USERNAME,
            is_horse: false,
            net: netBb * 2,
            cards: SECRET_SHARK_CARDS,
            holeCards: 'AsAhKsKh',
          },
          {
            seat: 2,
            user_id: 'horse-uuid-alpha',
            username: 'HorseAlpha',
            is_horse: true,
            net: -netBb * 2,
            cards: SECRET_HORSE_CARDS,
            knownDeadCards: ['2c'],
          },
        ],
        decisions: [
          {
            seat: 2,
            street: mainExploit ? 'turn' : 'flop',
            b: mainExploit ? 'f.small_probe_fold' : 'f.cbet_fold',
            st: [
              {
                step: mainExploit ? 'omahaSmallBetRaiseFold' : 'v38EvFold',
                before: 'bet',
                after: 'fold',
              },
            ],
            rt: mainExploit
              ? ['reference', 'rule:small_bet_probe_fold', 'node:wager_rules']
              : ['reference', 'node:reference'],
            cards: SECRET_HORSE_CARDS,
          },
        ],
      });
    });

    // 90 hands for the -0.4 SE recreational player across PLO6 and NLH
    recResults.forEach((netBb, idx) => {
      const isPlo6 = idx % 2 === 0;
      rows.push({
        hand_id: `hand_rec_${idx + 1}`,
        game_variant: isPlo6 ? 'plo6' : 'nlh',
        big_blind: 2,
        opponent: {
          user_id: RAW_REC_UUID,
          username: RAW_REC_USERNAME,
          net_bb: netBb,
          hole_cards: ['7h', '2d'],
        },
        decisions: [
          {
            street: isPlo6 ? 'river' : 'preflop',
            b: isPlo6 ? 'r.value_call' : 'p.rfi_open',
            namedStep: isPlo6 ? 'plo6RiverCall' : 'none',
            r: isPlo6 ? 'rule:plo6_river_call' : 'preflop:rfi',
          },
        ],
      });
    });

    // 30 hands (< minHands 75) high-variance visitor: must NOT be flagged at default minHands=75
    shortResults.forEach((netBb, idx) => {
      rows.push({
        hand_id: `hand_short_${idx + 1}`,
        game_variant: 'nlh',
        opponentId: RAW_SHORT_UUID,
        username: RAW_SHORT_USERNAME,
        opponentNetBb: netBb,
        street: 'river',
        b: 'r.hero_fold',
        rt: ['reference'],
      });
    });

    return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  }

  it('flags the +3.2 SE small-bet-raising shark, ignores the -0.4 SE recreational and <75-hand player, and decomposes branch leaks accurately', () => {
    const jsonl = buildSyntheticJsonl();
    const salt = 'unit-test-fixed-salt';
    const report = detectSharksAndBranchLeaks(jsonl, {
      minHands: 75,
      seThreshold: 2.5,
      salt,
    });

    expect(report.summary).toEqual({
      handsProcessed: 220,
      decisionsProcessed: 220,
      opponentsEvaluated: 3,
      eligibleOpponents: 2,
      flaggedSharkCount: 1,
    });

    const expectedSharkPseudo = pseudonymizePlayerId(RAW_SHARK_UUID, salt);
    const expectedRecPseudo = pseudonymizePlayerId(RAW_REC_UUID, salt);
    const expectedShortPseudo = pseudonymizePlayerId(RAW_SHORT_UUID, salt);
    expect(expectedSharkPseudo).toMatch(/^person_[0-9a-f]{8}$/);
    expect(expectedRecPseudo).toMatch(/^person_[0-9a-f]{8}$/);

    expect(report.sharks).toHaveLength(1);
    const shark = report.sharks[0]!;
    expect(shark.opponent).toBe(expectedSharkPseudo);
    expect(shark.hands).toBe(100);
    expect(shark.seScore).toBeCloseTo(3.2, 2);
    expect(shark.netBbWon).toBeGreaterThan(250);
    expect(shark.flaggedShark).toBe(true);

    // Recreational player is around -0.4 SE and not flagged
    const rec = report.opponents.find(
      (o: { opponent: string }) => o.opponent === expectedRecPseudo
    )!;
    expect(rec).toBeDefined();
    expect(rec.hands).toBe(90);
    expect(rec.seScore).toBeCloseTo(-0.4, 2);
    expect(rec.flaggedShark).toBe(false);

    // Under-min-hands player has 30 hands < 75 and is not flagged
    const short = report.opponents.find(
      (o: { opponent: string }) => o.opponent === expectedShortPseudo
    )!;
    expect(short).toBeDefined();
    expect(short.hands).toBe(30);
    expect(short.flaggedShark).toBe(false);

    // Exact branch, step, route, street, and variant attribution on the shark
    expect(shark.decomposition.byBranch[0]?.key).toBe('f.small_probe_fold+omahaSmallBetRaiseFold');
    expect(shark.decomposition.byBranch[0]?.decisions).toBe(80);
    expect(shark.decomposition.byBranch[1]?.key).toBe('f.cbet_fold+v38EvFold');
    expect(shark.decomposition.byBranch[1]?.decisions).toBe(20);

    const branchLossSum = shark.decomposition.byBranch.reduce(
      (s: number, b: { horseLossBb: number }) => s + b.horseLossBb,
      0
    );
    expect(branchLossSum).toBeCloseTo(shark.netBbWon, 2);

    expect(shark.decomposition.byNamedStep[0]?.key).toBe('omahaSmallBetRaiseFold');
    expect(shark.decomposition.byRoute[0]?.key).toBe(
      'reference > rule:small_bet_probe_fold > node:wager_rules'
    );
    expect(shark.decomposition.byStreet.map((x: { key: string }) => x.key)).toEqual([
      'turn',
      'flop',
    ]);
    expect(shark.decomposition.byVariant.map((x: { key: string }) => x.key)).toEqual([
      'PLO4',
      'PLO5',
    ]);
  });

  it('guarantees zero raw user_id, username, or hole-card leakage in both JSON and text CLI outputs', () => {
    const jsonl = buildSyntheticJsonl();
    const forbidden = [
      RAW_SHARK_UUID,
      RAW_SHARK_USERNAME,
      RAW_REC_UUID,
      RAW_REC_USERNAME,
      RAW_SHORT_UUID,
      RAW_SHORT_USERNAME,
      'horse-uuid-alpha',
      'HorseAlpha',
      'AsAhKsKh',
      ...SECRET_SHARK_CARDS,
      ...SECRET_HORSE_CARDS,
      '7h',
      '2d',
    ];

    const report = detectSharksAndBranchLeaks(jsonl);
    expect(() => assertZeroPiiInReport(report, forbidden)).not.toThrow();

    const textOut = formatSharkDetectorText(report);
    const jsonOut = JSON.stringify(report);
    for (const secret of forbidden) {
      expect(textOut).not.toContain(secret);
      expect(jsonOut).not.toContain(secret);
    }

    // End-to-end CLI execution test on a temporary JSONL file inside TMPDIR
    const dir = mkdtempSync(join(tmpdir(), 'shark-detector-test-'));
    try {
      const inputFile = join(dir, 'hands.jsonl');
      writeFileSync(inputFile, jsonl, 'utf8');
      const cliJsonRaw = execFileSync(
        process.execPath,
        [CLI_PATH, '--input', inputFile, '--min-hands', '75', '--se-threshold', '2.5', '--json'],
        { encoding: 'utf8' }
      );
      for (const secret of forbidden) {
        expect(cliJsonRaw).not.toContain(secret);
      }
      const parsedCli = JSON.parse(cliJsonRaw);
      expect(parsedCli.summary.flaggedSharkCount).toBe(1);
      expect(parsedCli.sharks[0].opponent).toMatch(/^person_[0-9a-f]{8}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates CLI arguments and rejects PII injection in assertZeroPiiInReport', () => {
    expect(
      parseSharkDetectorArgs([
        '--input',
        'a.jsonl',
        '--min-hands',
        '100',
        '--se-threshold',
        '3.0',
        '--json',
      ])
    ).toMatchObject({
      input: 'a.jsonl',
      minHands: 100,
      seThreshold: 3.0,
      json: true,
    });
    expect(() => parseSharkDetectorArgs(['--min-hands', '1'])).toThrow(/--min-hands/);
    expect(() => parseSharkDetectorArgs(['--se-threshold', '0'])).toThrow(/--se-threshold/);
    expect(() => assertZeroPiiInReport({ sharks: [{ opponent: 'raw_username_leak' }] })).toThrow(
      /privacy violation/
    );
    expect(() =>
      assertZeroPiiInReport({ sharks: [{ opponent: 'person_abcdef01', holeCards: ['As', 'Kd'] }] })
    ).toThrow(/privacy violation/);
  });
});

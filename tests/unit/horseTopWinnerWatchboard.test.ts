import { describe, expect, it } from 'vitest';
import {
  ACTION_LINES,
  DEFAULT_DAYS,
  DEFAULT_MIN_HANDS,
  DEFAULT_MIN_MATCHES,
  DEFAULT_Z_THRESHOLD,
  READ_ONLY_SESSION_PREFIX,
  buildWatchboardSql,
  formatWatchboardText,
  judgeTopWinners,
  parseArgs,
  runCli,
} from '../../scripts/ops/horse-top-winner-watchboard.mjs';
import { assertReadOnlySql } from '../../scripts/ops/holdem-blanket-scoreboard-lib.mjs';
import {
  EXIT_CLEAN,
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_USAGE,
} from '../../scripts/ops/ops-report-exit-codes.mjs';

/** Helper: construct a synthetic aggregated row with exact mean and per-hand SD. */
function makeRow({
  playerKey,
  gameFormat,
  hands,
  matches = 0,
  meanBb,
  sdBb,
  lines = {},
}: {
  playerKey: string;
  gameFormat: string;
  hands: number;
  matches?: number;
  meanBb: number;
  sdBb: number;
  lines?: Partial<Record<(typeof ACTION_LINES)[number], { n: number; netBb: number }>>;
}) {
  const netBb = hands * meanBb;
  // sum(x^2) = (n - 1) * sd^2 + n * mean^2
  const netBbSq = (hands - 1) * sdBb * sdBb + hands * meanBb * meanBb;
  const row: Record<string, unknown> = {
    player_key: playerKey,
    game_format: gameFormat,
    hands,
    matches,
    net_bb: netBb,
    net_bb_sq: netBbSq,
  };
  for (const line of ACTION_LINES) {
    const l = lines[line] ?? { n: 0, netBb: 0 };
    row[`${line}_n`] = l.n;
    row[`${line}_net_bb`] = l.netBb;
  }
  return row;
}

describe('horse-top-winner-watchboard: SQL & privacy invariants', () => {
  const sinceMs = Date.parse('2026-12-15T00:00:00Z');
  const untilMs = Date.parse('2026-12-29T00:00:00Z');
  const salt = '0123456789abcdef';

  it('builds a strictly read-only SQL query passing assertReadOnlySql with salted md5 hash and zero PII/hole cards', () => {
    const sql = buildWatchboardSql({ sinceMs, untilMs, salt });
    expect(() => assertReadOnlySql(sql)).not.toThrow();
    expect(READ_ONLY_SESSION_PREFIX).toContain('SET TRANSACTION READ ONLY');
    expect(READ_ONLY_SESSION_PREFIX).toContain('statement_timeout');
    expect(sql).toContain(`left(md5('${salt}' || e.user_id::text), 10) AS player_key`);
    // Never leaks raw usernames, emails, display names, or hole cards
    expect(sql).not.toMatch(/hole_cards|username|display_name|email/i);
    // Covers all 6 public action lines
    for (const line of ACTION_LINES) {
      expect(sql).toContain(`${line}_n`);
      expect(sql).toContain(`${line}_net_bb`);
    }
  });

  it('rejects invalid salt, inverted range, or oversized range', () => {
    expect(() => buildWatchboardSql({ sinceMs, untilMs, salt: 'not-hex!' })).toThrow(/salt/i);
    expect(() => buildWatchboardSql({ sinceMs: untilMs, untilMs: sinceMs, salt })).toThrow(
      /sinceMs/i
    );
    expect(() =>
      buildWatchboardSql({ sinceMs, untilMs: sinceMs + 100 * 86_400_000, salt })
    ).toThrow(/exceed/i);
  });
});

describe('horse-top-winner-watchboard: judgeTopWinners', () => {
  it('flags a player beating Horses by > 2.5 SE over >= 500 hands and attributes top public action lines', () => {
    // 600 hands, mean +0.25 bb/hand (+25 bb/100), sd 2.0 -> SE = 2/sqrt(600) = 0.08165 -> z = 3.06 > 2.5
    const winner = makeRow({
      playerKey: 'a1b2c3d4e5',
      gameFormat: 'plo4 cash hu',
      hands: 600,
      meanBb: 0.25,
      sdBb: 2.0,
      lines: {
        preflop_limp: { n: 240, netBb: 75 },
        preflop_3bet: { n: 90, netBb: 55 },
        river_bet: { n: 80, netBb: 20 },
      },
    });
    // Breakeven / noisy player below 2.5 SE (z ~ 1.22)
    const noisy = makeRow({
      playerKey: 'b2c3d4e5f6',
      gameFormat: 'plo4 cash hu',
      hands: 600,
      meanBb: 0.1,
      sdBb: 2.0,
    });
    // Losing player (negative z)
    const loser = makeRow({
      playerKey: 'c3d4e5f6a7',
      gameFormat: 'plo4 cash hu',
      hands: 600,
      meanBb: -0.3,
      sdBb: 2.0,
    });

    const report = judgeTopWinners([winner, noisy, loser]);
    expect(report.verdict).toBe('FLAGGED');
    expect(report.exit).toBe(EXIT_REPORT_ACT);
    expect(report.qualifiedCount).toBe(3);
    expect(report.flaggedCount).toBe(1);
    expect(report.flagged[0]!.playerKey).toBe('a1b2c3d4e5');
    expect(report.flagged[0]!.zScore).toBeCloseTo(3.0619, 2);
    expect(report.flagged[0]!.bb100).toBeCloseTo(25, 4);
    expect(report.flagged[0]!.qualifiedBy).toBe('hands');
    expect(report.flagged[0]!.topLines[0]!.line).toBe('preflop_limp');
    expect(report.flagged[0]!.topLines[1]!.line).toBe('preflop_3bet');
    expect(report.flagged[0]!.lines.preflop_limp.rate).toBeCloseTo(0.4, 4);
  });

  it('qualifies and flags HU/Spin players with >= 30 matches even when hands < 500', () => {
    // 320 hands across 35 HU SNG matches: mean +0.4 bb/hand, sd 2.2 -> SE = 0.123 -> z = 3.25 > 2.5
    const huSngWinner = makeRow({
      playerKey: 'd4e5f6a7b8',
      gameFormat: 'nlh tournament hu',
      hands: 320,
      matches: 35,
      meanBb: 0.4,
      sdBb: 2.2,
      lines: {
        preflop_open: { n: 150, netBb: 95 },
        preflop_3bet: { n: 40, netBb: 33 },
      },
    });
    // Under both floors (320 hands, 20 matches) -> not qualified, not flagged
    const underFloor = makeRow({
      playerKey: 'e5f6a7b8c9',
      gameFormat: 'nlh tournament hu',
      hands: 320,
      matches: 20,
      meanBb: 0.5,
      sdBb: 2.0,
    });

    const report = judgeTopWinners([huSngWinner, underFloor]);
    expect(report.flaggedCount).toBe(1);
    expect(report.flagged[0]!.playerKey).toBe('d4e5f6a7b8');
    expect(report.flagged[0]!.qualifiedBy).toBe('matches');
    expect(report.entries.find((e) => e.playerKey === 'e5f6a7b8c9')?.qualified).toBe(false);
  });

  it('merges multi-slice rows for the same (playerKey, gameFormat) and respects custom thresholds', () => {
    const slice1 = makeRow({
      playerKey: 'f6a7b8c9d0',
      gameFormat: 'plo6 cash hu',
      hands: 150,
      meanBb: 0.35,
      sdBb: 2.0,
      lines: { flop_bet: { n: 60, netBb: 30 } },
    });
    const slice2 = makeRow({
      playerKey: 'f6a7b8c9d0',
      gameFormat: 'plo6 cash hu',
      hands: 150,
      meanBb: 0.35,
      sdBb: 2.0,
      lines: { flop_bet: { n: 60, netBb: 30 } },
    });

    // Under default minHands=500 -> clean
    const defReport = judgeTopWinners([slice1, slice2]);
    expect(defReport.verdict).toBe('CLEAN');
    expect(defReport.exit).toBe(EXIT_CLEAN);

    // Under custom minHands=250, zThreshold=2.0 -> flagged (300 hands, z ~ 3.03)
    const customReport = judgeTopWinners([slice1, slice2], { minHands: 250, zThreshold: 2.0 });
    expect(customReport.verdict).toBe('FLAGGED');
    expect(customReport.flaggedCount).toBe(1);
    expect(customReport.flagged[0]!.hands).toBe(300);
    expect(customReport.flagged[0]!.lines.flop_bet.n).toBe(120);
  });
});

describe('horse-top-winner-watchboard: CLI args & runCli', () => {
  it('parses defaults and configurable flags (--days, --min-hands, --min-matches, --z, --json)', () => {
    expect(parseArgs([])).toMatchObject({
      days: DEFAULT_DAYS,
      minHands: DEFAULT_MIN_HANDS,
      minMatches: DEFAULT_MIN_MATCHES,
      zThreshold: DEFAULT_Z_THRESHOLD,
      json: false,
    });
    expect(
      parseArgs([
        '--days',
        '7',
        '--min-hands',
        '250',
        '--min-matches',
        '20',
        '--z',
        '3.0',
        '--json',
      ])
    ).toMatchObject({
      days: 7,
      minHands: 250,
      minMatches: 20,
      zThreshold: 3.0,
      json: true,
    });
    expect(() => parseArgs(['--days', '0'])).toThrow();
    expect(() => parseArgs(['--z', '99'])).toThrow();
    expect(() => parseArgs(['--bogus'])).toThrow();
  });

  it('runCli returns EXIT_REPORT_ACT on flagged winners, EXIT_CLEAN when clean, EXIT_USAGE on bad args, EXIT_FAILED on query error', () => {
    const now = () => Date.parse('2026-12-29T00:00:00Z');
    const out: string[] = [];
    const err: string[] = [];

    const flaggedRow = makeRow({
      playerKey: '1122334455',
      gameFormat: 'nlh tournament spin',
      hands: 400,
      matches: 40,
      meanBb: 0.45,
      sdBb: 2.0,
      lines: { preflop_open: { n: 180, netBb: 110 } },
    });

    const actCode = runCli(['--json'], {
      now,
      salt: 'abcdef0123456789',
      query: () => [{ watchboard_rows: [flaggedRow] }],
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });
    expect(actCode).toBe(EXIT_REPORT_ACT);
    const parsed = JSON.parse(out.join('\n'));
    expect(parsed.verdict).toBe('FLAGGED');
    expect(parsed.flaggedCount).toBe(1);

    const text = formatWatchboardText(parsed, { sinceMs: parsed.sinceMs, untilMs: parsed.untilMs });
    expect(text).toContain('1122334455');
    expect(text).toContain('preflop_open');

    const cleanCode = runCli([], {
      now,
      salt: 'abcdef0123456789',
      query: () => [{ watchboard_rows: [] }],
      stdout: () => {},
      stderr: () => {},
    });
    expect(cleanCode).toBe(EXIT_CLEAN);

    const usageCode = runCli(['--unknown'], {
      stdout: () => {},
      stderr: () => {},
    });
    expect(usageCode).toBe(EXIT_USAGE);

    const failCode = runCli([], {
      now,
      salt: 'abcdef0123456789',
      query: () => {
        throw new Error('simulated db timeout');
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(failCode).toBe(EXIT_FAILED);
  });
});

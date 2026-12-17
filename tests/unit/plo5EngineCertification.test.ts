import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_FAILED, EXIT_USAGE, MIN_N } from '../../scripts/ops/horse-exploit-report-lib.mjs';
import {
  GAME,
  MIN_DECISIONS,
  MODE,
  VERDICT_EXIT,
  certificationPlan,
  certifyRaw,
  checkMinDecisions,
  formatCertification,
} from '../../scripts/ops/plo5-engine-certification-lib.mjs';
import { runCli } from '../../scripts/ops/plo5-engine-certification.mjs';

// Owner item relayed to this lane on 2026-12-17: certify five-card Omaha on a fresh sample collected after
// the next engine cutover, instead of the December 16 read that could never grow its 22 pre-cutover decisions.

const SINCE = Date.parse('2026-12-17T01:00:00Z');
const UNTIL = Date.parse('2026-12-17T22:15:00Z');

/** A finest-grain heads-up fold-to-bet row of the exploit report's cells query, one window (w 0). */
function fold(o: Record<string, unknown> = {}) {
  const n = (o.n as number) ?? 400;
  const share = (o.fold as number) ?? 0.3;
  const th = (o.th as number) ?? 0.4;
  const shown = (o.shown as number) ?? 0;
  return {
    w: 0,
    d: '',
    st: (o.st as string) ?? 'river',
    fam: 'fold_to_bet',
    ln: (o.ln as string) ?? 'barrel',
    sz: '0.50-0.75',
    wy: 'hu',
    ps: '',
    x: 'first',
    n,
    sw: n,
    sw2: n,
    f: n * share,
    k: n * (1 - share),
    r: 0,
    y: 0,
    th: n * th,
    p0: n * 20,
    bet: n * 13,
    bs: shown,
    bs2: shown,
    ba: shown * ((o.air as number) ?? 0),
    bth: shown * ((o.bal as number) ?? 0.25),
    pc: 0,
    pn: 0,
    pn2: 0,
  };
}

const streets = (n: Record<string, number>) =>
  (['flop', 'turn', 'river'] as const).map((st) => fold({ st, n: n[st] ?? 400 }));

function rawDoc(cells: unknown[]) {
  return {
    plan: [{ report: { read_at: '2026-12-17T22:18:00Z', counts: [], switches: [] } }],
    parts: [
      {
        game: 'plo5',
        isCash: false,
        stride: 1,
        ms: 0,
        row: [
          {
            report: {
              read_at: '2026-12-17T22:18:00Z',
              game: 'plo5',
              cash: false,
              stride: 1,
              cells,
              hands: [{ w: 0, d: '', n: 2000, sw: 2000, ph: 4000, pph: 0 }],
              builds: [
                {
                  b: 'd2f09a6feade',
                  first: '2026-12-17T04:08:30Z',
                  last: '2026-12-17T22:00:00Z',
                  n: 2000,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

const plan = () => certificationPlan({ sinceMs: SINCE, untilMs: UNTIL }, UNTIL);

describe('PLO5 engine certification on a fresh post-cutover sample', () => {
  it('reads one window of PLO5 tournaments only, starting at the cutover', () => {
    const p = plan();
    expect(p.parts.length).toBeGreaterThan(0);
    expect(
      p.parts.every((part: { game: string; isCash: boolean }) => part.game === GAME && !part.isCash)
    ).toBe(true);
    expect(MODE).toBe('tournament');
    expect(p.splits).toEqual([]);
    expect(p.sinceMs).toBe(SINCE);
    expect(p.untilMs).toBe(UNTIL);
  });

  it('the cutover instant is required, and the window must run forwards', () => {
    expect(() => certificationPlan({ sinceMs: Number.NaN }, UNTIL)).toThrow(/--since/);
    expect(() => certificationPlan({ sinceMs: UNTIL, untilMs: SINCE }, UNTIL)).toThrow(/earlier/);
  });

  it(`the bar is ${MIN_N} decisions and may be raised, never lowered`, () => {
    expect(MIN_DECISIONS).toBe(MIN_N);
    expect(checkMinDecisions(undefined)).toBe(MIN_N);
    expect(checkMinDecisions('80')).toBe(80);
    expect(() => checkMinDecisions('49')).toThrow(/never lower/);
    expect(() => checkMinDecisions('5.5')).toThrow(/whole number/);
  });

  it('CERTIFIED when every heads-up decisive street has its decisions and nothing carries a realised cost', () => {
    const result = certifyRaw(rawDoc(streets({})), plan());
    expect(result.verdict).toBe('CERTIFIED');
    expect(result.counts.map((c: { n: number }) => c.n)).toEqual([400, 400, 400]);
    expect(VERDICT_EXIT[result.verdict]).toBe(0);
  });

  it('INCONCLUSIVE, never a guess, when a decisive street is short; it names each count and the shortfall', () => {
    const result = certifyRaw(rawDoc(streets({ flop: 93, turn: 47, river: 18 })), plan(), {
      windowOpen: true,
    });
    expect(result.verdict).toBe('INCONCLUSIVE');
    expect(result.counts).toEqual([
      { street: 'flop', n: 93, needed: 50, short: 0 },
      { street: 'turn', n: 47, needed: 50, short: 3 },
      { street: 'river', n: 18, needed: 50, short: 32 },
    ]);
    expect(result.reason).toContain('turn 47/50 (needs 3 more), river 18/50 (needs 32 more)');
    expect(result.reason).toContain('run the same command again later');
    expect(formatCertification(result)).toContain('VERDICT: INCONCLUSIVE');
    expect(VERDICT_EXIT[result.verdict]).toBe(2);
  });

  it('a raised bar turns a sample that passes 50 into INCONCLUSIVE', () => {
    const result = certifyRaw(rawDoc(streets({})), plan(), { minDecisions: 500 });
    expect(result.verdict).toBe('INCONCLUSIVE');
    expect(result.counts.every((c: { short: number }) => c.short === 100)).toBe(true);
  });

  it('NOT CERTIFIED when bettors bluff into an over-fold (a realised cost), even with a full sample', () => {
    const cells = [
      fold({ st: 'flop' }),
      fold({ st: 'turn' }),
      fold({ st: 'river', fold: 0.53, th: 0.37, shown: 100, air: 0.6, bal: 0.25 }),
    ];
    const result = certifyRaw(rawDoc(cells), plan());
    expect(result.verdict).toBe('NOT CERTIFIED');
    expect(VERDICT_EXIT[result.verdict]).toBe(1);
  });

  describe('CLI', () => {
    const io = () => {
      const out: string[] = [];
      const err: string[] = [];
      return {
        out,
        err,
        deps: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) },
      };
    };
    const window = ['--since', '2026-12-17T01:00:00Z', '--until', '2026-12-17T22:15:00Z'];

    it('exits with the verdict from a saved document, and refuses bad arguments as usage', () => {
      const dir = mkdtempSync(join(tmpdir(), 'plo5-cert-'));
      try {
        const short = join(dir, 'short.json');
        writeFileSync(short, JSON.stringify(rawDoc(streets({ river: 18 }))));
        const full = join(dir, 'full.json');
        writeFileSync(full, JSON.stringify(rawDoc(streets({}))));
        const a = io();
        expect(runCli([...window, '--from-json', short], a.deps)).toBe(2);
        expect(a.out.join('\n')).toContain('heads-up river: 18 (short 32)');
        expect(runCli([...window, '--from-json', full, '--json'], io().deps)).toBe(0);
        expect(runCli(['--until', '2026-12-17T22:15:00Z', '--from-json', full], io().deps)).toBe(
          EXIT_USAGE
        );
        expect(runCli([...window, '--min-decisions', '20', '--from-json', full], io().deps)).toBe(
          EXIT_USAGE
        );
        expect(runCli([...window, '--from-json', join(dir, 'missing.json')], io().deps)).toBe(
          EXIT_FAILED
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('queries read-only through the exploit report reader: plan first, then the PLO5 tournament cells', () => {
      const doc = rawDoc(streets({}));
      const seen: string[] = [];
      const a = io();
      const code = runCli(window, {
        ...a.deps,
        log: () => {},
        query: (sql: string) => {
          seen.push(sql);
          return seen.length === 1 ? doc.plan : doc.parts[0].row;
        },
      } as never);
      expect(code).toBe(0);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toContain("'plo5'");
      expect(seen[1]).toContain('tournament_id IS NOT NULL');
      expect(a.out.join('\n')).toContain('VERDICT: CERTIFIED');
    });

    it('--sql prints the queries without running them', () => {
      const a = io();
      let ran = false;
      expect(
        runCli([...window, '--sql'], { ...a.deps, query: () => ((ran = true), {}) } as never)
      ).toBe(0);
      expect(ran).toBe(false);
      expect(a.out.join('\n')).toContain("lower(coalesce(h.game_variant, 'nlh')) = 'plo5'");
    });
  });
});

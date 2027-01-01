// tests/unit/horseGradeBarsCheck.test.ts
// THE CHECK OF A BARS FILE BEFORE IT IS HASHED (scripts/ops/horse-grade-bars-check-lib.mjs, 2026-12-24). bbcall24's
// bars fixed a one-day window and stated no power for the value bar that then failed a right price (#14225 wrote the
// arithmetic as a tool). These hold that a bars file carries that arithmetic and that the check recomputes it: the
// measured case is flagged at one day and clean at three, the template is clean, and nothing unreadable is "clean".
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BARS_POWER_FLOOR,
  checkBarsFile,
  parseBarsFile,
} from '../../scripts/ops/horse-grade-bars-check-lib.mjs';
import { runBarsCheck } from '../../scripts/ops/horse-grade-bars-check.mjs';
import { runBarPower } from '../../scripts/ops/horse-grade-bar-power.mjs';

const ROOT = resolve(__dirname, '..', '..');
const file = ({
  days = 3,
  b5 = '- Power: bar B5; effect 0.70; se-per-day 0.24; days 3; k 2; chance 0.999; from succ27/b/an3.txt (Dec 16 to Dec 22, 19,014 calls)',
  extra = '',
  minimum = '- Minimum: really played calls at the node 7500; one day gave 2,883',
  hidable = '- Hidable: bar B5; hide 0.2; from the played calls of Dec 16 to Dec 22; checked by scripts/ops/horse-hidable-bias.py on a MET',
} = {}) =>
  [
    '# BARS: an option',
    '## Window',
    `- Window: days ${days}; the weakest value bar`,
    minimum,
    '## Bars',
    '- Bar B0 (identity): flag off, 0 differences',
    '- Bar B5 (value): realised mean - 2 SE > 0',
    '- Bar B9 (count): at least 70% of changes are calls or raises',
    '## Power',
    b5,
    extra,
    hidable,
    '',
  ].join('\n');
const codes = (text: string) => checkBarsFile(text).flags.map((f: { code: string }) => f.code);

describe('a bars file states the power of its value bars', () => {
  it('the floor is 90% and the template in docs is clean', () => {
    expect(BARS_POWER_FLOOR).toBe(0.9);
    const template = readFileSync(resolve(ROOT, 'docs/ops/horse-grade-bars-template.md'), 'utf8');
    const r = checkBarsFile(template);
    expect(r.flags).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.valueBars).toEqual(['B3a', 'B5']);
    expect(r.statements).toHaveLength(2);
    // the tool's lines pasted in the template are what the tool prints
    for (const args of [
      ['--bar', 'B5', '--effect', '0.70', '--se-per-day', '0.24', '--days', '3', '--floor', '0.9'],
      ['--bar', 'B5', '--effect', '0.70', '--se-per-day', '0.24', '--days', '1', '--floor', '0.9'],
      ['--bar', 'B3a', '--effect', '0.88', '--se-per-day', '0.05', '--days', '3', '--floor', '0.9'],
    ]) {
      let out = '';
      runBarPower(args, (s: string) => (out += s));
      expect(template).toContain(out.trim());
    }
  });

  it('the measured case: the one-day window that failed a right price is flagged, three days are clean', () => {
    expect(checkBarsFile(file()).ok).toBe(true);
    const oneDay = checkBarsFile(
      file({
        days: 1,
        b5: '- Power: bar B5; effect 0.70; se-per-day 0.24; days 1; k 2; chance 0.820; from succ27/b/an3.txt (Dec 16 to Dec 22)',
      })
    );
    expect(oneDay.ok).toBe(false);
    expect(oneDay.flags).toHaveLength(1);
    expect(oneDay.flags[0]).toMatchObject({ code: 'UNDER_POWERED', bar: 'B5' });
    expect(oneDay.flags[0].reason).toContain(
      'chance 0.820 at 1 day(s), under 0.9: 2 days are needed'
    );
    expect(oneDay.flags[0].reason).toContain('never loosen the bar');
    // a smaller true effect needs a longer window, and the check says how long
    const small = checkBarsFile(
      file({
        b5: '- Power: bar B5; effect 0.45; se-per-day 0.24; days 3; k 2; chance 0.894; from succ27/b/an3.txt (one band)',
      })
    );
    expect(small.flags.map((f: { code: string }) => f.code)).toEqual(['UNDER_POWERED']);
    expect(small.flags[0].reason).toContain('4 days are needed');
  });

  it('a value bar with no power, a chance that is not the arithmetic, another window, no source: each is flagged', () => {
    expect(codes(file({ b5: '' }))).toEqual(['NO_POWER_STATED']);
    expect(
      codes(file({ b5: file().split('\n')[9]!.replace('chance 0.999', 'chance 0.95') }))
    ).toEqual(['CHANCE_NOT_THE_ARITHMETIC']);
    expect(codes(file({ b5: file().split('\n')[9]!.replace('chance 0.999; ', '') }))).toEqual([
      'CHANCE_NOT_STATED',
    ]);
    expect(codes(file({ days: 5 }))).toEqual(['POWER_ON_ANOTHER_WINDOW']);
    expect(
      codes(
        file({ b5: '- Power: bar B5; effect 0.70; se-per-day 0.24; days 3; k 2; chance 0.999' })
      )
    ).toEqual(['NO_SOURCE']);
    expect(
      codes(
        file({
          b5: '- Power: bar B5; effect high; se-per-day 0.24; days 3; chance 0.999; from somewhere long enough',
        })
      )
    ).toEqual(['MALFORMED_LINE']);
    expect(codes(file({ minimum: '' }))).toEqual(['NO_MINIMUM']);
    expect(
      codes(
        file({
          extra:
            '- Power: bar B77; effect 1; se-per-day 0.1; days 3; k 2; chance 1.000; from a run that is named here',
        })
      )
    ).toEqual(['POWER_FOR_NO_BAR']);
    expect(codes(file({ extra: '- Bar B8 (sometimes): x' }))).toEqual(['MALFORMED_LINE']);
    // a threshold moves the effect the arithmetic reads
    const t = checkBarsFile(
      file({
        b5: '- Power: bar B5; effect 0.70; se-per-day 0.24; days 3; k 2; threshold 0.25; chance 0.894; from the same seven days as above',
      })
    );
    expect(t.flags.map((f: { code: string }) => f.code)).toEqual(['UNDER_POWERED']);
  });

  it('a value bar states what its instrument can hide, names the check run on a MET, and plans on more than that', () => {
    expect(codes(file({ hidable: '' }))).toEqual(['NO_HIDABLE_STATED']);
    expect(codes(file({ hidable: '- Hidable: bar B5; hide 0.2' }))).toEqual(['NO_HIDABLE_STATED']);
    expect(
      codes(file({ hidable: '- Hidable: bar B5; hide 0.2; from the played calls of a week' }))
    ).toEqual(['HIDABLE_NOT_CHECKED']);
    // the re-raise grade of 2026-12-25: 17.8 bb could hide between two estimated preflop lines
    const r = checkBarsFile(
      file({
        hidable:
          '- Hidable: bar B5; hide 17.8; from 504 raises and 582 calls really played; checked by scripts/ops/horse-hidable-bias.py on a MET',
      })
    );
    expect(r.flags.map((f: { code: string }) => f.code)).toEqual(['EFFECT_CAN_BE_HIDDEN']);
    expect(r.flags[0].reason).toContain('watch-only at most');
  });

  it('the older free form is read by its bar ids: the bars file of the failed grade is flagged on B5', () => {
    const old = [
      '# BARS: big blind call',
      'Window: the hands of one Chicago day.',
      'B3 (a) the changed decisions: mean - 2 SE > 0 in both halves.',
      'B4 centre: |realised minus priced| <= 2 SE. Power: detects a 0.2 shift 9 times in 10.',
      'B5 the really played calls weighted to the added ones: realised - 2 SE > 0.',
      'B9 not passive: at least 70%.',
    ].join('\n');
    const p = parseBarsFile(old);
    expect(p.freeFormValueBars).toEqual(['B3', 'B4', 'B5']);
    const r = checkBarsFile(old);
    expect(r.unreadable).toBe(false);
    expect(
      r.flags
        .filter((f: { code: string }) => f.code === 'NO_POWER_STATED')
        .map((f: { bar: string }) => f.bar)
    ).toEqual(['B3', 'B4', 'B5']);
    expect(r.flags.map((f: { code: string }) => f.code)).toContain('NO_WINDOW');
  });

  it('what cannot be read is not clean: exit 2, and the command has three exits', () => {
    expect(checkBarsFile('just some words')).toMatchObject({ ok: false, unreadable: true });
    expect(checkBarsFile('')).toMatchObject({ ok: false, unreadable: true });
    const run = (argv: string[], text?: string) => {
      let out = '';
      const code = runBarsCheck(argv, {
        read: () => {
          if (text === undefined) throw new Error('ENOENT');
          return text;
        },
        write: (s: string) => (out += s),
      });
      return { code, out };
    };
    expect(run(['BARS.md'], file())).toMatchObject({ code: 0 });
    expect(run(['BARS.md'], file()).out).toContain('VERDICT: CLEAN');
    const flagged = run(['BARS.md'], file({ b5: '' }));
    expect(flagged.code).toBe(1);
    expect(flagged.out).toContain('FLAG   [NO_POWER_STATED]');
    expect(flagged.out).toContain('fix before hashing');
    expect(run(['BARS.md'], 'words').code).toBe(2);
    expect(run(['BARS.md'], 'words').out).toContain('NOT CHECKED');
    expect(run(['BARS.md']).code).toBe(2);
    expect(run([]).code).toBe(2);
    expect(run(['BARS.md', '--strict'], file()).code).toBe(2);
    expect(run(['a.md', 'b.md'], file()).code).toBe(2);
    expect(run(['BARS.md', '--floor', '2'], file()).code).toBe(2);
    // a stricter floor is the caller's to ask for
    expect(run(['BARS.md', '--floor', '0.9995'], file()).code).toBe(1);
  });
});

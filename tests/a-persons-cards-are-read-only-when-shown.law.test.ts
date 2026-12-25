/**
 * LAW: A PERSON'S CARDS ARE READ ONLY WHEN HE SHOWED THEM (2026-12-22, PLO lead-24 worker muckaudit24).
 *
 * ca_hand_facts keeps the hole cards and hand class of everyone who put chips in, shown or not, and its
 * went_to_showdown is true for everyone who had not folded when the hand ended, a mucked loser included (1,509 rows
 * of 98 people from Nov 1 to Dec 22, all in cash games). A Horse strategy, table or audit never uses such cards.
 *
 *   1. Every source that reads cards out of ca_hand_facts is named below with how it stays inside the rule. A new
 *      reader fails here until it is added, and an entry whose source no longer reads them fails too.
 *   2. `horse-own`: the read is joined to a Horse (profiles.is_horse, or a decision of origin horse_policy).
 *      `shown`: the read carries the one condition, scripts/ops/shown-cards-condition.sql, written out or through
 *      shownCardsSql. `net-only`: the source names both, but takes no card out of ca_hand_facts.
 *   3. went_to_showdown is never the reason a person's cards are read.
 *   4. One recorded exception, by the owner's authorization quoted in its header: the daily decision grade. Its
 *      output is a report for people. No fit, engine, option, switch or job source may import it or read its report.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shownCardsSql } from '../scripts/ops/shown-cards.mjs';
import { buildFoldPriceSql } from '../scripts/ops/horse-exploit-fold-price.mjs';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

const HORSE_OWN = [
  'scripts/horse-measure/horse-rfi-live.py',
  'scripts/horse-measure/sql/complaint-extract.sql',
  'scripts/horse-measure/sql/deep-preflop-premiums.sql',
  'scripts/horse-measure/sql/deep-raise-continues.sql',
  'scripts/horse-measure/sql/omaha-boat-raised.sql',
  'scripts/horse-measure/sql/omaha-calls.sql',
  'scripts/horse-measure/sql/omaha-river-raises.sql',
  'scripts/horse-measure/sql/omaha-river-reraise-calls.sql',
  'scripts/horse-measure/sql/omaha-river-reraise-opportunities.sql',
  'scripts/horse-measure/sql/river-bluff-spots.sql',
  'scripts/horse-measure/sql/v31-human-replay-hands.sql',
  'scripts/horse-measure/sql/v79-cells.sql',
  'scripts/ops/horse-human-study.py',
  'scripts/ops/horse-option-guard-replay.sh',
  'scripts/ops/horse-option-guard-v2-lib.mjs',
  'scripts/ops/horse-shown-hands-bias.py',
  'server/scripts/holdem-cash-horse-cards/horse-cards-pull.sql',
  'server/scripts/holdem-tournament-cold-call-behind-fit/first-in-all-in-export.sql',
  'server/scripts/holdem-tournament-reraised-opener-fit/reraise-all-in-export.sql',
  'server/scripts/holdem-tournament-big-blind-call-fit/big-blind-call-export.sql',
  'server/scripts/holdem-first-in-short-stack-fit/first-in-export.sql',
  'server/scripts/holdem-tournament-short-stack-reshove-fit/reshove-over-calls-export.sql',
];
const SHOWN = [
  'server/scripts/holdem-closing-raise-fit/pull.sql',
  'scripts/ops/horse-exploit-fold-price.mjs',
  // a Horse's own class on every hand; a person's through the one condition
  'server/scripts/holdem-all-in-or-fold-ranges-fit/all-in-or-fold-ranges-export.sql',
  'server/scripts/holdem-tournament-opener-reraise-fit/opener-reraise-export.sql',
  'server/scripts/holdem-tournament-rejam-range-fit/rejam-range-export.sql',
];
/** Names both words, reads no card out of ca_hand_facts. */
const NET_ONLY = [
  'scripts/ops/horse-audit-own-cards.mjs',
  'scripts/ops/horse-exploit-report-lib.mjs',
  // the measured-table pulls: chips put in and returned out of the facts row; cards only through horseOwnCardsSql
  'scripts/ops/horse-measured-table-pull.mjs',
  'scripts/ops/horse-regime-and-tell-report-lib.mjs',
  'server/scripts/holdem-river-chop-and-raise-fit/fit.py',
];
/** Source -> the words of its header that record the authorization, and the only sources that may name it. */
const OWNER_AUTHORIZED = 'server/src/benchmark/HorseDailyDecisionGrade.ts';
const AUTHORIZATION = [
  'OWNER RULE (2026-11-13 23:42 Chicago)',
  'AUTHORIZATION FOR G1 (2026-12-05)',
  'It covers this use only.',
  'any live Horse decision (this is offline',
];
const GRADE_CLI = 'server/scripts/horse-daily-decision-grade.ts';
const MAY_NAME_THE_GRADE = [
  GRADE_CLI,
  OWNER_AUTHORIZED,
  'server/src/benchmark/HorseDailyDecisionGradePooled.ts',
];
/** The engine's writer and its types; no reader of ca_hand_facts cards. */
const ENGINE = [
  'server/src/engine/HorseLogic.ts',
  'server/src/engine/ServerTableEngineBase.ts',
  'server/src/services/HorseHandReview.ts',
  'server/src/services/supabase/handFacts.ts',
  'server/src/services/supabase/handHistory.ts',
  'server/src/types.ts',
];

const flat = (s: string) => s.replace(/\s+/g, ' ');
/** The condition in any alias: its fixed words, in order. */
const CONDITION =
  /exists ?\(select 1 from jsonb_array_elements\(case when jsonb_typeof\((\w+)\.showdown\) = 'array' then \1\.showdown else '\[\]'::jsonb end\) sd where sd->>'user_id' = [\w.]+::text and sd->>'mucked' = 'false'\)/;
const IS_HORSE = /is_horse|origin'? ?= ?'horse_policy'|WHERE k\.horse/;
/** SQL takes a card column out of the facts row. */
const FACT_CARD = /\bf\w*\.(hole_cards|hand_class)\b/;

describe("a person's cards are read only when he showed them", () => {
  it('every source that names the facts table and a card column is listed, and only those', () => {
    // git grep reads the tree once, in threads; only the few files it names are opened here.
    const files = execFileSync(
      'git',
      [
        'grep',
        '-l',
        'ca_hand_facts',
        '--',
        'scripts/ops',
        'scripts/horse-measure',
        'server/scripts',
        'server/src',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }
    )
      .split('\n')
      .filter((f) => /\.(mjs|js|cjs|py|ts|mts|sql|sh|template)$/.test(f))
      .filter((f) => !/\.test\.|\.test-support\./.test(f))
      .filter((f) => /hole_cards|hand_class/.test(read(f)));
    expect(files.sort()).toEqual(
      [...HORSE_OWN, ...SHOWN, ...NET_ONLY, ...ENGINE, OWNER_AUTHORIZED].sort()
    );
  }, 180_000);

  it.each(HORSE_OWN)('%s reads Horse cards only', (f) => {
    expect(read(f)).toMatch(IS_HORSE);
  });

  it.each(SHOWN)("%s reads a person's cards through the one condition", (f) => {
    const t = flat(read(f));
    if (f.endsWith('.sql')) expect(t).toMatch(CONDITION);
    else expect(t).toContain("${shownCardsSql('h', 'f.user_id')}");
  });

  it.each(NET_ONLY)('%s takes no card out of the facts table', (f) => {
    expect(read(f)).not.toMatch(FACT_CARD);
  });

  it('the condition is one text, and says mucked = false, never went_to_showdown', () => {
    const sql = shownCardsSql('h', 'f.user_id');
    expect(flat(sql)).toMatch(CONDITION);
    expect(sql).not.toMatch(/went_to_showdown|__/);
    expect(() => shownCardsSql('h; --', 'f.user_id')).toThrow();
    const price = flat(
      buildFoldPriceSql({ personKey: 'abc1234567', game: 'nlh', fromMs: 0, toMs: 86400e3 })
    );
    expect(price).toMatch(new RegExp(`f\\.user_id = hv\\.pid::uuid AND ${CONDITION.source}`));
  });

  it('went_to_showdown never decides that cards are read', () => {
    for (const f of [...HORSE_OWN, ...SHOWN]) {
      const t = flat(read(f));
      expect(t, f).not.toMatch(
        /went_to_showdown( is true)? (and|then) [^;]{0,120}(hole_cards|hand_class)/i
      );
      expect(t, f).not.toMatch(
        /(hole_cards|hand_class)[^;]{0,200}(where|and|when|filter \(where) \w*\.?went_to_showdown/i
      );
    }
  });

  it('the real-card grade of a replay prices a person only on shown cards', () => {
    const src = read('server/scripts/audited-node-real-card-grade.py');
    expect(src).not.toMatch(/get\('facts'\)|\['facts'\]/);
  });

  it('the one exception carries the owner authorization it rests on', () => {
    const src = flat(read(OWNER_AUTHORIZED).replace(/\n \* ?/g, ' '));
    for (const words of AUTHORIZATION) expect(src).toContain(words);
  });

  it('nothing but its own report reads the authorized exception: no fit, engine, option, switch or job', () => {
    const naming = execFileSync(
      'git',
      [
        'grep',
        '-lE',
        'HorseDailyDecisionGrade|horse-daily-decision-grade',
        '--',
        'server/src',
        'server/scripts',
        'scripts',
        '.github',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }
    )
      .split('\n')
      .filter(Boolean)
      .filter((f) => !/\.test\.ts$|measuredTestDurations\.json$/.test(f));
    expect(naming.sort()).toEqual([...MAY_NAME_THE_GRADE].sort());
    // The command writes the report files the caller names (markdown and JSON) and nothing else.
    const cli = read(GRADE_CLI);
    expect(cli.match(/writeFileSync\(/g)).toHaveLength(2);
    expect(cli).toMatch(/writeFileSync\(out, markdown\)/);
    expect(cli).toMatch(/writeFileSync\(out\.replace\(/);
    expect(cli).not.toMatch(/\.(insert|upsert|update|delete|rpc)\(/);
  }, 180_000);
});

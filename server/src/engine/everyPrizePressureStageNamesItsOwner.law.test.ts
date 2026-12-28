/**
 * LAW (PLO lead-28 worker nashfin28, 2026-12-27): EVERY TOURNAMENT STAGE WITH PRIZE PRESSURE NAMES ITS OWNER.
 *
 * WHY. The owner asked on 2026-12-27 for Horses to protect their stack near the money. The fix for that was built on
 * 2026-11-15 (nashPushFoldIcm) and had sat off for six weeks: held off-only by a hold nobody owned, tested once,
 * failed on one bar that nobody repaired. Nothing in the repository said that near the bubble, in the money and at
 * the final table the push/fold nodes had NO live owner for the pay jump: an option that is off looks, in every
 * list, like an option that exists (docs/horse-root-causes.d/the-near-the-money-fix-sat-off-because-no-stage-had-a-named-owner.md).
 *
 * THE RULE. docs/horse-tournament-prize-pressure-owners.json holds one cell per stage (the owner's band, the tested
 * band near the money, in the money, the final table) x decision (the call of a lone first-in all in, the first-in
 * shove) x kind of event (plain, fixed bounty, progressive knockout, mystery knockout, satellite). Each cell names
 * the registered options that price the pay jump there, or says in words why it is uncovered. The law:
 *  1. the grid is whole: every stage x decision x event exactly once, nothing else;
 *  2. an owner is a registered option that HorseLogic.ts really reads, named once per cell;
 *  3. a cell has an owner or a reason it is uncovered (a sentence), never neither, never both;
 *  4. liveByReleaseDefault is what the option switch registry says: true only where an owner is ON by release
 *     default. A cell whose owners are all default OFF is a cell with candidates and NO owner playing by default,
 *     and the file must say so. An owner going live, or losing its place, changes this and fails here until the file
 *     is brought up to date: it cannot pass unseen;
 *  5. it catches each fault it exists for (synthetic files through the same reader).
 * The LIVE switch rows are not in the repository; the lane's nightly line reads them (nashon28/watch.sh night).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';

const STAGES = ['owner_band', 'near_money', 'in_money', 'final_table'] as const;
const DECISIONS = ['call_of_a_lone_first_in_all_in', 'first_in_shove'] as const;
const EVENTS = [
  'plain',
  'fixed_bounty',
  'progressive_knockout',
  'mystery_knockout',
  'satellite',
] as const;
const MIN_REASON = 40;

interface Cell {
  stage: string;
  decision: string;
  event: string;
  owners: string[];
  uncovered?: string;
  note?: string;
  liveByReleaseDefault: boolean;
}
interface Census {
  version: number;
  stages: string[];
  decisions: string[];
  events: string[];
  cells: Cell[];
}
type Registry = readonly { readonly name: string; readonly releaseDefault: string }[];

const FILE = fileURLToPath(
  new URL('../../../docs/horse-tournament-prize-pressure-owners.json', import.meta.url)
);
const LOGIC = readFileSync(fileURLToPath(new URL('./HorseLogic.ts', import.meta.url)), 'utf8');
const CENSUS = JSON.parse(readFileSync(FILE, 'utf8')) as Census;

/** Every fault of a census against a registry and the decision source. Pure. */
function censusOffenders(census: Census, registry: Registry, logic: string): string[] {
  const out: string[] = [];
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((x, i) => x === b[i]);
  if (!same(census.stages ?? [], STAGES)) out.push('stages are not the four stages of the law');
  if (!same(census.decisions ?? [], DECISIONS)) out.push('decisions are not the two of the law');
  if (!same(census.events ?? [], EVENTS)) out.push('events are not the five kinds of the law');
  const byName = new Map(registry.map((e) => [e.name, e]));
  const seen = new Map<string, number>();
  for (const c of census.cells ?? []) {
    const id = `${c.stage}/${c.decision}/${c.event}`;
    seen.set(id, (seen.get(id) ?? 0) + 1);
    const owners = Array.isArray(c.owners) ? c.owners : [];
    if (new Set(owners).size !== owners.length) out.push(`${id}: an owner is named twice`);
    for (const o of owners) {
      if (!byName.has(o)) out.push(`${id}: owner ${o} is not a registered option`);
      else if (!new RegExp(`\\b${o}\\b`).test(logic))
        out.push(`${id}: owner ${o} is not read by HorseLogic.ts`);
    }
    const reason = typeof c.uncovered === 'string' ? c.uncovered.trim() : '';
    if (owners.length === 0 && reason.length < MIN_REASON)
      out.push(
        `${id}: no owner and no reason it is uncovered (a sentence of ${MIN_REASON} or more)`
      );
    if (owners.length > 0 && c.uncovered !== undefined)
      out.push(`${id}: has owners and says it is uncovered`);
    const live = owners.some((o) => byName.get(o)?.releaseDefault === 'on');
    if (c.liveByReleaseDefault !== live)
      out.push(
        `${id}: liveByReleaseDefault says ${String(c.liveByReleaseDefault)}, the registry says ${String(live)} (${
          live ? 'an owner is ON by release default' : 'no owner is ON by release default'
        })`
      );
  }
  for (const stage of STAGES)
    for (const decision of DECISIONS)
      for (const event of EVENTS) {
        const id = `${stage}/${decision}/${event}`;
        const n = seen.get(id) ?? 0;
        if (n !== 1) out.push(`${id}: ${n === 0 ? 'no cell' : `${n} cells`}`);
        seen.delete(id);
      }
  for (const id of seen.keys()) out.push(`${id}: not a cell of the grid`);
  return out.sort();
}

describe('LAW: every tournament stage with prize pressure names its owner for calls and for shoves', () => {
  it('the census on disk is whole and true against the registry and the decision source', () => {
    expect(censusOffenders(CENSUS, OPTION_SWITCH_REGISTRY, LOGIC)).toEqual([]);
    expect(CENSUS.cells).toHaveLength(STAGES.length * DECISIONS.length * EVENTS.length);
  });

  it('the stages the owner asked about are stated, with what plays there by default (read this line)', () => {
    const lines = CENSUS.cells
      .filter((c) => c.event === 'plain')
      .map(
        (c) =>
          `${c.stage} / ${c.decision}: ${
            c.owners.length === 0
              ? 'UNCOVERED'
              : c.liveByReleaseDefault
                ? 'an owner plays by default'
                : `${c.owners.length} candidates, none on by default`
          }`
      );
    console.log(`prize-pressure owners, plain events:\n  ${lines.join('\n  ')}`);
    expect(lines).toHaveLength(STAGES.length * DECISIONS.length);
  });

  describe('it fails on each fault it exists to catch', () => {
    const registry: Registry = [
      { name: 'offOption', releaseDefault: 'off' },
      { name: 'onOption', releaseDefault: 'on' },
      { name: 'unreadOption', releaseDefault: 'off' },
    ];
    const logic = 'if (opts.offOption === true) {} if (opts.onOption !== false) {}';
    const whole = (patch: (cells: Cell[]) => void): Census => {
      const cells: Cell[] = [];
      for (const stage of STAGES)
        for (const decision of DECISIONS)
          for (const event of EVENTS)
            cells.push({
              stage,
              decision,
              event,
              owners: ['offOption'],
              liveByReleaseDefault: false,
            });
      patch(cells);
      return {
        version: 1,
        stages: [...STAGES],
        decisions: [...DECISIONS],
        events: [...EVENTS],
        cells,
      };
    };
    const of = (patch: (cells: Cell[]) => void) => censusOffenders(whole(patch), registry, logic);

    it('a whole synthetic census passes', () => {
      expect(of(() => {})).toEqual([]);
    });
    it('a stage with no cell', () => {
      expect(of((c) => void c.splice(0, 1))).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/plain: no cell',
      ]);
    });
    it('a cell with neither an owner nor a reason', () => {
      expect(
        of((c) => {
          c[0]!.owners = [];
        })
      ).toEqual([
        `owner_band/call_of_a_lone_first_in_all_in/plain: no owner and no reason it is uncovered (a sentence of ${MIN_REASON} or more)`,
      ]);
      expect(
        of((c) => {
          c[0]!.owners = [];
          c[0]!.uncovered = 'todo';
        })
      ).toHaveLength(1);
    });
    it('an owner that is not a registered option, or that the decision code does not read', () => {
      expect(
        of((c) => {
          c[3]!.owners = ['inventedOption'];
        })
      ).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/mystery_knockout: owner inventedOption is not a registered option',
      ]);
      expect(
        of((c) => {
          c[3]!.owners = ['unreadOption'];
        })
      ).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/mystery_knockout: owner unreadOption is not read by HorseLogic.ts',
      ]);
    });
    it('an off candidate written down as playing by default', () => {
      expect(
        of((c) => {
          c[0]!.liveByReleaseDefault = true;
        })
      ).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/plain: liveByReleaseDefault says true, the registry says false (no owner is ON by release default)',
      ]);
    });
    it('an owner that went live while the file still says candidate', () => {
      expect(
        of((c) => {
          c[0]!.owners = ['offOption', 'onOption'];
        })
      ).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/plain: liveByReleaseDefault says false, the registry says true (an owner is ON by release default)',
      ]);
    });
    it('a cell that has owners and says it is uncovered, and a cell outside the grid', () => {
      expect(
        of((c) => {
          c[0]!.uncovered = 'a reason that is long enough to be a sentence of the law';
        })
      ).toEqual([
        'owner_band/call_of_a_lone_first_in_all_in/plain: has owners and says it is uncovered',
      ]);
      expect(
        of((c) => {
          c.push({
            stage: 'early',
            decision: 'first_in_shove',
            event: 'plain',
            owners: ['offOption'],
            liveByReleaseDefault: false,
          });
        })
      ).toEqual(['early/first_in_shove/plain: not a cell of the grid']);
    });
  });
});

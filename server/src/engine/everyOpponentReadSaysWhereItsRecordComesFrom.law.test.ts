/**
 * LAW (readsB2-24, PLO lead-24, 2026-12-20): every opponent read in HorseMind says where its record comes from.
 *
 * Why (docs/horse-root-causes.d/the-preflop-raise-read-ran-on-the-deciding-horses-own-view.md): every read in HorseMind
 * runs inside the deciding Horse's own observer entry (median 6 hands on the opponent) unless it is moved onto a shared
 * record. #13810 moved three reads onto the entry-read floor and preflopRaiseReadsTheFloorRecordWindowed moved the pfr
 * rate; nothing listed which of the other reads stay on the six-hand view or why, so the preflop raise read stayed there
 * with no recorded reason, and any read added later would silently read the six-hand view again.
 *
 * How: the law enumerates FROM SOURCE every opponent read in HorseMind.ts: inside each static method that reads an
 * opponent's entry row (this.readStats / this.stats.get / this.scoped.get), every read of an OpponentStats counter
 * (`receiver.counter`, the counters parsed from the OpponentStats interface) and every call of a shared-record helper.
 * Each read must be (a) a call of a shared-record helper whose body consults the floor windows under a declared option,
 * (b) listed in opponentReadSources.json as shared (its method consults the floor windows, or it is the fallback of one
 * that does), shared-persisted (its method reads the persisted floor-wide profile), population or current-hand (checked
 * in the method's body), or own-measured with a measured reason recorded verbatim in the root-cause doc, or (c) one of
 * the reads that existed unmeasured on 2026-12-20 (FROZEN_UNMEASURED below, which may only shrink). Anything else fails,
 * and so does a listed read that no longer exists (the list stays exact).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const LEDGER = JSON.parse(readFileSync(join(here, 'opponentReadSources.json'), 'utf8')) as {
  sharedHelpers: Record<string, string>;
  notAReadMethods: Record<string, string>;
  reads: Record<
    string,
    {
      source: 'shared' | 'shared-persisted' | 'own-measured' | 'population' | 'current-hand';
      option?: string;
      fallbackOf?: string;
      via?: string;
      measure?: string;
      result?: string;
      why?: string;
    }
  >;
};

/**
 * The opponent reads that existed on 2026-12-20 with neither a shared record nor a measured reason. This list may only
 * SHRINK (move a read onto a shared record, or measure it and list the reason): never add to it, and never raise
 * FROZEN_COUNT. A new read goes onto a shared record or into opponentReadSources.json with a measured reason.
 */
const FROZEN_UNMEASURED: readonly string[] = [
  'blendDurableRead:this.stats.get().hands',
  'callDownLacksStyleEvidence:sc.hands',
  'legacyExploit:c.aggr',
  'legacyExploit:c.passive',
  'legacyExploit:c.rAggr',
  'legacyExploit:c.rPassive',
  'legacyExploit:cnt.aggr',
  'legacyExploit:cnt.passive',
  'legacyExploit:raw.aggr',
  'legacyExploit:raw.passive',
  'legacyExploit:rec.rAggr',
  'legacyExploit:rec.rPassive',
  'legacyExploit:s.aggr',
  'legacyExploit:s.passive',
  'multiwayRiverPressureRead:this.readStats().riverHu',
  'multiwayRiverRead:this.readStats().riverHu',
  'riverTripleCheckRaiseRead:s.riverTripleCheckRaiseFolds',
  'riverTripleCheckRaiseRead:s.riverTripleCheckRaiseOpps',
  'styleReadUntimed:inFormat.bigBetSD',
  'styleReadUntimed:inFormat.bigBetSDStrong',
  'styleReadUntimed:inFormat.postAggr',
  'styleReadUntimed:inFormat.postPassive',
  'styleReadUntimed:s.bigBetSD',
  'styleReadUntimed:s.bigBetSDStrong',
  'styleReadUntimed:s.ctBets',
  'styleReadUntimed:s.ctProbes',
  'styleReadUntimed:s.postAggr',
  'styleReadUntimed:s.postPassive',
  'styleReadUntimed:s.rAggr',
  'styleReadUntimed:s.rPassive',
  'snapBetValueTendency:s.snapBetSD',
  'snapBetValueTendency:s.snapBetSDStrong',
  'tankBetValueTendency:s.tankBetSD',
  'tankBetValueTendency:s.tankBetSDStrong',
  'bigBetValueTendency:s.bigBetSD',
  'bigBetValueTendency:s.bigBetSDStrong',
  'riverCallLightTendency:s.riverCallSD',
  'riverCallLightTendency:s.riverCallSDWeak',
];
/** The size of FROZEN_UNMEASURED on 2026-12-20. Lower it when the list shrinks; never raise it. */
const FROZEN_COUNT = 38;

const FLOOR_MAP = /this\.(entryFloorReads|floorPfrReads)\b/;
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

interface Enumerated {
  /** method name -> its body (comments stripped) */
  methods: Map<string, string>;
  /** `method:receiver.counter` for every counter read in an opponent-read method */
  reads: Set<string>;
  /** `method:helper` for every shared-helper call in an opponent-read method */
  helperCalls: Set<string>;
}

/** Enumerate the opponent reads of a HorseMind source text (exported shape kept local: the law tests itself below). */
function enumerate(
  source: string,
  helpers: readonly string[],
  skip: readonly string[]
): Enumerated {
  const src = stripComments(source);
  const iface = /export interface OpponentStats \{([\s\S]*?)\n\}/.exec(src);
  if (!iface) throw new Error('OpponentStats interface not found');
  const counters = [...iface[1]!.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]!);
  expect(counters.length).toBeGreaterThan(30);
  const heads = [
    ...src.matchAll(
      /^ {2}(?:private |public |protected )?static (?:async )?(?:get )?(\w+)\s*[(<]/gm
    ),
  ].map((m) => ({ at: m.index!, name: m[1]! }));
  const methods = new Map<string, string>();
  heads.forEach((h, i) => {
    const body = src.slice(h.at, i + 1 < heads.length ? heads[i + 1]!.at : src.length);
    methods.set(h.name, (methods.get(h.name) ?? '') + body);
  });
  const alt = counters.join('|');
  const chained = new RegExp(
    `([A-Za-z_$][\\w$]*(?:\\??\\.[A-Za-z_$][\\w$]*)*)\\??\\.(${alt})\\b`,
    'g'
  );
  const direct = new RegExp(
    `this\\.(stats\\.get|scoped\\.get|readStats)\\([^()]*\\)\\??\\.(${alt})\\b`,
    'g'
  );
  const reads = new Set<string>();
  const helperCalls = new Set<string>();
  for (const [name, body] of methods) {
    if (!/this\.(readStats|stats\.get|scoped\.get)\(/.test(body)) continue;
    if (skip.includes(name)) continue;
    for (const m of body.matchAll(chained)) {
      const rc = m[1]!.replace(/\?/g, '');
      if (rc === 'this' || rc.startsWith('this.')) continue;
      reads.add(`${name}:${rc}.${m[2]}`);
    }
    for (const m of body.matchAll(direct)) reads.add(`${name}:this.${m[1]}().${m[2]}`);
    for (const h of helpers)
      if (new RegExp(`this\\.${h}\\(`).test(body)) helperCalls.add(`${name}:${h}`);
  }
  return { methods, reads, helperCalls };
}

const SOURCE = readFileSync(join(here, 'HorseMind.ts'), 'utf8');
const HELPERS = Object.keys(LEDGER.sharedHelpers);
const SKIP = Object.keys(LEDGER.notAReadMethods);
const unclassified = (e: Enumerated): string[] =>
  [...e.reads].filter((k) => !LEDGER.reads[k] && !FROZEN_UNMEASURED.includes(k)).sort();

describe('every opponent read in HorseMind says where its record comes from', () => {
  const E = enumerate(SOURCE, HELPERS, SKIP);

  it('the enumeration finds the reads (not vacuous): the moved reads, the measured reads and the frozen reads', () => {
    expect(E.reads.size).toBeGreaterThan(60);
    expect(E.helperCalls).toContain('bandFor:pfrRateOf');
    expect(E.helperCalls).toContain('isLagBully:pfrRateOf');
    expect(E.helperCalls).toContain('bandFor:vpipRateOf');
    expect(E.helperCalls).toContain('legacyExploit:foldVsAggressionRate');
    expect(E.reads).toContain('legacyExploit:s.postAggr');
  });

  it('every read is shared, persisted, measured, not a record, or frozen-unmeasured (a NEW read with none of these fails)', () => {
    expect(unclassified(E)).toEqual([]);
  });

  it('the lists are exact: no listed read or frozen read is missing from the source; the frozen list only shrinks', () => {
    expect(Object.keys(LEDGER.reads).filter((k) => !E.reads.has(k))).toEqual([]);
    expect(FROZEN_UNMEASURED.filter((k) => !E.reads.has(k))).toEqual([]);
    expect(new Set(FROZEN_UNMEASURED).size).toBe(FROZEN_UNMEASURED.length);
    expect(FROZEN_UNMEASURED.length).toBeLessThanOrEqual(FROZEN_COUNT);
    expect(FROZEN_COUNT).toBeLessThanOrEqual(38);
    for (const k of FROZEN_UNMEASURED) expect(LEDGER.reads[k]).toBeUndefined();
    for (const m of SKIP) expect(E.methods.has(m)).toBe(true);
  });

  it('a shared-record helper consults the floor windows and names a declared option', () => {
    for (const [h, option] of Object.entries(LEDGER.sharedHelpers)) {
      expect(E.methods.get(h), h).toMatch(FLOOR_MAP);
      expect(
        existsSync(join(here, 'horseOptions', 'declared', `${option}.json`)) ||
          readFileSync(join(here, 'HorseOptionSwitch.ts'), 'utf8').includes(`'${option}'`),
        option
      ).toBe(true);
    }
  });

  it('each listed read holds what it claims, checked in its own method', () => {
    const root = readFileSync(
      join(
        repo,
        'docs',
        'horse-root-causes.d',
        'the-preflop-raise-read-ran-on-the-deciding-horses-own-view.md'
      ),
      'utf8'
    );
    for (const [key, r] of Object.entries(LEDGER.reads)) {
      const method = key.split(':')[0]!;
      const body = E.methods.get(method)!;
      if (r.source === 'shared') {
        expect(r.option, key).toBeTruthy();
        if (r.fallbackOf) {
          const parent = E.methods.get(r.fallbackOf)!;
          expect(parent, key).toMatch(FLOOR_MAP);
          expect(parent, key).toContain(`this.${method}(`);
        } else expect(body, key).toMatch(FLOOR_MAP);
      } else if (r.source === 'own-measured') {
        expect(r.measure, key).toBeTruthy();
        expect(existsSync(join(repo, r.measure!)), key).toBe(true);
        expect(r.result, key).toMatch(/^MEASURED /);
        expect(root, key).toContain(`- ${r.result}`);
      } else {
        expect(r.via, key).toBeTruthy();
        expect(body, key).toContain(r.via!);
        expect(r.why, key).toBeTruthy();
      }
    }
  });

  it('the law catches a new read: a method added to HorseMind that reads a counter of the entry row fails it', () => {
    const added = SOURCE.replace(
      /\n}\s*$/,
      `\n  static newLooseRead(userId: string): number {\n    const s = this.readStats(userId);\n    return s ? s.vpip / s.hands : 0;\n  }\n}\n`
    );
    expect(unclassified(enumerate(added, HELPERS, SKIP))).toEqual([
      'newLooseRead:s.hands',
      'newLooseRead:s.vpip',
    ]);
    // and a read through the row accessor directly
    const direct = SOURCE.replace(
      /\n}\s*$/,
      `\n  static newDirectRead(userId: string): number {\n    return this.stats.get(userId)?.pfr ?? 0;\n  }\n}\n`
    );
    expect(unclassified(enumerate(direct, HELPERS, SKIP))).toEqual([
      'newDirectRead:this.stats.get().pfr',
    ]);
  });
});

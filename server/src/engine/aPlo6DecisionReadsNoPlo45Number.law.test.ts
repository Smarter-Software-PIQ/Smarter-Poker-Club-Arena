/**
 * LAW: NO NUMBER MEASURED ON PLO4 / PLO5 HANDS REACHES A PLO6 DECISION, BY ANY NAME (sweepF, 2026-12-25;
 * docs/horse-root-causes.d/plo6-v2-borrowed-plo45-numbers.md). @reads-docs: docs/horse-option-switch-state.json docs/horse-option-authority.d
 *
 * Owner rule: PLO6 is its own game. aPlo6RiverPricingReadsNoOtherGame looked for the words "plo4" / "plo5" and at
 * HorsePlo6*Tables.json. plo6FacingBetIsPricedV2 imported OMAHA_FLOP_EV_REALIZATION_FIT and omahaFlopEvBehindContinue,
 * numbers measured on PLO4 / PLO5 with no game in their names, and passed it for a month. This law follows the numbers:
 *  1. CAN REACH: from every declaration of every HorsePlo6*.ts, through functions, constants, renamed imports,
 *     re-exports and JSON (testing/numberReach/numberReach.ts). A number in MEASURED_ON_PLO45 may be reached only by the
 *     modules listed in KNOWN_BORROWERS, whose options must be default OFF and recorded dead for borrowing.
 *  2. DOES READ: the shared engine reaches every game's numbers, so there the question is what a PLO6 decision reads.
 *     The PLO6 fixtures are decided with production's options in a child process that reports every constant read.
 *     LIVE_KNOWN may only shrink.
 *  3. NOTHING NEW SLIPS IN: a constant reached or read whose own comment says it was measured and names PLO4 / PLO5
 *     must be in MEASURED_ON_PLO45 or CLEARED, so a new one fails until someone says which it is.
 * What it cannot see: a number typed inside a function, and one whose comment does not say what it was measured on.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NumberReach, saysPlo45Measured } from '../testing/numberReach/numberReach.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AUTHORITY = join(HERE, '..', '..', '..', 'docs', 'horse-option-authority.d');

/** Numbers measured on PLO4 / PLO5 hands (or on them pooled with another game), and on what. */
const MEASURED_ON_PLO45: Readonly<Record<string, string>> = {
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_EV_REALIZATION_FIT':
    'what Horse flop calls realized, PLO4/PLO5',
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_EV_BEHIND_CONTINUE':
    'answers to the first flop bet, PLO4/PLO5',
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_EV_LEAD': 'flop line rates, 9,974 PLO4/PLO5 hands',
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_EV_STAB': 'flop line rates, 9,974 PLO4/PLO5 hands',
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_EV_PRIOR_OTHER': 'anchored on one PLO5 player',
  'HorseOmahaFacingBetEvShownField.ts#OMAHA_SHOWN_TURN_REALIZATION':
    'turn realization cells, PLO4/PLO5',
  'HorseOmahaFacingBetEv.ts#OMAHA_EV_PRIOR_BLUFF': 'bluff shares, 4,573 PLO4/PLO5 hands',
  'HorseOmahaPricedMode.ts#OMAHA_PRICED_MEASURED_BLUFF': "people's bluffs, PLO4/PLO5",
  'HorseOmahaPricedMode.ts#OMAHA_PRICED_MEASURED_BLUFF_HORSE': "Horses' bluffs, PLO4/PLO5",
  'HorseOmahaPricedMode.ts#OMAHA_PRICED_PERSON_BET_CHECKED_TO': "people's bet rate, PLO4/PLO5",
  'HorseOmahaPricedRules.ts#OMAHA_PRICED_RERAISE_SHARE': '14 of 54 PLO4/PLO5 raises',
  'HorseOmahaPricedRules.ts#OMAHA_PRICED_FOLD_TO_RAISE_POPULATION': '54 PLO4/PLO5 raises',
  'HorseOmahaPeopleRaiseFold.perPlayer.data.ts#OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS':
    'PLO4/PLO5 people',
  'HorseOmahaPeopleFold.perPlayer.data.ts#OMAHA_PEOPLE_FOLD_PER_PLAYER': 'PLO4/PLO5 people',
  'HorseOmahaPeopleFoldTables.json#default': 'PLO4/PLO5 people',
  'HorsePlo6RiverBluffTables.json#default': 'holds PLO4/PLO5 cells',
  'HorsePlo6RiverBluffV2Tables.json#default': 'holds PLO4/PLO5 cells, and reads them',
  'HorsePlo6RiverFacingCompositionTables.json#default': 'holds PLO4/PLO5 cells',
  'HorseEval.ts#EQ_DECILES': "equity deciles of Hold'em and PLO4 flops, averaged",
  'HorseOmahaBigBetCalls.ts#V84_MIN_CALL_PRICE': '27 river calls pooled, 21 of them PLO4/PLO5',
};

/** PLO6 modules that still reach one, and the options that read them. Each must be default OFF. May only shrink. */
const KNOWN_BORROWERS: Readonly<Record<string, readonly string[]>> = {
  'HorsePlo6FacingBetIsPriced.ts': ['plo6FacingBetIsPriced'],
  'HorsePlo6FlopDefence.ts': ['plo6FacingBetIsPriced'],
  'HorsePlo6MultiwayTurnField.ts': ['plo6FacingBetIsPriced'],
  'HorsePlo6RiverDefence.ts': ['plo6FacingBetIsPriced'],
  'HorsePlo6RiverBluff.ts': ['plo6RiverBluffIsPricedOnPeopleFolds'],
  'HorsePlo6RiverBluffV2.ts': ['plo6RiverBluffIsPricedOnPeopleFoldsV2'],
  'HorsePlo6RiverFacingComposition.ts': ['plo6RiverFacingBetIsCompositionPriced'],
};

/** Read by PLO6 decisions in production today, options as they are switched. May only shrink. */
const LIVE_KNOWN: Readonly<Record<string, string>> = {
  'HorseEval.ts#EQ_DECILES':
    'the multiway value-bet bars (multiwayValueBar); plo6ReadsItsOwnEquityScale (OFF) replaces it',
  'HorseOmahaBigBetCalls.ts#V84_MIN_CALL_PRICE':
    'the river re-raise fold with the second nut flush: right on PLO6 cards 15 of 15 (Dec 5-21); its own floor needs 30',
};

/** Its comment names PLO4 / PLO5 and measuring, and it is not a number measured on them. */
const CLEARED: Readonly<Record<string, string>> = {
  'HorseOmahaStrategyGame.ts#OMAHA_STRATEGY_CONSTANT_DEFAULTS': 'chosen margins, read by key',
  'HorseOpponentExploit.ts#OPPONENT_EXPLOIT_ENVELOPE_VERSION': 'a version label',
  'HorseOpponentExploit.ts#MANIAC_MIN_RAISE_WIDTH': 'a chosen line, every game',
  'HorseOpponentExploit.ts#PRESUMPTION_PROOF_MIN_OPPS': 'a chosen sample minimum',
  'HorseOpponentExploit.ts#CORROBORATION_MIN_OPPS': 'a chosen sample minimum',
  'multiway/JointResponseCalibration.ts#JOINT_RESPONSE_CALIBRATION':
    'a row per game; PLO6 reads its own',
  'multiway/JointActionModel.ts#JOINT_SELECTION_RULE': 'a list of games and a chosen z',
  'omaha/OmahaVariantPolicyPack.ts#OMAHA_VARIANT_PACKS': 'a row per game; PLO6 reads its own',
  'omaha/OmahaVariantActionEconomics.ts#OMAHA_VARIANT_ACTION_ECONOMICS_VERSION': 'a version label',
  'HorseOmahaBigBetCalls.ts#V84_VARIANTS': 'a list of games',
  'HorsePlo6EquityScale.ts#PLO6_EQUITY_SCALE':
    'dealt from PLO6 hands alone; its comment names the shared table it replaces',
  'HorseOpponentStyle.ts#STYLE_FAMILY_PARAMS': 'a row per game, PLO6 marked not measured',
  'HorsePreflop.ts#OMAHA_SUITED_ACES_FOUR_BET_MAX_BB': 'an owner order',
  'HorseOmahaFlopFacingBetEv.ts#OMAHA_FLOP_FACING_BET_EV_VARIANTS': 'a list of games',
  'plo4/Plo4PolicyPack.ts#PLO4_POLICY_PACK':
    'reached by the policy registry only; PLO6 has its own pack',
  'plo4/Plo4PolicyPack.ts#OMAHA_REFERENCE_DEVIATIONS': 'names of rules, no number',
  'HorsePlo6StrategyCalibration.ts#CONSTANTS': "the held six-card port's own values",
  'HorsePlo6StrategyCalibration.ts#k': 'a label helper of the held six-card port',
  'HorsePlo6StrategyCalibration.ts#VERDICTS': 'words about each ported option, no number',
  'HorseLogic.ts#VPIP_FLOOR_LIMP_ONLY_VARIANTS': 'a list of games',
  'HorseOmahaRunoutRealization.ts#OMAHA_RUNOUT_ROW': 'a column count',
  'HorseOpponentExploit.ts#OPPONENT_EXPLOIT_ENVELOPE': 'a row per game; PLO6 reads its own',
  'opponentKnowledge/OpponentKnowledge.ts#OPPONENT_KNOWLEDGE_STATS':
    'shared opponent knowledge shrinkage strengths across Omaha cash (PLO4/PLO5/PLO6) and Holdem; PLO6 cash consumers are gated to PLO4/PLO5 cash only',
};

/** Tables of the shared engine that a PLO6 path reaches without reading a measured cell of another game. */
const CLEARED_TABLES: Readonly<Record<string, string>> = {
  'HorseOmahaRiverOpeningRangeTables.json#default':
    'its bin edges only (a grid, not a measurement)',
};

const PLO6_MODULES = readdirSync(HERE)
  .filter((f) => /^HorsePlo6.*\.ts$/.test(f) && !f.endsWith('.test.ts'))
  .sort();
const borrowed = (reach: NumberReach, file: string): string[] =>
  reach
    .from(file)
    .filter((n) => MEASURED_ON_PLO45[n.id])
    .map((n) => n.path.join(' <- '));

interface Reads {
  decisions: number;
  errors: string[];
  reads: Record<string, number>;
  /** Which Node API installed the read hook: registerHooks (Node 22.15+) or register (Node 20.6+). */
  door: string;
}
/** The think-time roll: drawn outside the seeded stream, so which decisions read it differs from run to run. */
const ROLLED_UNSEEDED = 'horsePublicActionTime.ts#HORSE_PUBLIC_THINK_TIMEBANK_SENTINEL';
function plo6Reads(on: string[] = [], door = ''): Reads {
  const dir = join(HERE, '..', 'testing', 'numberReach');
  const out = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      join(dir, 'numberReadHook.mjs'),
      join(dir, 'plo6DecisionReads.run.mts'),
      ...(on.length ? ['--on', on.join(',')] : []),
    ],
    {
      cwd: join(HERE, '..', '..'),
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      env: {
        ...process.env,
        ENGINE_DIR: HERE,
        EQUITY_GOVERNOR: 'off',
        NODE_OPTIONS: '',
        NUMBER_READ_HOOK_DOOR: door,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const line = out.split('\n').find((l) => l.startsWith('PLO6-READS '));
  if (!line) throw new Error(`no reads reported: ${out.slice(-400)}`);
  return JSON.parse(line.slice('PLO6-READS '.length)) as Reads;
}

describe('LAW: no number measured on PLO4 / PLO5 reaches a PLO6 decision', () => {
  const reach = new NumberReach(HERE);

  it('1. no PLO6 module can reach one, except the listed borrowers, whose options are OFF', () => {
    const leaks: Record<string, string[]> = {};
    for (const f of PLO6_MODULES) {
      const found = borrowed(reach, f);
      if (KNOWN_BORROWERS[f])
        expect(found, `${f} no longer borrows: take it off the list`).not.toEqual([]);
      else if (found.length > 0) leaks[f] = found;
    }
    expect(leaks, 'a PLO6 module can reach a number measured on PLO4 / PLO5').toEqual({});
    for (const options of Object.values(KNOWN_BORROWERS))
      for (const o of options) {
        expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF.includes(o), `${o} must stay OFF`).toBe(true);
        // nobody books or revives a borrower: its file says it is dead, and that this is one of the reasons
        const doc = readFileSync(join(AUTHORITY, `${o}.md`), 'utf8');
        expect(doc, `${o}: its Off status must be dead and name the borrowing`).toMatch(
          /^- Off status: dead\..*borrows PLO4\/PLO5 numbers/m
        );
      }
  }, 120_000);

  it('2. it sees what the old law missed: a constant, a function, a renamed import, a re-export and a table', () => {
    const plant = (source: string, extra: Record<string, string> = {}): string[] =>
      borrowed(
        new NumberReach(
          HERE,
          new Map(
            Object.entries({ 'HorsePlo6Planted.ts': source, ...extra }).map(([f, s]) => [
              join(HERE, f),
              s,
            ])
          )
        ),
        'HorsePlo6Planted.ts'
      );
    // the two reads plo6FacingBetIsPricedV2 made until 2026-12-25
    expect(
      plant(
        `import { OMAHA_FLOP_EV_REALIZATION_FIT } from './HorseOmahaFlopFacingBetEv.js';\nexport const price = () => OMAHA_FLOP_EV_REALIZATION_FIT.made.ip.ratio;`
      )
    ).toHaveLength(1);
    expect(
      plant(
        `import { omahaFlopEvBehindContinue } from './HorseOmahaFlopFacingBetEv.js';\nexport function price(x: number) { return omahaFlopEvBehindContinue(x); }`
      )
    ).toHaveLength(1);
    expect(
      plant(
        `import { OMAHA_SHOWN_TURN_REALIZATION as own } from './HorseOmahaFacingBetEvShownField.js';\nexport const price = () => own;`
      )
    ).toHaveLength(1);
    expect(
      plant(`import { stab } from './HorsePlanted.js';\nexport const price = () => stab;`, {
        'HorsePlanted.ts': `export { OMAHA_FLOP_EV_STAB as stab } from './HorseOmahaFlopFacingBetEv.js';`,
      })
    ).toHaveLength(1);
    expect(
      plant(
        `import t from './HorseOmahaPeopleFoldTables.json' with { type: 'json' };\nexport const price = () => t;`
      )
    ).toHaveLength(1);
    // clean: PLO6's own numbers, a type, and a name in a comment or a string
    expect(
      plant(
        `import { PLO6_V2_VALUE_SHARE } from './HorsePlo6FacingBetPricedV2.js';\nimport type { OmahaFlopRealizationFit } from './HorseOmahaFlopFacingBetEv.js';\n/** not OMAHA_FLOP_EV_REALIZATION_FIT */\nexport const price = (f?: OmahaFlopRealizationFit) => PLO6_V2_VALUE_SHARE.flop.mid + 'OMAHA_FLOP_EV_STAB'.length;`
      )
    ).toEqual([]);
  }, 120_000);

  it('3. a PLO6 decision in production reads only the known ones, and every number it reads is classified', () => {
    const live = plo6Reads();
    expect(live.errors).toEqual([]);
    expect(live.decisions).toBeGreaterThanOrEqual(60);
    const ids = Object.keys(live.reads);
    // The hook has two doors (numberReadHook.mjs): module.registerHooks, and module.register for a Node without it
    // (the hosted docs-readers step runs this law on Node 20). Whichever this Node took, the other door, where this
    // Node has it, reports the same constants: the Node 20 door cannot rot unseen on a newer Node.
    const seeded = (r: Reads): string[] =>
      Object.keys(r.reads)
        .filter((id) => id !== ROLLED_UNSEEDED)
        .sort();
    expect(['registerHooks', 'register']).toContain(live.door);
    const oldDoor = plo6Reads([], 'register');
    expect(oldDoor.door).toBe('register');
    expect(oldDoor.errors).toEqual([]);
    expect(oldDoor.decisions).toBe(live.decisions);
    expect(seeded(oldDoor), 'the two doors of the read hook report different constants').toEqual(
      seeded(live)
    );
    expect(ids.filter((id) => MEASURED_ON_PLO45[id] && !LIVE_KNOWN[id])).toEqual([]);
    for (const id of Object.keys(LIVE_KNOWN))
      expect(ids, `${id} is no longer read: take it off LIVE_KNOWN`).toContain(id);
    // V2 on: nothing more than production reads
    const v2 = plo6Reads(['plo6FacingBetIsPricedV2']);
    expect(v2.reads['HorsePlo6FacingBetPricedV2.ts#PLO6_V2_VALUE_SHARE']).toBeGreaterThan(0);
    expect(Object.keys(v2.reads).filter((id) => MEASURED_ON_PLO45[id] && !LIVE_KNOWN[id])).toEqual(
      []
    );
    // plo6ReadsItsOwnEquityScale on: the Hold'em / PLO4 equity scale is no longer read; the V84 price is what is left
    const own = plo6Reads(['plo6ReadsItsOwnEquityScale']);
    expect(own.reads['HorsePlo6EquityScale.ts#PLO6_EQUITY_SCALE']).toBeGreaterThan(0);
    expect(Object.keys(own.reads).filter((id) => MEASURED_ON_PLO45[id])).toEqual([
      'HorseOmahaBigBetCalls.ts#V84_MIN_CALL_PRICE',
    ]);
    // V1 on: the trace does see a borrowed number when one is read (this test can fail)
    const v1 = plo6Reads(['plo6FacingBetIsPriced']);
    expect(
      Object.keys(v1.reads).filter((id) => MEASURED_ON_PLO45[id] && !LIVE_KNOWN[id])
    ).not.toEqual([]);

    const unclassified = new Set<string>();
    const reached = PLO6_MODULES.flatMap((f) => reach.from(f).map((n) => n.id));
    for (const id of [...ids, ...reached]) {
      if (MEASURED_ON_PLO45[id] || CLEARED[id]) continue;
      if (id.endsWith('.json#default')) {
        if (!/^HorsePlo6/.test(id) && !CLEARED_TABLES[id]) unclassified.add(id);
        continue;
      }
      const doc = reach.documentOf(id);
      if (doc && saysPlo45Measured(doc)) unclassified.add(id);
    }
    expect([...unclassified].sort(), 'say what each was measured on').toEqual([]);
  }, 300_000);
});

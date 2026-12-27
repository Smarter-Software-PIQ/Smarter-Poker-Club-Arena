/**
 * LAW: NO HORSE DECISION READS WHO IS A PERSON (owner rule 8, CLAUDE.md 10.5; PLO lead-26 worker identity44, 2026-12-25).
 *
 * Whether an opponent is a person or a Horse never selects a branch, a table, a parameter or a record key of a decision.
 * The laws before this one read files by name (HorseOmaha*.ts), so HorseRiverNoBlockerBet.ts chose its price by the label
 * for five weeks. This one reads every module a decision can reach.
 *
 *  1. THE SOURCE. The modules are the import closure of the production decision entry points (HorseDecisionClosure). Each
 *     use of a name that says who is a person, of a stand-in for it, or of one account's id is on the reviewed list with a
 *     reason (decisionIdentityUses.test-support.ts) or the law fails. A renamed flag is caught where it is read.
 *  2. THE DOOR. The modules outside that closure that build a decision's input may fill only the listed fields from it.
 *  3. THE ANSWER. The same recorded spots (Hold'em, PLO4, PLO5, PLO6; cash and tournaments; every street) decided with
 *     every opponent marked a person and marked a Horse, his actions with each one's origins: the same action and amount,
 *     under the live options and under each option that used to choose by the label.
 *  4. It fails on the old river no-blocker file and on a planted renamed flag.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { HORSE_DECISION_CLOSURE_ENTRIES, horseDecisionClosure } from './HorseDecisionClosure.js';
import {
  fieldsFilledFromIdentity,
  identityCountsOf,
  namesWhoIsAPerson,
} from './decisionIdentityScan.test-support.js';
import { REVIEWED, STILL_KEYED, WHY } from './decisionIdentityUses.test-support.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  loadSeededEstimateNodes,
  seededEstimateLiveOpts,
} from './HorseEstimatesAreSeededPerNode.test-support.js';

const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string): Buffer => readFileSync(path.join(serverRoot, rel));
/** What production runs: the qualification harness entry is left out, it decides no hand. */
const ENTRIES = HORSE_DECISION_CLOSURE_ENTRIES.filter((e) => !e.startsWith('src/scripts/'));

function unreviewed(rel: string, source: string): string[] {
  const allowed = REVIEWED[rel]?.uses ?? STILL_KEYED[rel]?.uses ?? {};
  const bad: string[] = [];
  for (const [token, n] of Object.entries(identityCountsOf(source, rel))) {
    const max = allowed[token];
    if (max === undefined) bad.push(`${rel}: ${token} (${n}), not on the reviewed list`);
    else if (max > 0 && n > max) bad.push(`${rel}: ${token} is used ${n} times, ${max} reviewed`);
  }
  return bad;
}

describe('1. every module a decision can reach', () => {
  const files = horseDecisionClosure(read, [], ENTRIES).filter((f) => /\.(?:ts|mjs)$/.test(f));
  it('names who is a person only where the reviewed list says why', () => {
    expect(files.length).toBeGreaterThan(700);
    for (const must of [
      'src/engine/HorseLogic.ts',
      'src/engine/HorseMind.ts',
      'src/engine/HorseRiverNoBlockerBet.ts',
      'src/engine/horseDecision/workerRuntime.ts',
      'src/services/HorseExploitHydrator.ts',
      'src/services/OpponentHudStore.ts',
    ])
      expect(files).toContain(must);
    const bad = files.flatMap((f) => unreviewed(f, read(f).toString()));
    expect(
      bad,
      'A Horse decision may not depend on who is a person. Read the player`s own record, the same way for everyone. ' +
        'If the use cannot reach a decision, add it to decisionIdentityUses.test-support.ts with the reason.'
    ).toEqual([]);
  });

  it('the lists hold nothing the code no longer has, and every still-keyed row names its option', () => {
    const inClosure = new Set(files);
    for (const list of [REVIEWED, STILL_KEYED])
      for (const [rel, row] of Object.entries(list)) {
        expect(inClosure.has(rel), `${rel} is no longer reached: take its row out`).toBe(true);
        const now = identityCountsOf(read(rel).toString(), rel);
        for (const [token, max] of Object.entries(row.uses as Record<string, number>)) {
          expect(now[token] ?? 0, `${rel} no longer names ${token}: take it out`).toBeGreaterThan(
            0
          );
          if (max > 0) expect(now[token], `${rel}: ${token} is used less now: lower it`).toBe(max);
        }
      }
    for (const row of Object.values(REVIEWED)) expect(WHY[row.why].length).toBeGreaterThan(20);
    for (const row of Object.values(STILL_KEYED))
      if (!row.endsWith.startsWith('no '))
        expect(
          () => read(`src/engine/horseOptions/declared/${row.endsWith}.json`),
          `${row.endsWith} is not a declared option`
        ).not.toThrow();
  });
});

describe('2. what the table hands a decision', () => {
  // field -> why it may be filled from who is a person
  const FEEDERS: Readonly<Record<string, readonly string[]>> = {
    // humanUserIds: the declared field the shadow stage and the records read. savedProfileHumanIds: the saved-profile read
    // (STILL_KEYED). The others are metrics and the Horse's own bankroll.
    'src/engine/ServerTableEngineTurns.ts': ['audience', 'humanUserIds', 'savedProfileHumanIds'],
    'src/lightning/LightningHorse.ts': ['humanUserIds', 'savedProfileHumanIds'],
    'src/lightning/LightningHorseObservation.ts': ['styleHasHuman'],
    'src/engine/ServerTableEngineRunout.ts': [],
    'src/engine/ServerTableEngineHandEvents.ts': [],
  };
  for (const [rel, fields] of Object.entries(FEEDERS))
    it(`${rel} fills only its reviewed fields`, () => {
      expect(fieldsFilledFromIdentity(read(rel).toString(), rel)).toEqual([...fields].sort());
    });
  // The trial's node (HorseTrialHandReceipts.trialNodeOf: chips the Horses had in, whether a person was still in) is made
  // from who is a Horse after the action is accepted. It may go to the hand's receipt and nowhere else.
  it('the trial node goes only to the receipt of the hand', () => {
    const turns = read('src/engine/ServerTableEngineTurns.ts').toString();
    const uses = turns.match(/\btrialNode\b(?!:)[^\n]*/g) ?? [];
    expect(uses.filter((u) => !/^trialNode = (null|trialNodeOf\()/.test(u))).toEqual([
      'trialNode);',
    ]);
    expect(turns).toMatch(
      /noteHandTrialReceipt\(this\.currentHandTrialReceipts, pendingTrialReceipt, trialNode\);/
    );
    expect(turns.match(/\btrialNodeOf\(/g)).toHaveLength(1);
  });
});

type Seat = { user_id: string; seat: number; is_horse?: boolean };
type State = {
  k: string;
  player: Seat;
  gs: {
    players: Seat[];
    actionHistory?: Array<{ userId?: string; action: string; origin?: string }>;
    humanUserIds?: string[];
    gameVariant?: string;
    gameMode?: string;
    stage?: string;
    [k: string]: unknown;
  };
};
const MODS = { aggression: 1, looseness: 1, bluffFreq: 1 };
/** The same public state, every opponent marked a person or every one a Horse, with the origins that one's actions have. */
function marked(s: State, person: boolean): State {
  const st = structuredClone(s);
  const me = st.player.user_id;
  st.player.is_horse = true;
  for (const p of st.gs.players) p.is_horse = p.user_id === me || !person;
  st.gs.humanUserIds = person
    ? st.gs.players.filter((p) => p.user_id !== me).map((p) => p.user_id)
    : [];
  for (const a of st.gs.actionHistory ?? [])
    if (['fold', 'check', 'call', 'bet', 'raise', 'all_in'].includes(a.action))
      a.origin = a.userId === me || !person ? 'horse_policy' : 'player';
  return st;
}
const HISTORY = [
  ['call', 'raise', 'call'],
  ['raise', 'call', 'fold'],
] as const;
function decide(s: State, opts: Record<string, unknown>, person: boolean): string {
  const st = marked(s, person);
  HorseMind.reset();
  const scope = readScopeOf(String(st.gs.gameVariant), st.gs.players.length);
  // some public history of the same players, with the same labels
  for (let h = 0; h < 12; h++) {
    const ids = st.gs.players.map((p) => p.user_id);
    const acts = (['preflop', 'flop', 'turn'] as const).flatMap((stage, i) =>
      ids.slice(0, 3).map((userId, j) => ({
        userId,
        seat: j + 1,
        stage,
        action: HISTORY[(h + i) % 2]![(j + h) % 3]!,
        amount: 2 * (i + 1) * (j + 1),
        isFullRaise: true,
        timestamp: 1_000 + h * 100 + i * 10 + j,
        origin: person && userId !== st.player.user_id ? 'player' : 'horse_policy',
      }))
    );
    HorseMind.observeHandComplete(
      `t:${h}`,
      acts as never,
      2,
      null,
      scope,
      false,
      undefined,
      undefined,
      st.gs.gameMode === 'cash' ? 'cash' : 'tournament',
      true
    );
  }
  HorseMind.setDecisionScope(scope);
  seedFastRandom(20261225);
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const d = HorseLogic.decide(
      st.player as never,
      st.gs as never,
      'grinder' as never,
      MODS as never,
      {
        ...opts,
        mind: true,
        observeMind: false,
        telemetry: false,
      } as never
    );
    return `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;
  } finally {
    random.mockRestore();
    HorseMind.setDecisionScope(null);
  }
}

/** The options whose code chose by the label until 2026-12-25, each with what it acts inside. */
const USED_TO_ASK: readonly (readonly string[])[] = [
  [
    'omahaPricedPriorsByOpponentKind',
    'omahaFacingBetRangeIsContinuous',
    'omahaBluffShareFromBetRate',
    'omahaFacingBetEv',
  ],
  ['omahaFlopBetUsesMeasuredFoldShare'],
  ['omahaFlopBetPricesTheRaise'],
  ['omahaFoldModelFittedOnPeople'],
  ['omahaFlopDefenceIsPriced', 'omahaFlopVerdictReadsTheBettor', 'omahaFacingBetEv'],
  ['omahaCheckedToBetIsPriced', 'omahaMultiwayCheckedToBetIsPriced'],
  ['omahaBluffIsPricedAgainstTheTarget'],
  ['omahaFacingBetValueShareIsMeasured', 'omahaPairedBoardRiverIsPriced', 'omahaFacingBetEv'],
  ['omahaFacingBetValueIsRangeRelative', 'omahaFacingBetEv'],
  ['omahaFacingBetIsPricedByEquity'],
  ['omahaSmallBetIsPriced'],
  ['omahaPreflopReraiseDefencePriced'],
  ['horseRiverNoBlockerBet'],
];

describe('3. the same spot is decided the same whoever the opponents are', () => {
  const nodes = loadSeededEstimateNodes() as unknown as State[];
  const live = seededEstimateLiveOpts();
  const tournaments = ['bounty', 'husng', 'mystery', 'pko', 'rebuy', 'satellite', 'spin'].flatMap(
    (n) =>
      gunzipSync(
        readFileSync(
          path.join(
            serverRoot,
            `../scripts/ops/horse-flag-off-real-nodes/states-journal_${n}_real.ndjson.gz`
          )
        )
      )
        .toString()
        .split('\n')
        .filter(Boolean)
        .filter((_, i) => i % 24 === 0)
        .map((l) => JSON.parse(l) as State)
  );
  it('the live options: every game, cash and tournaments, preflop to river', () => {
    const all = [...nodes, ...tournaments];
    const seen = new Set(all.map((s) => `${s.gs.gameVariant}`));
    for (const v of ['nlh', 'plo4', 'plo5', 'plo6']) expect(seen.has(v), v).toBe(true);
    for (const st of ['preflop', 'flop', 'turn', 'river'])
      expect(
        all.some((s) => s.gs.stage === st),
        st
      ).toBe(true);
    const moved = all
      .filter((s) => decide(s, live, true) !== decide(s, live, false))
      .map((s) => s.k);
    expect(moved).toEqual([]);
  }, 300_000);
  for (const names of USED_TO_ASK)
    it(`${names[0]} on`, () => {
      const opts = { ...live, ...Object.fromEntries(names.map((n) => [n, true])) };
      const some = nodes.filter((s) => s.gs.gameVariant !== 'nlh').filter((_, i) => i % 3 === 0);
      const moved = some
        .filter((s) => decide(s, opts, true) !== decide(s, opts, false))
        .map((s) => s.k);
      expect(moved).toEqual([]);
    }, 120_000);
});

describe('4. it fails where it has to', () => {
  const RIVER = 'src/engine/HorseRiverNoBlockerBet.ts';
  it('on the river no-blocker file as it was', () => {
    const now = read(RIVER).toString();
    expect(unreviewed(RIVER, now)).toEqual([]);
    const old = now.replace(
      /RIVER_NO_BLOCKER_BET_CURVE_OF_A_HORSE,\n/,
      'scope.opponent.is_horse === true,\n'
    );
    expect(old).not.toBe(now);
    expect(unreviewed(RIVER, old)).toEqual([`${RIVER}: is_horse (1), not on the reviewed list`]);
  });
  it('on a renamed flag, however it is read', () => {
    const plant = (code: string): string[] =>
      unreviewed(RIVER, `${read(RIVER).toString()}\n${code}\n`);
    for (const code of [
      'const soft = (p: { is_horse?: boolean }) => p.is_horse !== true;',
      "const soft = (p: Record<string, unknown>) => p['is_horse'] === false;",
      'const soft = (gs: { humanUserIds?: string[] }, id: string) => gs.humanUserIds?.includes(id);',
      "const soft = (a: { origin?: string }) => a.origin === 'player';",
      "const soft = (a: { origin?: string }) => a.origin !== 'horse_policy';",
      "const table = (v: string, soft: boolean) => `${v}|${soft ? 'person' : 'horse'}`;",
      'const soft = (seat: { username: string }) => seat.username.length > 8;',
      'const soft = (player: { created_at: string }) => Date.parse(player.created_at) > 0;',
      "const soft = new Set(['820b51f4-8d86-406d-8306-ac1fce503a80']);",
      'const soft = (p: { isBot: boolean }) => p.isBot;',
    ])
      expect(plant(code).length, code).toBeGreaterThan(0);
    expect(plant('const own = (horseId: string) => horseId.length;')).toEqual([]);
  });
  it('on a second use in a file that is on the list', () => {
    const rel = 'src/engine/HorseMind.ts';
    const more = `${read(rel).toString()}\nconst again = (styleHasHuman: boolean) => styleHasHuman;\n`;
    expect(unreviewed(rel, read(rel).toString())).toEqual([]);
    expect(unreviewed(rel, more)[0]).toContain('styleHasHuman is used');
  });
  it('on a renamed flag the table hands over', () => {
    const rel = 'src/engine/ServerTableEngineTurns.ts';
    const filled = (code: string): string[] =>
      fieldsFilledFromIdentity(`${read(rel).toString()}\n${code}\n`, rel);
    expect(
      filled(
        'const s = (ps: Array<{ is_horse: boolean }>) => ({ softSeats: ps.filter((p) => !p.is_horse) });'
      )
    ).toContain('softSeats');
    expect(
      filled(
        'const s = (p: { is_horse: boolean }) => { const soft = !p.is_horse; const gs = { soft }; return gs; };'
      )
    ).toContain('soft');
  });
  it('and tells the deciding Horse`s own names apart', () => {
    for (const n of [
      'horseId',
      'isHorseDecisionStep',
      'opponentMemoryFailureKind',
      'horseSeatIndex2',
    ])
      expect(namesWhoIsAPerson(n) && n !== 'horseSeatIndex2', n).toBe(false);
    for (const n of [
      'is_horse',
      'isHorse',
      'opponentIsHorse',
      'humanUserIds',
      'has_human',
      'opponentKind',
      'isBot',
    ])
      expect(namesWhoIsAPerson(n), n).toBe(true);
  });
});

describe('5. the reference that counts every seat', () => {
  it('is the same whoever played the hands, and today`s is not', () => {
    const learn = (person: boolean): { every: string; today: string } => {
      HorseMind.reset();
      const scope = readScopeOf('nlh', 6);
      for (let h = 0; h < 40; h++)
        HorseMind.observeHandComplete(
          `r:${h}`,
          ['a', 'b', 'c'].flatMap((userId, j) => [
            {
              userId,
              stage: 'flop',
              action: j === h % 3 ? 'bet' : j === (h + 1) % 3 ? 'raise' : 'call',
              amount: 4 * (j + 1),
              isFullRaise: true,
              timestamp: h,
              origin: person ? 'player' : 'horse_policy',
            },
          ]) as never,
          2,
          null,
          scope,
          false,
          { variant: 'nlh', boardCount: 1 } as never,
          undefined,
          'cash',
          person
        );
      const size = scope.split(':')[1] as never;
      return {
        every: JSON.stringify(HorseMind.everySeatReferenceOf('nlh', 'cash', size)),
        today: JSON.stringify(HorseMind.styleHorseReferenceOf('nlh', 'cash', size)),
      };
    };
    const people = learn(true);
    const horses = learn(false);
    expect(people.every).not.toBe('null');
    expect(people.every).toBe(horses.every);
    HorseMind.reset();
    expect(HorseMind.everySeatReferenceOf('nlh', 'cash', 'full')).toBeNull();
  });
});

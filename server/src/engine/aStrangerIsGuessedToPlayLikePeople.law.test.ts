/**
 * LAW: A STRANGER IS GUESSED TO PLAY LIKE PEOPLE (PLO lead-26 worker pooled42, 2026-12-25; three options, each default OFF:
 * holdemCashOpponentAveragesComeFromPeople, holdemTournamentOpponentAveragesComeFromPeople,
 * omahaOpponentAveragesComeFromPeople; docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md).
 *
 * Owner, 2026-11-26: "the stats need to be used against human players, not horses". With an option on, every read of the
 * opponent envelope in its game takes people's averages, each from people alone with nobody above a fifth of a cell. The
 * envelope's edges stay measured on Horses and the owner's presumed-aggressor line does not move. HOLD'EM CASH BEFORE THE
 * FLOP IS THE OWNER'S: every preflop decision is the same bytes with the option on. PLO6 and every other game are
 * unchanged. Every opponent alike. Off is off.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXPLOIT_STATS,
  OPPONENT_EXPLOIT_ENVELOPE,
  OPPONENT_EXPLOIT_ENVELOPE_VERSION,
  exploitEnvelopeFor,
  exploitEnvelopeVersionNow,
  freshExploitCounters,
  opponentExploitRead,
  presumedAggressorRead,
  presumptionEnvelopeFor,
  type ExploitCounters,
} from './HorseOpponentExploit.js';
import {
  PEOPLE_AVERAGES_OFF,
  peopleAverageOf,
  peopleAveragesModeOf,
  peopleAveragesNow,
  withPeopleAverages,
} from './HorseOpponentPeopleAverages.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind, readScopeOf, type ReadScope } from './HorseMind.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { withoutMeasurements } from './HorseDeclaredWork.test-support.js';
import holdem from './HorseOpponentPeopleAveragesHoldem.json';
import omaha from './HorseOpponentPeopleAveragesOmaha.json';
import { horseNodes, replayProfiles, stateAt } from './HorseComplaintReplay.js';
import type { ComplaintFixture } from './HorseComplaintReplay.js';
import PLO4_CASH from './fixtures/horse-omaha-paired-fold-priced-call-9c022384.json';
import PLO4_CASH_RERAISED from './fixtures/horse-omaha-paired-fold-priced-fold-9ed18a7a.json';
import PLO6_CASH from './fixtures/horse-omaha-paired-fold-priced-plo6-call-fa2ca98e.json';
import { measureRelativeCost } from '../testing/relativeCost.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SIZES = ['hu', 'short', 'full'] as const;
const GAMES = [
  ['nlh', 'holdem'],
  ['plo4', 'omaha'],
  ['plo5', 'omaha'],
] as const;
const FORMATS = ['cash', 'tournament'] as const;
const CASH = 'holdemCashOpponentAveragesComeFromPeople';
const TOURNAMENT = 'holdemTournamentOpponentAveragesComeFromPeople';
const OMAHA = 'omahaOpponentAveragesComeFromPeople';
const ALL = { [CASH]: true, [TOURNAMENT]: true, [OMAHA]: true };
const optionOf = (game: string, format: string): string =>
  game !== 'nlh' ? OMAHA : format === 'cash' ? CASH : TOURNAMENT;
const on = <T>(game: string, format: (typeof FORMATS)[number], fn: () => T): T =>
  withPeopleAverages(
    peopleAveragesModeOf(ALL, { gameVariant: game, gameMode: format, stage: 'turn' }),
    fn
  );
type Cell = {
  mean: number;
  se: number;
  n: number;
  players: number;
  topWeight: number;
  from: string;
};
const TABLES = { holdem, omaha } as unknown as Record<
  string,
  { whose: string; cells: Record<string, Cell>; gates: Record<string, number> }
>;
const counters = (over: Partial<ExploitCounters>): ExploitCounters =>
  ({
    ...Object.fromEntries(
      [
        'hands',
        'vpip',
        'pfr',
        'rfiOpp',
        'rfi',
        'threeBetOpp',
        'threeBet',
        'foldTo3BetOpp',
        'foldTo3Bet',
        'betCheckedToOpp',
        'betCheckedTo',
        'foldToBetOpp',
        'foldToBet',
        'riverCallOpp',
        'riverCall',
      ].map((k) => [k, 0])
    ),
    ...over,
  }) as unknown as ExploitCounters;

describe('LAW: a stranger is guessed to play like people (opponentAveragesComeFromPeople)', () => {
  afterEach(() => expect(peopleAveragesNow()).toBe(PEOPLE_AVERAGES_OFF));

  it('every cell is people alone: 40 answers, 8 people, nobody above a fifth; a thin cell names a broader people cell', () => {
    for (const [name, t] of Object.entries(TABLES)) {
      expect(t.whose, name).toBe('people');
      expect(t.gates).toEqual({ minN: 40, minPeople: 8, personShareMax: 0.2 });
      expect(Object.keys(t.cells)).toHaveLength(2 * SIZES.length * EXPLOIT_STATS.length);
      for (const [key, c] of Object.entries(t.cells)) {
        expect(c.n, key).toBeGreaterThanOrEqual(40);
        expect(c.players, key).toBeGreaterThanOrEqual(8);
        expect(c.topWeight, key).toBeLessThanOrEqual(0.2 + 1e-4);
        expect(c.mean, key).toBeGreaterThan(0);
        expect(c.mean, key).toBeLessThan(1);
        const [game, format, size] = key.split(':');
        expect(
          [
            `${game}:${format}:${size}`,
            `${game}:${format}:all`,
            `${game}:all:all`,
            ...(game === 'nlh' ? [] : ['omaha:all:all']),
          ],
          key
        ).toContain(c.from);
      }
      expect(JSON.stringify(t.cells)).not.toMatch(/horse(?!-opponent)/i);
    }
  });

  it('on, all eight averages are people’s in every game, format and size; the edges are the same numbers', () => {
    for (const [game, family] of GAMES)
      for (const format of FORMATS)
        for (const size of SIZES) {
          const scope = `${family}:${size}` as ReadScope;
          const today = exploitEnvelopeFor(scope, game)!;
          const people = on(game, format, () => exploitEnvelopeFor(scope, game))!;
          for (const stat of EXPLOIT_STATS) {
            const at = `${game} ${format} ${size} ${stat}`;
            expect(people[stat].mean, at).toBe(peopleAverageOf(game, format, size, stat));
            expect(people[stat].lo, at).toBe(today[stat].lo);
            expect(people[stat].hi, at).toBe(today[stat].hi);
          }
          expect(today).toBe(OPPONENT_EXPLOIT_ENVELOPE[`${game}:${size}`]);
          expect(on(game, format, () => presumptionEnvelopeFor(scope, game))).toBe(today);
        }
    // cash and tournaments are read apart in Hold'em; an Omaha tournament reads its game's cells
    expect(peopleAverageOf('nlh', 'cash', 'hu', 'vpip')).not.toBe(
      peopleAverageOf('nlh', 'tournament', 'hu', 'vpip')
    );
    expect(peopleAverageOf('plo5', 'tournament', 'full', 'vpip')).toBe(
      peopleAverageOf('plo5', 'cash', 'full', 'vpip')
    );
  });

  it('PLO6 and every other game are unchanged, whatever the option says', () => {
    for (const game of ['plo6', 'plo8', 'flo8', 'flh', 'short_deck', 'pineapple', '']) {
      expect(peopleAveragesModeOf(ALL, { gameVariant: game, stage: 'turn' })).toBe(
        PEOPLE_AVERAGES_OFF
      );
      for (const scope of ['holdem:full', 'omaha:short', 'sixplus:hu'] as ReadScope[])
        expect(on(game, 'cash', () => exploitEnvelopeFor(scope, game))).toBe(
          exploitEnvelopeFor(scope, game)
        );
    }
    // a read of another game asked inside an NLH decision is not given NLH averages
    expect(on('nlh', 'cash', () => exploitEnvelopeFor('omaha:full', 'plo6'))).toBe(
      OPPONENT_EXPLOIT_ENVELOPE['plo6:full']
    );
  });

  it('off is off: only true turns it on, the envelope is the same object, and a decision inside another keeps its own', () => {
    for (const v of [undefined, false, 'true', 1, {}])
      for (const [game] of GAMES)
        for (const gameMode of FORMATS)
          expect(
            peopleAveragesModeOf(
              { [CASH]: v, [TOURNAMENT]: v, [OMAHA]: v },
              { gameVariant: game, gameMode, stage: 'turn' }
            )
          ).toBe(PEOPLE_AVERAGES_OFF);
    on('nlh', 'cash', () => {
      expect(exploitEnvelopeVersionNow()).not.toBe(OPPONENT_EXPLOIT_ENVELOPE_VERSION);
      withPeopleAverages(PEOPLE_AVERAGES_OFF, () => {
        expect(exploitEnvelopeFor('holdem:full', 'nlh')).toBe(
          OPPONENT_EXPLOIT_ENVELOPE['nlh:full']
        );
        expect(exploitEnvelopeVersionNow()).toBe(OPPONENT_EXPLOIT_ENVELOPE_VERSION);
      });
      expect(peopleAveragesNow().on).toBe(true);
    });
    expect(() =>
      on('nlh', 'cash', () => {
        throw new Error('x');
      })
    ).toThrow('x');
    expect(peopleAveragesNow()).toBe(PEOPLE_AVERAGES_OFF);
  });

  it('three switches: each option reaches its own game and none of the others', () => {
    for (const [game] of GAMES)
      for (const gameMode of FORMATS) {
        const at = { gameVariant: game, gameMode, stage: 'river' };
        for (const option of [CASH, TOURNAMENT, OMAHA])
          expect(
            peopleAveragesModeOf({ [option]: true }, at).on,
            `${option} in ${game} ${gameMode}`
          ).toBe(option === optionOf(game, gameMode));
      }
  });

  it('Hold’em cash before the flop is the owner’s: the off mode itself, and for any street it cannot name', () => {
    const at = (stage: unknown, gameMode = 'cash', gameVariant = 'nlh') =>
      peopleAveragesModeOf(ALL, { gameVariant, gameMode, stage });
    for (const stage of ['preflop', 'PREFLOP', 'showdown', '', null, undefined])
      expect(at(stage), String(stage)).toBe(PEOPLE_AVERAGES_OFF);
    for (const stage of ['flop', 'turn', 'river']) expect(at(stage).on).toBe(true);
    expect(at('preflop', 'tournament').on).toBe(true);
    expect(at('preflop', 'cash', 'plo5').on).toBe(true);
  });

  it('no live code picks a donor row by the Horse averages: the one reader that would has no caller', () => {
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ts$/.test(f) && !/test/.test(f)) {
          const code = readFileSync(p, 'utf8');
          if (/createDecisionOpponentProfilePacketReader|corroborationCandidate/.test(code))
            callers.push(f);
        }
      }
    };
    walk(join(HERE, '..'));
    // the definition of each; a live caller has to bring the choice under these options first
    expect(callers.sort()).toEqual(['HorseOpponentExploit.ts', 'HorseOpponentMemory.ts']);
  });

  it('the presumed-aggressor line does not move: the same players are presumed, evidenced and disproved', () => {
    for (const game of ['plo4', 'plo5'])
      for (const size of SIZES) {
        const scope = `omaha:${size}` as ReadScope;
        for (let hands = 0; hands <= 60; hands += 5)
          for (let raised = 0; raised <= hands; raised += 3) {
            const c = counters({ hands, pfr: raised, vpip: hands });
            const line = () => presumedAggressorRead(null, c, scope, game).outcome;
            expect(on(game, 'cash', line), `${game} ${size} ${raised}/${hands}`).toBe(line());
          }
      }
  });

  it('a player with a long record is read on it: the guess moves a known rate by at most its own six hands of weight', () => {
    const c = counters({ hands: 60, vpip: 20, foldToBetOpp: 60, foldToBet: 45 });
    const today = opponentExploitRead(c, 'holdem:full', 'nlh')!;
    const people = on('nlh', 'cash', () => opponentExploitRead(c, 'holdem:full', 'nlh'))!;
    const gap = Math.abs(
      peopleAverageOf('nlh', 'cash', 'full', 'foldToBet')! -
        OPPONENT_EXPLOIT_ENVELOPE['nlh:full'].foldToBet.mean
    );
    expect(Math.abs(people.stats.foldToBet.mean - today.stats.foldToBet.mean)).toBeLessThanOrEqual(
      (6 / 66) * gap + 1e-12
    );
    expect(people.envelope).not.toBe(today.envelope);
  });

  it('nothing asks who a player is, and nobody reads the Horse numbers past the option', () => {
    const src = readFileSync(join(HERE, 'HorseOpponentPeopleAverages.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ''
    );
    expect(src).not.toMatch(/is_?horse|is_?human|user_?id|Math\.random|Date\.now/i);
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(f) && !/test/.test(f) ? [p] : [];
      });
    const direct: string[] = [];
    for (const f of files(join(HERE, '..'))) {
      if (f.endsWith('HorseDataLedger.ts')) continue; // prose: the notes of every option
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      if (/\b(OPPONENT_EXPLOIT_ENVELOPE|presumptionEnvelopeFor)\b(?!_VERSION)/.test(code))
        direct.push(f.split('/').pop()!);
    }
    // the table's own module, and the tight read, which asks whether the owner's presumption was disproved
    expect(direct.sort()).toEqual(['HorseOmahaTightOpponent.ts', 'HorseOpponentExploit.ts']);
  });

  it('a read costs under 2x', () => {
    // A player both averages find something to say about, so both sides do the same work. The player used until
    // 2026-12-26 was read with the option on and answered null with it off: 1.85 to 1.95 of a limit of 2 with nothing
    // slow, and 2.17 on a busy runner refused a release candidate.
    const c = counters({ hands: 30, vpip: 25, pfr: 20, foldToBetOpp: 12, foldToBet: 1 });
    expect(opponentExploitRead(c, 'omaha:full', 'plo4')).not.toBeNull();
    expect(on('plo4', 'cash', () => opponentExploitRead(c, 'omaha:full', 'plo4'))).not.toBeNull();
    const many = () => {
      for (let i = 0; i < 4000; i++) opponentExploitRead(c, 'omaha:full', 'plo4');
    };
    const cost = measureRelativeCost(() => on('plo4', 'cash', many), many, { settle: true });
    console.info(`[people averages] read cost ratio ${cost.ratio.toFixed(2)} (limit 2)`);
    expect(cost.settled, 'the reading never settled, so it is no result').toBe(true);
    expect(cost.ratio).toBeLessThan(2);
  });

  describe('through HorseLogic.decide, at real nodes', () => {
    const SEEDS = [1, 7, 42];
    const SUITS: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
    /** The live options whose reads ask for the averages at a Hold'em node. */
    const LIVE = {
      mind: true,
      styleRaiseRespect: true,
      styleTightPlayerExploit: true,
      styleFoldBluff: true,
      holdemManiacSampleGate: true,
      holdemGearShiftReach: true,
    };
    type Spot = ReturnType<typeof stateAt>;
    const spots = (fx: unknown, stage?: string): Spot[] => {
      const f = structuredClone(fx) as ComplaintFixture;
      // before the flop every Horse seat decides: the seats whose cards the fixture does not hold get stated ones
      const dealt = [
        'Ah Ad 7c 2s',
        'Ks Qs 4d 3c',
        'Jc Td 8h 5s',
        '9d 9c 6s 2h',
        'As 5d 4h 3s',
        '7h 6h Kd 2c',
      ];
      if (stage === 'preflop')
        for (const p of f.players)
          if (!f.hole[String(p.seat)])
            f.hole[String(p.seat)] = dealt
              .shift()!
              .split(' ')
              .map((c) => ({ rank: c[0], suit: SUITS[c[1]!] })) as never;
      return horseNodes(f)
        .filter((n) => (stage ? n.stage === stage : n.ord === f.forbidden[0].ord))
        .map((n) => stateAt(f, n));
    };
    /** A PLO4 spot dealt as Hold'em: the same chips, seats and actions, two of the four cards. */
    const asHoldem = (st: Spot, tournament = false): Spot => {
      st.hero.cards = st.hero.cards.slice(0, 2);
      st.gs.gameVariant = 'nlh';
      if (tournament) st.gs.gameMode = 'tournament';
      for (const p of st.gs.players) if (p.seat === st.hero.seat) p.cards = st.hero.cards;
      return st;
    };
    /** Three hands on file for everybody: a guess that matters, at every table size. */
    const remember = (st: Spot): void => {
      const map = (HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> })
        .exploitCounters;
      for (const p of st.gs.players)
        for (const n of [2, 4, 6])
          map.set(
            `${readScopeOf(st.gs.gameVariant, n)}|${p.user_id}`,
            Object.assign(freshExploitCounters(), {
              hands: 20,
              vpip: 7,
              pfr: 3,
              rfiOpp: 9,
              rfi: 2,
              threeBetOpp: 6,
              threeBet: 1,
              foldTo3BetOpp: 2,
              foldTo3Bet: 1,
              betCheckedToOpp: 6,
              betCheckedTo: 2,
              foldToBetOpp: 5,
              foldToBet: 2,
              riverCallOpp: 2,
              riverCall: 1,
            })
          );
    };
    const profile = replayProfiles('cash').find((p) => p.live)!;
    /** Everything a decision returns and every receipt it fires, its own clock readings aside. */
    const bytesOf = (st: Spot, opts: Record<string, unknown>): string[] =>
      // the first look fills caches whose receipts fire once a process: it is made and not compared
      [SEEDS[0]!, ...SEEDS]
        .map((seed) => {
          HorseMind.reset();
          remember(st);
          enableBrainTelemetry();
          drainFires();
          seedFastRandom(seed);
          const d = HorseLogic.decide(st.hero, st.gs, profile.style, profile.mods, {
            ...LIVE,
            telemetry: true,
            observeMind: false,
            ...opts,
          } as never);
          const fires = drainFires()
            .map((f) => `${f.feature}=${f.fires}`)
            .sort();
          return JSON.stringify([withoutMeasurements(d), fires], (k, v) =>
            k === 'thinkTime' ? 0 : v
          );
        })
        .slice(1);
    const NODES: [string, () => Spot, string, string | null][] = [
      ['PLO4 cash', () => spots(PLO4_CASH)[0]!, OMAHA, 'omaha_opponent_people_averages_read'],
      [
        'Hold’em cash after the flop',
        () => asHoldem(spots(PLO4_CASH)[0]!),
        CASH,
        'holdem_cash_opponent_people_averages_read',
      ],
      [
        'Hold’em tournament',
        () => asHoldem(spots(PLO4_CASH)[0]!, true),
        TOURNAMENT,
        'holdem_tournament_opponent_people_averages_read',
      ],
      ['PLO6 cash', () => spots(PLO6_CASH)[0]!, OMAHA, null],
    ];
    afterEach(() => HorseMind.reset());

    it.each(NODES)(
      '%s: only true turns it on, only its own option reaches it, and the receipt names it',
      (_name, node, option, receipt) => {
        const off = bytesOf(node(), {});
        expect(off.join()).not.toMatch(/people_averages/);
        for (const v of [false, 'true', 1]) expect(bytesOf(node(), { [option]: v })).toEqual(off);
        const others = Object.fromEntries(
          [CASH, TOURNAMENT, OMAHA].filter((o) => o !== option).map((o) => [o, true])
        );
        expect(bytesOf(node(), others)).toEqual(off);
        const people = bytesOf(node(), { [option]: true });
        if (receipt) for (const b of people) expect(b).toContain(`${receipt}=1`);
        else expect(people).toEqual(off);
      },
      120_000
    );

    it('HOLD’EM CASH BEFORE THE FLOP: every decision of two real hands is the same bytes with every option on', () => {
      let nodes = 0;
      let wouldRead = 0;
      for (const fx of [PLO4_CASH, PLO4_CASH_RERAISED])
        for (const st of spots(fx, 'preflop')) {
          const spot = asHoldem(st);
          const off = bytesOf(spot, {});
          expect(bytesOf(spot, ALL), `node of seat ${spot.hero.seat}`).toEqual(off);
          nodes++;
          // the control: the same spot as a tournament reads the averages, so the law is not empty
          const trn = asHoldem(structuredClone(st), true);
          if (bytesOf(trn, ALL).join().includes('people_averages_read')) wouldRead++;
        }
      expect(nodes).toBe(14);
      expect(wouldRead).toBeGreaterThanOrEqual(7);
    }, 240_000);

    it.each(NODES)(
      '%s: the same decision whoever is a person and whoever is a Horse',
      (_name, node, option) => {
        const marked = (horse: boolean) => {
          const st = node();
          for (const p of st.gs.players)
            if (p.seat !== st.hero.seat) (p as { is_horse?: boolean }).is_horse = horse;
          return bytesOf(st, { [option]: true });
        };
        expect(marked(true)).toEqual(marked(false));
      },
      120_000
    );

    it('a decision costs under 2x', () => {
      const st = spots(PLO4_CASH)[0]!;
      const cost = measureRelativeCost(
        () => bytesOf(st, { [OMAHA]: true }),
        () => bytesOf(st, {}),
        { settle: true }
      );
      console.info(`[people averages] decision cost ratio ${cost.ratio.toFixed(2)} (limit 2)`);
      expect(cost.settled, 'the reading never settled, so it is no result').toBe(true);
      expect(cost.ratio).toBeLessThan(2);
    }, 120_000);
  });
});

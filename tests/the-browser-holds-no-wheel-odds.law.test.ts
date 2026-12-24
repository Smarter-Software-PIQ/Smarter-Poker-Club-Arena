/**
 * LAW - the browser holds no wheel odds and no price of any game, under any contract.
 *
 * Owner ruling 2026-12-22: "you don't need to show the odds of the game. thats
 * internal use only." Taking the words off the pages left the numbers behind them:
 * the published bundle carried the full weights of wheel contracts 4, 5 and 6, and
 * the receipts of contracts 1 to 6 answered with theirs.
 *
 * On 2026-12-24 Dan had the rest removed: the return a Crash round is priced from, and
 * every sum that turns a roll into a crash point with it. They live with the proofs in
 * tests/helpers/crashDraw.ts. The same day the ladder sums, the crossing chances and the
 * coin thresholds of Mines and Donkey Cross went to tests/helpers/choiceLaw, and the
 * operator page lost its fixed return: it ships in the same public files.
 *
 * This builds the Diamond Spins pages the way a browser receives them and reads the
 * result, so a weight that comes back by any route (an import, a copied table, a
 * helper) fails here. The answers themselves are held by the
 * server half's own SQL proof (diamond-spins-send-no-odds).
 */
import { build } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  WHEEL_V4_FOLLOW,
  WHEEL_V4_UPGRADE_WEIGHTS,
  WHEEL_V4_WEIGHTS,
} from './helpers/wheelDraw/wheelV4Model';
import { WHEEL_V5_NON_GAME_BASE, WHEEL_V5_WEIGHTS } from './helpers/wheelDraw/wheelV5Model';
import { ROAD_LADDERS } from './helpers/choiceLaw/diamondChoiceMath';
import { WHEEL_V6_NON_GAME_BASE, WHEEL_V6_WEIGHTS } from './helpers/wheelDraw/wheelV6Model';

const ROOT = join(__dirname, '..');
const TABLES: Record<string, readonly number[]> = {
  'contract 4': WHEEL_V4_WEIGHTS,
  'contract 4 Upgrade': WHEEL_V4_UPGRADE_WEIGHTS,
  'contract 4 after a spin': WHEEL_V4_FOLLOW[0],
  'contract 5': WHEEL_V5_WEIGHTS,
  'contract 5 base': WHEEL_V5_NON_GAME_BASE,
  'contract 6': WHEEL_V6_WEIGHTS,
  'contract 6 base': WHEEL_V6_NON_GAME_BASE,
};
/** Every number in the text, in order: 1e3 and 1_000 are how a minifier may write 1000. */
const numbers = (text: string) =>
  ` ${(text.replace(/(\d)_(?=\d)/g, '$1').match(/\d+(?:\.\d+)?(?:e\d+)?/g) ?? []).map(Number).join(' ')} `;
const holds = (text: string, table: readonly number[]) =>
  numbers(text).includes(` ${table.join(' ')} `);

/** Every Diamond Spins page a browser can be sent: the players', the published test page's
 * (src/diamond-test.tsx) and the operators', which ships in the same public files. */
const PAGES = [
  ...readdirSync(join(ROOT, 'src/pages'))
    .filter((f) => /^Diamond\w+Page\.tsx$/.test(f))
    .map((f) => `./src/pages/${f}`),
  './src/pages/club/ClubDiamondGamesOperationsPage.tsx',
  './src/pages/club/ClubWheelOperationsPage.tsx',
];
/**
 * What gives the Crash law away, as text a build cannot help keeping: the shares and
 * limits it is priced with, and contract 6's flight bands. `n` is a BigInt's mark.
 */
const CRASH_LAW: Record<string, RegExp> = {
  'the 5% over the guarantee': /\b105n\b/,
  'the 2.9x lift of contract 5': /\b1650000n\b|\b165e4n?\b/,
  'the 0.80 return of the older contracts': /\b800000\b|\b8e5\b/,
  'the least return of contract 5': /\b950000\b|\b95e4\b/,
  'the most return of contract 5': /\b1200000\b|\b12e5\b/,
  'the flight bands of contract 6': /1500\D+3500\D+300\D+499/,
};
/** What gives the Mines and Donkey Cross law away: its shares, coins and exact units. */
const CHOICE_LAW: Record<string, RegExp> = {
  'the coins of contracts 6 to 8': /224\s*:\s*128|<\s*224\b/,
  'the chances of contract 8': /\b7n\s*\*\*\s*3n|\b343n\b|\b8n\s*\*\s*next/,
  'the 0.80 return of a rung': /\*\s*4n\s*-|\*\s*4n,\s*5n/,
  'the first street over the guarantee': /\b21n\s*\*/,
  'the odds of a street': /87\.5\D+12\.5/,
};
/** The ladders of the retired roads: a round of one paints its own prizes. */
const LADDERS: Record<string, readonly number[]> = {
  'the first road': ROAD_LADDERS.road,
  'the steady road': ROAD_LADDERS.steady,
  'the bold road': ROAD_LADDERS.bold,
  'the extreme road': ROAD_LADDERS.extreme,
};
const CHOICE_FILES = ['diamondChoiceMath', 'choiceProgressiveGuarantee', 'roadCoin'];
let bundle = '';
let choiceLaw = '';
let law = '';

const bundled = (contents: string) =>
  build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true,
    write: false,
    outdir: 'unused',
    format: 'esm',
    jsx: 'automatic',
    packages: 'external',
    alias: { '@arena-display': join(ROOT, 'src/lib/arenaDisplay') },
    plugins: [
      {
        // Public files are asked for by path at run time; they are no part of a bundle.
        name: 'public-files',
        setup: (b) => {
          b.onResolve({ filter: /^\// }, (a) =>
            a.kind === 'entry-point' || a.path.startsWith(ROOT)
              ? null
              : { path: a.path, external: true }
          );
        },
      },
    ],
    define: { 'import.meta.env': '{}' },
    loader: Object.fromEntries(
      ['.png', '.webp', '.svg', '.jpg', '.mp3', '.woff2', '.css'].map((e) => [e, 'empty'])
    ),
  }).then((out) => out.outputFiles.map((f) => f.text).join('\n'));

beforeAll(async () => {
  bundle = await bundled(PAGES.map((p, n) => `export * as page${n} from '${p}';`).join('\n'));
  law = await bundled(`export * from './tests/helpers/crashDraw';`);
  choiceLaw = await bundled(
    CHOICE_FILES.map((f, n) => `export * as l${n} from './tests/helpers/choiceLaw/${f}';`).join(
      '\n'
    )
  );
}, 60_000);

describe('the browser holds no wheel odds', () => {
  it('reads the real pages, and would see a table if one were there', () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(7);
    expect(bundle).toContain('The Wheel Award Could Not Be Confirmed');
    for (const table of Object.values(TABLES)) {
      expect(table.length).toBeGreaterThanOrEqual(8);
      expect(holds(`${bundle}\nvar w=[${table.join(',')}]`, table)).toBe(true);
    }
  });

  it.each(Object.entries(TABLES))(
    'the built pages do not hold the weights of %s',
    (_name, table) => {
      expect(holds(bundle, table)).toBe(false);
    }
  );

  it.each(Object.entries(CRASH_LAW))('nor %s, which prices a Crash round', (_name, mark) => {
    // The law itself, built the same way, shows it: the mark would be seen.
    expect(law).toMatch(mark);
    expect(bundle).not.toMatch(mark);
  });

  it('nor any function of the Crash law, by the name it is proven under', () => {
    const names = [
      ...readFileSync(join(ROOT, 'tests/helpers/crashDraw.ts'), 'utf8').matchAll(
        /^export (?:async )?(?:const|function) (\w+)/gm
      ),
    ]
      .map((m) => m[1])
      // The floors before contract 7 are fixed figures every receipt states.
      .filter((name) => name !== 'crashPointFloorCents');
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) {
      expect(law, name).toMatch(new RegExp(`\\b${name}\\b`));
      expect(bundle, name).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it.each(Object.entries(CHOICE_LAW))('nor %s of Mines and Donkey Cross', (_name, mark) => {
    expect(choiceLaw).toMatch(mark);
    expect(bundle).not.toMatch(mark);
  });

  it.each(Object.entries(LADDERS))('nor the ladder of %s', (_name, ladder) => {
    expect(holds(choiceLaw, ladder)).toBe(true);
    expect(holds(bundle, ladder)).toBe(false);
  });

  it('nor any function of their law, by the name it is proven under', () => {
    const exported = (file: string) =>
      [
        ...readFileSync(join(ROOT, file), 'utf8').matchAll(
          /^export (?:async )?(?:const|function) (\w+)/gm
        ),
      ].map((m) => m[1]);
    // `choose` is also a word the pages say to a player.
    const names = CHOICE_FILES.flatMap((f) => exported(`tests/helpers/choiceLaw/${f}.ts`)).filter(
      (name) => name !== 'choose'
    );
    expect(names).toEqual(
      expect.arrayContaining(['minePrizeV5', 'roadProbabilityV5', 'roadSurvives', 'roadCoinPrizes'])
    );
    expect(names.length).toBeGreaterThan(15);
    for (const name of names) {
      expect(choiceLaw, name).toMatch(new RegExp(`\\b${name}\\b`));
      // (`.ts`: the bundler names a file of the page's own in a comment.)
      expect(bundle, name).not.toMatch(new RegExp(`\\b${name}\\b(?!\\.ts)`));
    }
  });

  it('nor a return the operator page was not told by the server', () => {
    expect(bundle).not.toMatch(/DESIGNED_RETURN|DESIGNED_RTP/);
    expect(readFileSync(join(ROOT, 'src/utils/diamondDesignedReturn.ts'), 'utf8')).not.toMatch(
      /return\s+0?\.\d/
    );
    // Nor the cap a guarantee is kept under, which says something of the return.
    expect(readFileSync(join(ROOT, 'src/utils/diamondBonusPayout.ts'), 'utf8')).not.toMatch(
      /\*\s*0?\.8\b/
    );
  });

  it('nor anything that works out a chance for a player', () => {
    expect(bundle).not.toMatch(
      /PLINKO_SLOT_WEIGHTS|crashInstantChance|crashMissChance|crashAverageMultiplier|awardInstantCrashChances|awardAverageCrash|choiceNextOdds|MainWeights/
    );
  });

  it('no source file brings the draw models back', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? walk(join(dir, e.name))
          : /\.tsx?$/.test(e.name)
            ? [join(dir, e.name)]
            : []
      );
    const found = walk(join(ROOT, 'src')).filter((f) => {
      const text = readFileSync(f, 'utf8');
      return (
        /from '[^']*(wheelV\dModel|helpers\/(wheelDraw|crashDraw|choiceLaw))/.test(text) ||
        Object.values(TABLES).some((t) => holds(text, t))
      );
    });
    expect(found).toEqual([]);
  });
});

/**
 * LAW - the browser holds no wheel odds, under any contract.
 *
 * Owner ruling 2026-12-22: "you don't need to show the odds of the game. thats
 * internal use only." Taking the words off the pages left the numbers behind them:
 * the published bundle carried the full weights of wheel contracts 4, 5 and 6, and
 * the receipts of contracts 1 to 6 answered with theirs.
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

const PAGES = readdirSync(join(ROOT, 'src/pages')).filter((f) => /^Diamond\w+Page\.tsx$/.test(f));
let bundle = '';

beforeAll(async () => {
  const out = await build({
    stdin: {
      contents: PAGES.map((p) => `export * as ${p.slice(0, -4)} from './src/pages/${p}';`).join(
        '\n'
      ),
      resolveDir: ROOT,
    },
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
  });
  bundle = out.outputFiles.map((f) => f.text).join('\n');
}, 60_000);

describe('the browser holds no wheel odds', () => {
  it('reads the real pages, and would see a table if one were there', () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(5);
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
        /wheelV\dModel|helpers\/wheelDraw/.test(text) ||
        Object.values(TABLES).some((t) => holds(text, t))
      );
    });
    expect(found).toEqual([]);
  });
});

// E2E_ECO_READONLY=1 npx playwright test tests/e2e/card-squeeze-visual-regression.spec.ts -g "river peel pixels" --project=chromium
// Compare the actual pixels of sibling ranks at identical pixel coordinates in the same browser.
// No stored platform-specific antialiasing baseline, server or player accounts.
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

const groups = ['A23', '45', '678', '9T', 'JQK'];
const ranks = groups.join('');
const width = 100;
const height = 140;
const decks = ['4color', '2color', 'colorblind'];

export function registerRiverPeelPixels() {
  test('river peel pixels conceal every rank within its hint group at five drag positions', async ({
    page,
  }, info) => {
    // Keep account access outside the fixture. The component receives each
    // explicit deck and uses its real CardBack, RiverPeelFace and fold.
    const script = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import {createRoot} from 'react-dom/client';
          import {flushSync} from 'react-dom';
          import {RiverPeel} from './src/components/table/RiverPeel';
          const root = createRoot(document.getElementById('root'));
          window.paint = (ranks) => flushSync(()=>root.render(
            ${JSON.stringify(decks)}.flatMap(deckStyle =>
              [...'shcd'].flatMap(suit => [...ranks].map((rank, i) =>
                <RiverPeel key={deckStyle+suit+i} card={{suit,rank}} state="drag"
                  durationMs={3000} deckStyle={deckStyle} simple={suit !== 's'} />
              ))
            )
          ));
          window.paint('${ranks}');
        `,
      },
      plugins: [
        {
          name: 'offline-account',
          setup(ctx) {
            ctx.onLoad({ filter: /\/hooks\/useDeckStyle\.ts$/ }, () => ({
              contents:
                "export const useDeckStyle = () => '4color'; export const getDeckStyle = useDeckStyle;",
            }));
            ctx.onLoad({ filter: /\/utils\/errorReporter\.ts$/ }, () => ({
              contents: 'export const reportError = console.error;',
            }));
          },
        },
      ],
      bundle: true,
      write: false,
      format: 'iife',
      loader: { '.css': 'empty' },
      define: { 'import.meta.env': '{"BASE_URL":"/"}', 'process.env.NODE_ENV': '"production"' },
    });
    const css = ['CardImage', 'RiverPeel']
      .map((name) => readFileSync('src/components/table/' + name + '.css', 'utf8'))
      .join('\n');
    const rows = decks.length * 4;
    await page.setViewportSize({ width: width * ranks.length, height: height * rows });
    const unexpected: string[] = [];
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.href === 'https://peel.test/')
        return route.fulfill({
          contentType: 'text/html',
          body: `<meta name="viewport" content="width=device-width"><style>${css}
        body {margin:0}
        #root {display:grid;grid-template-columns:repeat(${ranks.length},${width}px)}
        .river-peel {position:relative;translate:none;width:${width}px;overflow:hidden}
        .river-peel :is(.river-peel__clock,.river-peel__action,.river-peel__caption){display:none}
        .river-peel * {animation:none!important;transition:none!important}
        </style><div id="root"></div>`,
        });
      if (url.href === 'https://peel.test/cards/backs/table/classic_blue.webp')
        return route.fulfill({
          path: 'public/cards/backs/table/classic_blue.webp',
          contentType: 'image/webp',
        });
      // Every royal borrows this one robe, whatever card was dealt. Any other
      // face request would name the card, and is reported below.
      const robe = /^\/cards\/(4color|2color)\/spades_k\.webp$/.exec(url.pathname);
      if (robe)
        return route.fulfill({
          path: `public/cards/${robe[1]}/spades_k.png`,
          contentType: 'image/png',
        });
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.goto('https://peel.test/');
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await expect(page.locator('.river-peel__face')).toHaveCount(rows * ranks.length);
    await page.evaluate(async () => {
      const image = new Image();
      image.src = '/cards/backs/table/classic_blue.webp';
      await image.decode();
      await document.fonts.ready;
      await Promise.all(
        ['4color', '2color'].map((deck) => {
          const robe = new Image();
          robe.src = `/cards/${deck}/spades_k.webp`;
          return robe.decode();
        })
      );
      document.querySelectorAll<HTMLElement>('.river-peel').forEach((el, i) => {
        const reverse = Math.floor(i / 13) % 2 === 1;
        // A held pointer bypasses the decorative release spring, including
        // the shadow and rim pseudo-elements, just as at the real table.
        el.dataset.moving = 'on';
        el.dataset.edge = reverse ? 'right' : 'left';
        el.dataset.corner = reverse ? 'bottom' : 'top';
      });
    });
    for (const pct of [0, 25, 50, 75, 100]) {
      const paint = async (values: string) => {
        await page.evaluate(
          ({ p, values }) => {
            document.body.style.setProperty('--peel', String(p / 100));
            (window as Window & { paint?: (ranks: string) => void }).paint!(values);
          },
          { p: pct, values }
        );
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 250)))
        );
        return page.screenshot({ scale: 'css' });
      };
      const shot = await paint(ranks);
      // Use the first rank in each family as a reference for every member.
      // At rest all groups must be indistinguishable from an ace. Repainting
      // in place avoids subpixel differences at adjacent compositing tiles.
      const reference = await paint(
        (pct === 0 ? [ranks] : groups).map((g) => g[0].repeat(g.length)).join('')
      );
      const expected = await sharp(reference).removeAlpha().raw().toBuffer();
      await info.attach('peel-' + pct + '.png', { body: shot, contentType: 'image/png' });
      const { data, info: frame } = await sharp(shot)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(frame.width).toBe(width * ranks.length);
      expect(frame.height).toBe(height * rows);
      if (!data.equals(expected)) {
        await info.attach('expected-' + pct + '.png', {
          body: reference,
          contentType: 'image/png',
        });
        const first = data.findIndex((v, i) => v !== expected[i]);
        const pixel = Math.floor(first / frame.channels);
        throw Error(
          'Rank leak at ' +
            pct +
            '% pixel ' +
            (pixel % frame.width) +
            ',' +
            Math.floor(pixel / frame.width) +
            ' channel delta ' +
            (data[first] - expected[first])
        );
      }
      // Distinct families must differ visibly from each other, not just
      // match a blank, broken or permanently covered reference.
      if (pct < 50) continue;
      for (let y = 0; y < rows; y++) {
        for (let i = 1; i < groups.length; i++) {
          const a = ranks.indexOf(groups[i - 1][0]) * width;
          const b = ranks.indexOf(groups[i][0]) * width;
          let ink = 0;
          for (let py = 0; py < height; py++) {
            const start = (y * height + py) * frame.width;
            for (let px = 0; px < width; px++) {
              const first = (start + a + px) * frame.channels;
              const second = (start + b + px) * frame.channels;
              // Every supported suit contrasts with white in at least one channel.
              for (let c = 0; c < 3; c++) {
                if (Math.abs(data[first + c] - data[second + c]) > 64) {
                  ink++;
                  break;
                }
              }
            }
          }
          expect(
            ink,
            'missing family ' + groups[i] + ' row ' + y + ' at ' + pct + '%'
          ).toBeGreaterThan(20);
        }
      }
    }
    expect(unexpected).toEqual([]);
  });
}

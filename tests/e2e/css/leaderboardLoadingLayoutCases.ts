import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

/**
 * Let a held read answer. The page paints its loading line before the effect
 * that asks for the data has run (WebKit shows the gap), so wait for the ask.
 */
async function release(page: Page, name: 'releaseMemberships' | 'releaseRankings') {
  await page.waitForFunction((key) => typeof (window as any)[key] === 'function', name);
  await page.evaluate((key) => (window as any)[key](), name);
}

/** Where the controls under the board stand, read until they stop moving. */
async function settledControls(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const tops: number[] = [];
    for (let reading = 0; reading < 60; reading += 1) {
      const deck = document.querySelector('.lb-secondary-deck')!;
      tops.push(Math.round(deck.getBoundingClientRect().top + window.scrollY));
      if (tops.length >= 5 && new Set(tops.slice(-5)).size === 1) return tops;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the controls never settled: ${tops.join(', ')}`);
  });
}

export function registerLeaderboardLoadingLayoutCases() {
  test.describe('leaderboard loading layout', () => {
    // Reuse the real board bundle within each browser. Concurrent 1440px
    // renders on high-DPI WebKit starved each other's clicks and screenshots
    // in run 52435480208. Each case still has its own page, timeout and retry.
    test.describe.configure({ mode: 'default' });
    let script: string, css: string;
    test.beforeAll(async () => {
      // Real page, styles, React and router; only external reads and unrelated dialogs are isolated.
      const stubs: Record<string, string> = {
        usePlayerPreference: `import {useState} from 'react';export const usePlayerPreference=(_name,initial)=>useState(initial);`,
        useAuthUser: `const user={id:'layout-viewer'};export const useAuthUser=()=>({user,isHydrating:false});`,
        useVisibilityRefresh: `export const useVisibilityRefresh=()=>({isRefreshing:false});`,
        ClubsService: `export const getUserMemberships=()=>new Promise(resolve=>{window.releaseMemberships=()=>resolve([1,2,3].map(i=>({club_id:'club-'+i,role:'player',club:{id:'club-'+i,name:window.wideClubNames && i===2?'North Valley Championship Players Association':'Club '+i,slug:window.wideClubNames?'north-valley-society-11192':null,club_id:'10000'+i}})));});`,
        LeaderboardService: `const rows=Array.from({length:window.leaderboardFixtureRows??3},(_,i)=>i+1).map(i=>({rank:i,userId:'viewer-'+i,username:'Player '+i,value:100-i,metric:'profit',change:null,totalRanked:100,baselineDate:'2026-10-19'}));export const LeaderboardService={getClubLeaderboard:()=>window.holdRankings?new Promise(resolve=>{window.releaseRankings=()=>resolve(rows);}):Promise.resolve(rows),getGlobalLeaderboard:async()=>rows,getClubTournamentStats:async()=>Array.from({length:50},(_,i)=>({userId:'viewer-'+(i+1),username:'Player '+(i+1),tournamentsPlayed:40-i%7,wins:i%4,finalTables:i%9,itmFinishes:i%12,totalPrizes:900-i*9,roi:12.5-i,biggestWin:300-i})),getUserRank:async()=>({rank:1,total:100,value:100}),getGlobalUserRank:async()=>null,getOwnWeekTotals:async()=>{const day=864e5,now=Date.now(),iso=n=>new Date(now-n*day).toISOString().slice(0,10);const row=v=>({clubId:'club-1',hands:v*10,won:Math.max(0,v),lost:Math.max(0,-v),tournamentsWon:0,bigBlinds:Math.abs(v)*5});return {today:iso(0),snapshots:[1000,1040,1015,1060,1120,1090,1150].map((v,i)=>({...row(v),date:iso(6-i)})),live:[row(1180)]};},getPeriodWindow:async()=>({start_date:'2026-10-19',end_date:'2026-10-26'}),getLeaderboardSettlementStatus:async()=>({program:null}),getManageableRewardContexts:async()=>[],getLeaderboardRewardSetup:async()=>({club_id:'club-1',can_manage:true,setup_complete:false}),getRewardProgramHistory:async()=>[]};`,
        unionBoardsService: `const none=async()=>[];export const unionBoardsService={points:none,newPlayers:none,weeklyPlay:none};`,
        Toast: `const toast={error(){},success(){},info(){},warning(){}};export const useToast=()=>toast;`,
        MasterBus: `export const masterBus={subscribeDebounced:()=>()=>{}};`,
        errorReporter: `export const reportError=()=>{};`,
        /* The page marks noted players; the note feed needs a live bus, which this
           fixture does not have, and the marker is not what this case measures. */
        useNoteMarkerLookup: `export const useNoteMarkerLookup=()=>()=>null;`,
        LeaderboardPrizeWizard: `export const LeaderboardPrizeWizard=()=>null;`,
        LeaderboardSettlementCard: `export const LeaderboardSettlementCard=()=>null;`,
        PlayerAvatar: `export const PlayerAvatar=()=>null;`,
      };
      const result = await build({
        stdin: {
          contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter} from 'react-router-dom';import './src/styles/animations.css';import Page from './src/pages/LeaderboardPage';createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter,null,React.createElement(Page)));`,
          resolveDir: process.cwd(),
          loader: 'tsx',
        },
        // Bundle the mast, metric and chrome artwork with the real page styles.
        loader: { '.webp': 'dataurl' },
        bundle: true,
        write: false,
        outdir: 'fixture-output',
        format: 'iife',
        jsx: 'automatic',
        alias: { '@arena-display': resolve('src/lib/arenaDisplay') },
        define: {
          'process.env.NODE_ENV': '"production"',
          'import.meta.env': '{"BASE_URL":"https://layout.test/"}',
        },
        plugins: [
          {
            name: 'owned-layout-reads',
            setup(builder) {
              builder.onResolve({ filter: /^\/assets\// }, (args) => ({
                path: args.path,
                external: true,
              }));
              builder.onResolve(
                {
                  filter:
                    /(?:usePlayerPreference|useAuthUser|useVisibilityRefresh|ClubsService|LeaderboardService|unionBoardsService|Toast|MasterBus|errorReporter|useNoteMarkerLookup|LeaderboardPrizeWizard|LeaderboardSettlementCard|PlayerAvatar)$/,
                },
                (args) => {
                  const name = args.path.split('/').pop()!;
                  return stubs[name] ? { path: name, namespace: 'fixture' } : undefined;
                }
              );
              builder.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
                contents: stubs[args.path],
                resolveDir: process.cwd(),
                loader: 'js',
              }));
            },
          },
        ],
      });
      script = result.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
      css = result.outputFiles.find((f) => f.path.endsWith('.css'))!.text;
    });

    // setContent has no public/ origin. Serve the real hero and medallions
    // so the fixture measures decoded artwork rather than broken-image boxes.
    test.beforeEach(async ({ page }) => {
      for (const asset of [
        'assets/promotions/promo-banner-leaderboards-v1.webp',
        'rewards/daily-v2/rivercrest.webp',
        'rewards/daily-v2/analyst.webp',
      ]) {
        await page.route('https://layout.test/' + asset, (route) =>
          route.fulfill({ path: resolve('public', asset) })
        );
      }
    });

    test('typing through empty, broad and single results keeps the virtual rows valid', async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setContent(`<style>${css}</style><div id="root"></div>`);
      await page.evaluate(() => {
        (window as any).leaderboardFixtureRows = 100;
      });
      await page.addScriptTag({ content: script });
      await release(page, 'releaseMemberships');
      const search = page.getByLabel('Search Players', { exact: true });
      await expect(page.locator('.leaderboard-entry').first()).toBeAttached();
      for (const tab of ['Rankings', 'Tournament Stats']) {
        if (tab === 'Tournament Stats')
          await page.getByRole('tab', { name: tab, exact: true }).click();
        await search.fill('Absent');
        await expect(page.getByText('No Players Match Your Search.')).toBeVisible();
        await search.selectText();
        await search.pressSequentially('Player 49');
        await expect(page.locator('.lb-search-count')).toHaveText(
          tab === 'Rankings' ? '1 Of 100' : '1 Of 50'
        );
        await expect(page.getByText('Player 49', { exact: true }).first()).toBeAttached();
        await search.fill('');
      }
      expect(errors).toEqual([]);
    });

    for (const width of [375, 393, 430, 1440]) {
      test(`delayed leaderboard membership does not move its controls at ${width}px`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(
          `<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style><div id="root"></div>`
        );
        await page.addScriptTag({ content: script });
        await expect(page.getByText('Loading Your Clubs...', { exact: true })).toBeVisible();
        const positions = () =>
          page.evaluate(() =>
            Object.fromEntries(
              ['.lb-control-deck', '.lb-period-group', '#leaderboard-content-panel'].map(
                (selector) => {
                  const r = document.querySelector(selector)!.getBoundingClientRect();
                  return [selector, { top: r.top, height: r.height }];
                }
              )
            )
          );
        const progress = page.locator('.lb-standing-progress');
        await expect(progress).toBeHidden();
        await expect(progress.getByRole('progressbar')).toHaveCount(0);
        if (width <= 480) {
          const reservedLines = await page
            .locator('.lb-standing-name')
            .evaluate(
              (name) =>
                name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)
            );
          expect(reservedLines).toBeGreaterThanOrEqual(1.95);
        }
        const before = await positions();
        await info.attach(`leaderboard-before-${width}.png`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await release(page, 'releaseMemberships');
        await expect(page.getByRole('combobox', { name: 'Club' })).toBeVisible();
        await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
        await expect(progress.getByRole('progressbar')).toBeVisible();
        const after = await positions();
        await info.attach(`leaderboard-after-${width}.png`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await info.attach(`leaderboard-loading-${width}.json`, {
          body: JSON.stringify({ before, after }),
          contentType: 'application/json',
        });
        for (const selector of Object.keys(before))
          expect(
            Math.abs(after[selector].top - before[selector].top),
            selector
          ).toBeLessThanOrEqual(1);
        // A short selected club can have a much wider unselected sibling.
        // Both the masthead and rankings must stay inside the body track.
        await page.getByRole('combobox', { name: 'Club' }).evaluate((select) => {
          (select as HTMLSelectElement).add(new Option('Unselected championship club '.repeat(5)));
        });
        const right = await page
          .locator('.club-page-body')
          .evaluate((el) => el.getBoundingClientRect().right);
        for (const selector of ['.lb-club-pill', '.lb-dashboard-grid', '.lb-secondary-deck']) {
          const edge = await page
            .locator(selector)
            .evaluate((el) => el.getBoundingClientRect().right);
          expect(edge, selector).toBeLessThanOrEqual(right + 1);
        }
        // A wide ranking must never size the separate controls track.
        await page.locator('#leaderboard-content-panel').evaluate((panel) => {
          panel.style.minWidth = '640px';
        });
        const global = page.getByRole('button', { name: 'Global', exact: true });
        await global.click({ trial: true });
        const bounds = await global.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => window.innerWidth)).toBe(width);
        const board = await page.locator('.club-page-section').first().boundingBox();
        expect(board!.width).toBeLessThanOrEqual(Math.min(1200, width));
      });
    }

    // A native select sizes itself to the longest option, even when another club
    // is selected. A long club code beside it must not widen the entire board.
    for (const width of [375, 393, 430]) {
      test(`long club options keep both scopes reachable over the prize dock at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(
          `<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;--bottom-nav-stack-base:0px}${css}</style><div id="root"></div>`
        );
        await page.evaluate(() => {
          Object.assign(window, { wideClubNames: true, leaderboardFixtureRows: 50 });
        });
        await page.addScriptTag({ content: script });
        await release(page, 'releaseMemberships');
        await expect(page.locator('.lb-load-more')).toContainText('50 Of 100');
        await expect(page.locator('.lb-sticky-prize-bar')).toBeVisible();
        await settledControls(page);
        expect(await page.evaluate(() => window.innerWidth)).toBe(width);
        for (const selector of [
          '.lb-club-pill',
          '.lb-dashboard-grid',
          '.lb-secondary-deck',
          '.scope-toggle',
        ]) {
          const rect = await page.locator(selector).boundingBox();
          expect(rect!.x, selector).toBeGreaterThanOrEqual(0);
          expect(rect!.x + rect!.width, selector).toBeLessThanOrEqual(width);
        }
        for (const name of ['My Clubs', 'Global', 'My Clubs']) {
          const scope = page.getByRole('button', { name, exact: true });
          await scope.click();
          await expect(scope).toHaveAttribute('aria-pressed', 'true');
          await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
        }
      });
    }

    // The live check (routes/leaderboard-console.spec.ts) reads the browser's
    // own layout-shift score after publication. This reads the same score, for
    // a full board and for a new club's empty one arriving in the same stages,
    // before the change can merge.
    for (const [rows, board] of [
      [50, 'a full board'],
      [0, 'an empty board'],
    ] as const)
      for (const width of [375, 393, 430, 1440]) {
        test(`${board} arriving does not push the page around at ${width}px`, async ({
          page,
        }, info) => {
          await page.setViewportSize({ width, height: 900 });
          await page.setContent(
            `<style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style><div id="root"></div>`
          );
          await page.evaluate((count) => {
            const w = window as any;
            w.leaderboardFixtureRows = count;
            w.holdRankings = true;
            w.shifts = [];
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries() as any[])
                w.shifts.push({
                  value: entry.value,
                  moved: entry.sources.map((source: any) => ({
                    what: source.node?.className || source.node?.nodeName,
                    from: Math.round(source.previousRect.top),
                    to: Math.round(source.currentRect.top),
                    height: [source.previousRect.height, source.currentRect.height].map(Math.round),
                  })),
                });
            }).observe({ type: 'layout-shift', buffered: true });
          }, rows);
          await page.addScriptTag({ content: script });
          await expect(page.getByText('Loading Your Clubs...', { exact: true })).toBeVisible();
          await page.waitForTimeout(250);
          await release(page, 'releaseMemberships');
          await expect(page.getByText('Loading Rankings...', { exact: true })).toBeVisible();
          await page.waitForTimeout(250);
          await release(page, 'releaseRankings');
          await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
          await expect(
            rows > 0
              ? page.locator('.leaderboard-entry').first()
              : page.getByText('No Rankings Yet For This Period.', { exact: true })
          ).toBeVisible();
          await page.waitForTimeout(500);
          const shifts = await page.evaluate(() => (window as any).shifts);
          // On a wide screen the prizes belong directly under Your Standing. A long
          // board once stretched the row between them and carried them off screen.
          if (width >= 1024) {
            const gap = await page.evaluate(() => {
              const standing = document
                .querySelector('.lb-sidebar-standing')!
                .getBoundingClientRect();
              const prizes = document.querySelector('.lb-prize-program')!.getBoundingClientRect();
              return prizes.top - standing.bottom;
            });
            expect
              .soft(gap, 'prizes sit directly under the standing column')
              .toBeLessThanOrEqual(24);
          }
          await info.attach(`leaderboard-${rows}-rows-${width}.png`, {
            body: await page.screenshot({
              fullPage: true,
              path: process.env.LB_SHOTS
                ? `${process.env.LB_SHOTS}/${rows}-${width}.png`
                : undefined,
            }),
            contentType: 'image/png',
          });
          await info.attach(`leaderboard-shifts-${rows}-rows-${width}.json`, {
            body: JSON.stringify(shifts, null, 2),
            contentType: 'application/json',
          });
          const total = shifts.reduce((sum: number, shift: any) => sum + shift.value, 0);
          expect(total, JSON.stringify(shifts)).toBeLessThan(0.05);
        });
      }

    // The views, the scope and the period stepper stand under the board. A row
    // drawn past the end of the board covers them, and a click opens a player.
    for (const width of [375, 1440]) {
      test(`both views stay one press away under a full board at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(
          `<style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style><div id="root"></div>`
        );
        await page.evaluate(() => {
          (window as any).leaderboardFixtureRows = 50;
        });
        await page.addScriptTag({ content: script });
        await expect(page.getByText('Loading Your Clubs...', { exact: true })).toBeVisible();
        await release(page, 'releaseMemberships');
        const rankings = page.getByRole('tab', { name: 'Rankings' });
        const tournaments = page.getByRole('tab', { name: 'Tournament Stats' });
        await expect(page.locator('.leaderboard-entry').first()).toBeVisible();
        for (const [tab, row] of [
          [tournaments, '.tournament-stats-entry'],
          [rankings, '.leaderboard-entry'],
          [tournaments, '.tournament-stats-entry'],
        ] as const) {
          await settledControls(page);
          await tab.click();
          await expect(tab).toHaveAttribute('aria-selected', 'true');
          await expect(page.locator(row).first()).toBeVisible();
          await settledControls(page);
          await tab.scrollIntoViewIfNeeded();
          await settledControls(page);
          const overrun = await page.evaluate((selector) => {
            const rows = [...document.querySelectorAll(selector)];
            const last = Math.max(...rows.map((el) => el.getBoundingClientRect().bottom));
            const deck = document.querySelector('.lb-secondary-deck')!.getBoundingClientRect();
            return last - deck.top;
          }, row);
          expect(overrun, `${row} ends before the controls`).toBeLessThanOrEqual(0);
        }
      });
    }
  });
}

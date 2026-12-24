import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

export function registerLeaderboardLoadingLayoutCases() {
  test.describe('leaderboard loading layout', () => {
    let script: string, css: string;
    test.beforeAll(async () => {
      // Real page, styles, React and router; only external reads and unrelated dialogs are isolated.
      const stubs: Record<string, string> = {
        usePlayerPreference: `import {useState} from 'react';export const usePlayerPreference=(_name,initial)=>useState(initial);`,
        useAuthUser: `const user={id:'layout-viewer'};export const useAuthUser=()=>({user,isHydrating:false});`,
        useVisibilityRefresh: `export const useVisibilityRefresh=()=>({isRefreshing:false});`,
        ClubsService: `export const getUserMemberships=()=>new Promise(resolve=>{window.releaseMemberships=()=>resolve([1,2,3].map(i=>({club_id:'club-'+i,role:'player',club:{id:'club-'+i,name:'Club '+i,club_id:'10000'+i}})));});`,
        LeaderboardService: `const count=()=>window.leaderboardRows||3;const rowsOf=()=>Array.from({length:count()},(_,n)=>n+1).map(i=>({rank:i,userId:'viewer-'+i,username:'Player '+i,value:100-i,metric:'profit',change:null,totalRanked:100,baselineDate:'2026-10-19'}));const stats=()=>window.leaderboardRows?rowsOf().map(r=>({userId:r.userId,username:r.username,tournamentsPlayed:9,wins:1,finalTables:2,itmFinishes:3,totalPrizes:r.value,roi:1,biggestWin:5})):[];export const LeaderboardService={getClubLeaderboard:async()=>rowsOf(),getGlobalLeaderboard:async()=>rowsOf(),getClubTournamentStats:async()=>stats(),getUserRank:async()=>({rank:1,total:100,value:100}),getGlobalUserRank:async()=>null,getPeriodWindow:async()=>({start_date:'2026-10-19',end_date:'2026-10-26'}),getLeaderboardSettlementStatus:async()=>({program:null}),getManageableRewardContexts:async()=>[],getLeaderboardRewardSetup:async()=>({club_id:'club-1',can_manage:true,setup_complete:false}),getRewardProgramHistory:async()=>[]};`,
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
          contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter} from 'react-router-dom';import Page from './src/pages/LeaderboardPage';createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter,null,React.createElement(Page)));`,
          resolveDir: process.cwd(),
          loader: 'tsx',
        },
        bundle: true,
        write: false,
        outdir: 'fixture-output',
        format: 'iife',
        jsx: 'automatic',
        alias: { '@arena-display': resolve('src/lib/arenaDisplay') },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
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
                    /(?:usePlayerPreference|useAuthUser|useVisibilityRefresh|ClubsService|LeaderboardService|Toast|MasterBus|errorReporter|useNoteMarkerLookup|LeaderboardPrizeWizard|LeaderboardSettlementCard|PlayerAvatar)$/,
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

    for (const width of [375, 393, 430, 1440]) {
      test(`delayed leaderboard membership does not move its controls at ${width}px`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(
          `<style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style><div id="root"></div>`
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
        const before = await positions();
        await info.attach(`leaderboard-before-${width}.png`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await page.evaluate(() => (window as any).releaseMemberships());
        await expect(page.getByRole('combobox', { name: 'Club' })).toBeVisible();
        await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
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
      });
    }

    // 2026-12-24 (alert 463404): the redesigned rows carried a bottom margin.
    // Virtuoso sizes the list from each row's box, which leaves a margin out, so
    // the last rows ran 88px past the list and covered the view and scope buttons
    // under it. On a desktop, Rankings could not be clicked from Tournament Stats.
    for (const width of [393, 1440]) {
      test(`a full leaderboard never covers the buttons below it at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.setContent(
          `<style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style><div id="root"></div>`
        );
        await page.evaluate(() => ((window as any).leaderboardRows = 50));
        await page.addScriptTag({ content: script });
        await expect(page.getByText('Loading Your Clubs...', { exact: true })).toBeVisible();
        await page.evaluate(() => (window as any).releaseMemberships());
        const list = page.getByRole('tabpanel');
        await expect(list).toHaveAttribute('aria-busy', 'false');
        const lastRowPastTheList = async (row: string) => {
          await expect(async () => {
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            await expect(page.locator(row).filter({ hasText: 'Player 50' })).toBeVisible({
              timeout: 500,
            });
          }).toPass({ timeout: 10_000 });
          return page.evaluate((selector) => {
            const rows = [...document.querySelectorAll(selector)];
            const panel = document.querySelector('#leaderboard-content-panel')!;
            return (
              rows[rows.length - 1].getBoundingClientRect().bottom -
              panel.getBoundingClientRect().bottom
            );
          }, row);
        };
        expect(await lastRowPastTheList('.leaderboard-entry'), 'Rankings').toBeLessThanOrEqual(0);
        await page.getByRole('tab', { name: 'Tournament Stats' }).click({ timeout: 5_000 });
        expect(
          await lastRowPastTheList('.tournament-stats-entry'),
          'Tournament Stats'
        ).toBeLessThanOrEqual(0);
        await page.getByRole('tab', { name: 'Rankings' }).click({ timeout: 5_000 });
        await expect(page.getByRole('tab', { name: 'Rankings' })).toHaveAttribute(
          'aria-selected',
          'true'
        );
      });
    }
  });
}

/**
 * A HOOK THAT IMPORTS GameServer HAS ITS OWN BUDGET (2026-12-18).
 *
 * Importing GameServer pulls the whole engine graph (HorseFleetManager and
 * everything behind it). On a loaded CI runner that import alone can pass
 * Vitest's default 10 s hook timeout: CashRestartKeepsItsPlayers.test.ts
 * failed twice in a row on Server Engine shard 1 that way (PR #13695) while
 * passing in 6 s locally. GameServerRealtimeOwnership and
 * SynchronizedBreakDeadline already gave their hooks 60 s; two did not.
 *
 * Since 2026-12-25 the suite gives every hook HOOK_TIMEOUT_MS (vitest.config.ts,
 * pinned by theWaitBudgetFitsUnderTheCeiling.law.test.ts), so a hook that sets
 * nothing has that. This test fails when a beforeAll that imports GameServer
 * ends up with less than 60 s, by its own number or by the suite's.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_TIMEOUT_MS } from './testing/waitBudget.js';

const SRC = __dirname;

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...testFiles(p));
    else if (/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Each `beforeAll(async () => { ... })` body, closed at its own indentation, with the closing line. */
function beforeAllHooks(src: string): Array<{ body: string; close: string }> {
  const hooks: Array<{ body: string; close: string }> = [];
  const open = /^([ \t]*)beforeAll\(async \(\) => \{/gm;
  for (let m = open.exec(src); m; m = open.exec(src)) {
    const end = src.indexOf(`\n${m[1]}}`, m.index);
    if (end === -1) break;
    const closeEnd = src.indexOf('\n', end + 1);
    hooks.push({
      body: src.slice(m.index, end),
      close: src.slice(end + 1 + m[1].length, closeEnd === -1 ? undefined : closeEnd),
    });
  }
  return hooks;
}

describe('a hook that imports GameServer has its own budget', () => {
  it('every beforeAll that imports GameServer has at least 60 s', () => {
    const short: string[] = [];
    for (const file of testFiles(SRC)) {
      const src = readFileSync(file, 'utf8');
      for (const hook of beforeAllHooks(src)) {
        if (!/import\(['"](\.\.?\/)+GameServer\.js['"]\)/.test(hook.body)) continue;
        const m = hook.close.match(/^\},\s*([\d_]+)\s*\)/);
        const ms = m ? Number(m[1].replace(/_/g, '')) : HOOK_TIMEOUT_MS;
        if (ms < 60_000) short.push(file.slice(SRC.length + 1));
      }
    }
    expect(short).toEqual([]);
  });

  it('finds the hooks it guards', () => {
    const src = readFileSync(join(SRC, 'CashRestartKeepsItsPlayers.test.ts'), 'utf8');
    const hooks = beforeAllHooks(src).filter((h) => h.body.includes("import('./GameServer.js')"));
    expect(hooks).toHaveLength(1);
    expect(hooks[0].close).toMatch(/^\}(, [\d_]+)?\);/);
  });
});

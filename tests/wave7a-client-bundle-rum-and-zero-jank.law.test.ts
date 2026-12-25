/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LAW: Wave 7A — Client Bundle Splitting, Between-Hand RUM & Zero-Jank Gating
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Permanently pins the Wave 7A root-cause client optimizations:
 *   1. Three.js isolated in `vendor-three` manualChunk (out of `framePacer`).
 *   2. Law-safe module top-level `lazyWithRetry` code-splitting of heavy modals
 *      out of `TablePage` & `TableModalsLayer`, gated on open/sticky latches,
 *      with zero static `ShareHand`/`fflate` import in `TableModalsLayer` and
 *      pure leaf helpers for MysteryBountyChest/SpinWheel/BombPotWheel.
 *   3. `handGapRum.ts` privacy, no-masterBus, and no-entry-chunk invariants.
 *   4. `HAND_STARTED` frozen singletons & bailout updaters in `TablePage`.
 *   5. `CardImage` singleton viewport repaint hub skipping hidden multi-table slots.
 *   6. `ConfettiCanvas` & `ParticleSystem` hidden pre-alloc guards + hidden-tab rAF pause.
 *   7. `ThrowAnimationContainer` `!isVisible` drain & `DealAnimation` `isVisible` gating.
 *   8. Migrated admin/settlement views (`ArenaLedger`, `AuditLog`, `AdminDashboardPage`,
 *      `SettlementHistoryPage`) stay off `audit_trail` / `settlement_invoices` Realtime.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render, act } from '@testing-library/react';
import React from 'react';

const dealSoundsPlayed: string[] = [];
vi.mock('../src/services/SoundService', () => {
  const noop = () => {};
  const soundService = new Proxy(
    {
      isEnabled: () => true,
      playDealSequence: (delays: unknown) => {
        (Array.isArray(delays) ? delays : []).forEach(() => dealSoundsPlayed.push('playDeal'));
      },
    } as Record<string, unknown>,
    {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return noop;
      },
    }
  );
  const haptic = new Proxy({} as Record<string, unknown>, {
    get: () => noop,
  });
  return { soundService, haptic, default: soundService };
});

import { DealAnimation } from '../src/components/table/DealAnimation';
import { subscribeViewportRepaint } from '../src/components/table/CardImage';

const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'src');

function readRepo(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Wave 7A: Three.js isolation & TablePage/TableModalsLayer lazyWithRetry code-splitting', () => {
  it('isolates node_modules/three into vendor-three in vite.config.ts', () => {
    const viteCfg = readRepo('vite.config.ts');
    expect(viteCfg).toMatch(
      /if\s*\(\s*id\.includes\(['"]node_modules\/three['"]\)\s*\)\s*return\s*['"]vendor-three['"]/
    );
  });

  it('lazy-splits Tier 1A/1B heavy modals at module top level in TableModalsLayer with zero static ShareHand/fflate import', () => {
    const src = readRepo('src/components/table/TableModalsLayer.tsx');
    expect(src).toContain("import { lazyWithRetry } from '../../utils/lazyWithRetry';");

    const lazyComponents = [
      'PlayerNotesDialog',
      'HandReplay',
      'GameRulesModal',
      'ClubProfileModal',
      'BBJInfoModal',
      'BBJCelebration',
      'ThrowableSelector',
      'DiamondWalletModal',
      'DiamondTopUpModal',
      'SessionAnalytics',
      'SettingsPanel',
      'ShareHand',
      'TournamentBreakScreen',
      'TournamentWinnerOverlay',
      'HandHistoryPanel',
    ];
    for (const name of lazyComponents) {
      expect(src, `${name} must be declared with lazyWithRetry at module top level`).toMatch(
        new RegExp(`^const\\s+${name}\\s*=\\s*lazyWithRetry\\(`, 'm')
      );
    }

    // Zero static runtime import of ShareHand or fflate in TableModalsLayer.
    expect(src).not.toMatch(/^import\s+(?!type\b)[\s\S]*?from\s+['"]\.\/ShareHand['"]/m);
    expect(src).not.toMatch(/^import\s+[\s\S]*?from\s+['"]fflate['"]/m);
    // Dynamic ShareHand encode loader runs only when share modal opens.
    expect(src).toContain("import('./ShareHand')");
    // Open-boolean gates for newly gated heavy modals.
    expect(src).toMatch(/showSettings\s*&&[\s\S]{0,120}<Suspense[\s\S]{0,120}<SettingsPanel/);
    expect(src).toMatch(/showHandHistory\s*&&[\s\S]{0,200}<Suspense[\s\S]{0,120}<HandHistoryPanel/);
    expect(src).toMatch(
      /showDiamondWallet\s*&&[\s\S]{0,120}<Suspense[\s\S]{0,120}<DiamondWalletModal/
    );
    expect(src).toMatch(
      /showDiamondTopUp\s*&&[\s\S]{0,120}<Suspense[\s\S]{0,120}<DiamondTopUpModal/
    );
  });

  it('lazy-splits Tier 1A/1B heavy modals at module top level in TablePage with sticky latches & pure leaf helpers', () => {
    const src = readRepo('src/pages/TablePage.tsx');
    expect(src).toContain("import { lazyWithRetry } from '../utils/lazyWithRetry';");

    const lazyComponents = [
      'TournamentLobbyModal',
      'HandDetailModal',
      'MysteryBountyChest',
      'SpinWheel',
      'BombPotWheel',
      'MustMoveLobbyModal',
      'OnlineFriendInvitePicker',
      'HeadsUpWaitingModal',
      'PrivateGameInviteModal',
      'TournamentInfoPanel',
      'DesktopShortcutSheet',
      'TimeBankStoreModal',
      'IdentityModal',
      'HitRunLeaveConfirm',
      'TablePerfMonitor',
      'HeroHubPanel',
    ];
    for (const name of lazyComponents) {
      expect(src, `${name} must be declared with lazyWithRetry at module top level`).toMatch(
        new RegExp(`^const\\s+${name}\\s*=\\s*lazyWithRetry\\(`, 'm')
      );
    }

    // Reactions are still split at module scope. A failed cosmetic import
    // must never use route recovery to replace a connected game.
    expect(src).toContain(
      "import { ThrowAnimationContainer } from '../components/table/DeferredThrows'"
    );
    expect(src).not.toContain("import('../components/table/ThrowAnimation')");
    const throws = readRepo('src/components/table/DeferredThrows.tsx');
    expect(throws).toMatch(/^const loadThrows = \(\) => import\('\.\/ThrowAnimation'\)/m);
    expect(throws).toContain('importWithRetry(loadThrows)');
    expect(throws).not.toMatch(/lazyWithRetry\(|hardReload\(|recoverFromStaleChunk\(/);

    // Sticky latches preserve first-open retention without eager mount on initial table paint.
    expect(src).toContain('hasOpenedTournamentLobby');
    expect(src).toContain('hasShownThrow');

    // Pure leaf helper imports (not the heavy UI modal chunks).
    expect(src).toContain("from '../components/tournament/mysteryBountyChestHelpers'");
    expect(src).toContain("from '../components/tournament/spinWheelHelpers'");
    expect(src).toContain("from '../components/table/bombPotWheelBounds'");

    // Pure helpers remain re-exported from the original component modules for existing consumers/tests.
    expect(readRepo('src/components/tournament/MysteryBountyChest.tsx')).toContain(
      "from './mysteryBountyChestHelpers'"
    );
    expect(readRepo('src/components/tournament/SpinWheel.tsx')).toContain(
      "from './spinWheelHelpers'"
    );
    expect(readRepo('src/components/table/BombPotWheel.tsx')).toContain(
      "from './bombPotWheelBounds'"
    );
  });
});

describe('Wave 7A: Client-Side RUM privacy & entry-chunk invariants', () => {
  it('handGapRum.ts never touches masterBus and is imported at runtime ONLY by TablePage.tsx', () => {
    const rumCode = readRepo('src/utils/handGapRum.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    expect(rumCode).not.toMatch(/\bmasterBus\b/);

    const runtimeImporters: string[] = [];
    const typeOnlyImporters: string[] = [];
    const importRegex = /(?:^|\n)\s*import\s+(type\s+)?[^;]*?from\s+['"][^'"]*handGapRum['"]/g;
    for (const file of listSourceFiles(SRC)) {
      const rel = relative(ROOT, file);
      if (rel === 'src/utils/handGapRum.ts') continue;
      const body = readFileSync(file, 'utf8');
      if (!body.includes('handGapRum')) continue;
      const matches = [...body.matchAll(importRegex)];
      if (matches.length === 0) continue;
      if (matches.every((m) => Boolean(m[1]))) {
        typeOnlyImporters.push(rel);
      } else {
        runtimeImporters.push(rel);
      }
    }

    expect(runtimeImporters).toEqual(['src/pages/TablePage.tsx']);
    expect(typeOnlyImporters).toEqual(['src/services/GameServerAPI.ts']);
  });

  it('TablePage wires markHandComplete, markHandStarted, markHeroCardsPainted, and consumeRumPiggyback into heartbeat', () => {
    const tableSrc = readRepo('src/pages/TablePage.tsx');
    expect(tableSrc).toContain('markHandComplete(');
    expect(tableSrc).toContain('markHandStarted(');
    expect(tableSrc).toContain('markHeroCardsPainted(');
    expect(tableSrc).toContain('consumeRumPiggyback()');

    const apiSrc = readRepo('src/services/GameServerAPI.ts');
    expect(apiSrc).toContain("import type { HandGapRumReport } from '../utils/handGapRum';");
    expect(apiSrc).toContain('rum?: HandGapRumReport');
  });
});

describe('Wave 7A: Zero-jank HAND_STARTED singletons & off-screen animation gating', () => {
  it('TablePage uses frozen empty singletons and bailout updaters instead of per-hand empty allocations', () => {
    const tableSrc = readRepo('src/pages/TablePage.tsx');
    expect(tableSrc).toContain('EMPTY_STACK_RELEASED');
    expect(tableSrc).toContain('EMPTY_RABBIT_CARDS');
    expect(tableSrc).toContain('EMPTY_ALL_IN_EQUITIES');
    expect(tableSrc).toContain('EMPTY_SEAT_MASK_9');
    expect(tableSrc).toContain('EMPTY_WINNER_INFO');
    expect(tableSrc).toContain('INITIAL_WINNER_PARTICLE');

    // No unconditional winnerParticle spread reset on HAND_STARTED.
    expect(tableSrc).not.toContain('setWinnerParticle((prev) => ({ ...prev, active: false }))');
    expect(tableSrc).toContain(
      'setWinnerParticle((prev) => (prev.active ? { ...prev, active: false } : prev))'
    );
    // ThrowAnimationContainer drains on !isVisible as well as emoji_enabled === false.
    expect(tableSrc).toContain('if (v8Settings.emoji_enabled && isVisible) return;');
    // DealAnimation receives isVisible.
    expect(tableSrc).toMatch(/<DealAnimation\b[\s\S]{0,1200}isVisible=\{isVisible\}/);
  });

  it('CardImage uses one module-level singleton viewport repaint hub and skips hidden multi-table slots', () => {
    const cardSrc = readRepo('src/components/table/CardImage.tsx');
    expect(cardSrc).toContain('export function subscribeViewportRepaint(');
    expect(cardSrc).toContain(
      '.multi-table-page__table-slot:not(.multi-table-page__table-slot--active), .multi-table-page--hidden'
    );

    const docAddSpy = vi.spyOn(document, 'addEventListener');
    const winAddSpy = vi.spyOn(window, 'addEventListener');

    const activeSlot = document.createElement('div');
    activeSlot.className = 'multi-table-page__table-slot multi-table-page__table-slot--active';
    const activeCanvas = document.createElement('canvas');
    activeSlot.appendChild(activeCanvas);

    const hiddenSlot = document.createElement('div');
    hiddenSlot.className = 'multi-table-page__table-slot';
    const hiddenCanvas = document.createElement('canvas');
    hiddenSlot.appendChild(hiddenCanvas);

    document.body.appendChild(activeSlot);
    document.body.appendChild(hiddenSlot);

    const activeCb = vi.fn();
    const hiddenCb = vi.fn();
    const unsub1 = subscribeViewportRepaint(activeCanvas, activeCb);
    const unsub2 = subscribeViewportRepaint(hiddenCanvas, hiddenCb);

    try {
      // Mounting 2 cards attaches only ONE global visibilitychange / pageshow listener.
      const visCalls = docAddSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange');
      const pageshowCalls = winAddSpy.mock.calls.filter(([ev]) => ev === 'pageshow');
      expect(visCalls).toHaveLength(1);
      expect(pageshowCalls).toHaveLength(1);

      window.dispatchEvent(new Event('pageshow'));
      expect(activeCb).toHaveBeenCalledTimes(1);
      expect(hiddenCb).toHaveBeenCalledTimes(0);
    } finally {
      unsub1();
      unsub2();
      activeSlot.remove();
      hiddenSlot.remove();
      docAddSpy.mockRestore();
      winAddSpy.mockRestore();
    }
  });

  it('ConfettiCanvas and ParticleSystem check getClientRects before GPU canvas resize/createParticles and pause rAF while hidden', () => {
    for (const rel of [
      'src/components/table/ConfettiCanvas.tsx',
      'src/components/table/ParticleSystem.tsx',
    ]) {
      const src = readRepo(rel);
      const rectIdx = src.indexOf('canvas.getClientRects().length === 0');
      const ctxIdx = src.indexOf("canvas.getContext('2d')");
      const createIdx = src.indexOf('createParticles(');
      expect(rectIdx, `${rel} must guard getClientRects().length === 0`).toBeGreaterThan(-1);
      expect(ctxIdx, `${rel} must get 2d context`).toBeGreaterThan(rectIdx);
      expect(createIdx, `${rel} must createParticles after visibility guard`).toBeGreaterThan(
        rectIdx
      );
      expect(src, `${rel} must pause rAF when document.hidden`).toContain('document.hidden');
      expect(src, `${rel} must preserve duration + 500 backstop`).toContain(
        'setTimeout(finish, duration + 500)'
      );
    }
  });

  describe('DealAnimation skips DOM and deal audio when off-screen while preserving exact completion schedule', () => {
    beforeEach(() => {
      dealSoundsPlayed.length = 0;
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('renders 0 flight nodes and plays 0 sounds when isVisible={false} yet fires onComplete on wall-clock schedule', () => {
      const onComplete = vi.fn();
      const positions = Array.from({ length: 6 }, (_, i) => ({ x: 15 + i * 14, y: 50 }));
      const { container } = render(
        React.createElement(DealAnimation, {
          active: true,
          isVisible: false,
          activeSeats: [0, 1, 2, 3, 4, 5],
          dealerSeatIndex: 0,
          seatPositions: positions,
          onComplete,
        })
      );

      // Zero DOM flight nodes mounted and zero deal sounds scheduled.
      expect(container.querySelectorAll('.deal-animation__card').length).toBe(0);
      expect(dealSoundsPlayed.length).toBe(0);
      expect(onComplete).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(3_000);
      });

      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(dealSoundsPlayed.length).toBe(0);
    });
  });
});

describe('Wave 7A: Migrated admin & settlement views stay off audit_trail / settlement_invoices Realtime', () => {
  it('ArenaLedger, AuditLog, and AdminDashboardPage have zero audit_trail postgres_changes and use visibility-gated polling', () => {
    for (const rel of [
      'src/components/admin/ArenaLedger.tsx',
      'src/components/admin/AuditLog.tsx',
      'src/pages/AdminDashboardPage.tsx',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must not subscribe to audit_trail via postgres_changes`).not.toMatch(
        /['"]postgres_changes['"][\s\S]{0,220}table:\s*['"]audit_trail['"]/
      );
      expect(src, `${rel} must gate polling on document.visibilityState`).toContain(
        "document.visibilityState === 'hidden'"
      );
    }
  });

  it('SettlementHistoryPage has zero settlement_invoices postgres_changes and uses visibility-gated polling', () => {
    const src = readRepo('src/pages/SettlementHistoryPage.tsx');
    expect(src).not.toMatch(
      /['"]postgres_changes['"][\s\S]{0,220}table:\s*['"]settlement_invoices['"]/
    );
    expect(src).toContain("document.visibilityState === 'hidden'");
  });
});

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllMountedSearchInputs,
  installTransientSearchInputGuard,
  isSearchLikeInput,
} from '../src/lib/transientSearchInputGuard';
import {
  WALLET_EVENT_COALESCE_MS,
  WALLET_LIVE_SYNC_CHANNEL,
  __resetWalletLiveSyncForTests,
  applyDirectWalletSnapshot,
  bumpWalletMutationEpoch,
  coalesceWalletBurst,
  getWalletMutationEpoch,
  isWalletReadCurrent,
  subscribeDirectWalletSnapshots,
  subscribeWalletCacheUpdates,
} from '../src/lib/walletLiveSync';
import {
  clearWalletMemoryCache,
  readWalletCacheEntry,
  walletCacheKey,
  writeWalletCacheDebounced,
} from '../src/lib/walletCache';
import {
  __resetRealtimeAuthFreshnessForTests,
  decodeJwtExpMs,
  ensureFreshRealtimeJwtOnWake,
  isJwtExpiringSoon,
  refreshExpiringRealtimeJwtIfNeeded,
} from '../src/lib/realtimeAuthFreshness';
import { RESUME_EVENTS } from '../src/lib/realtimeLiveness';
// @ts-expect-error -- read-only ESM ops SLO script verified directly by law test
import { evaluateWalletSlo } from '../scripts/ops/live-wallet-slo-report.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', exp: expSeconds })).toString(
    'base64url'
  );
  return `${header}.${payload}.sig`;
}

class MockBroadcastChannel {
  static peers = new Map<string, Set<MockBroadcastChannel>>();
  readonly name: string;
  onmessage: ((ev: MessageEvent) => void) | null = null;

  constructor(name: string) {
    this.name = name;
    let group = MockBroadcastChannel.peers.get(name);
    if (!group) {
      group = new Set();
      MockBroadcastChannel.peers.set(name, group);
    }
    group.add(this);
  }

  postMessage(data: unknown): void {
    const group = MockBroadcastChannel.peers.get(this.name);
    if (!group) return;
    for (const peer of group) {
      if (peer !== this && peer.onmessage) {
        peer.onmessage({ data } as MessageEvent);
      }
    }
  }

  close(): void {
    MockBroadcastChannel.peers.get(this.name)?.delete(this);
  }

  static reset(): void {
    MockBroadcastChannel.peers.clear();
  }
}

describe('Law: Phase 1 & Phase 2 Search UX Hygiene & Live Wallet Hardening', () => {
  const originalBC = window.BroadcastChannel;

  beforeEach(() => {
    __resetWalletLiveSyncForTests();
    __resetRealtimeAuthFreshnessForTests();
    clearWalletMemoryCache(false);
    MockBroadcastChannel.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    __resetWalletLiveSyncForTests();
    __resetRealtimeAuthFreshnessForTests();
    clearWalletMemoryCache(false);
    MockBroadcastChannel.reset();
    if (originalBC) {
      window.BroadcastChannel = originalBC;
    } else {
      // @ts-expect-error -- restoring missing BroadcastChannel in jsdom
      delete window.BroadcastChannel;
    }
    vi.useRealTimers();
  });

  describe('1. Transient search guard: autofill suppression, Escape-to-clear & bfcache purge', () => {
    it('stamps autofill/spellcheck suppression on focus, clears non-empty search on 1st Escape without closing parent modal, and clears on persisted pageshow', () => {
      const dispose = installTransientSearchInputGuard(window);
      const modalWrapper = document.createElement('div');
      const input = document.createElement('input');
      input.type = 'search';
      input.placeholder = 'Search Club Members';
      modalWrapper.appendChild(input);
      document.body.appendChild(modalWrapper);

      let reactControlledValue = 'Johnny';
      input.value = reactControlledValue;
      input.addEventListener('input', () => {
        reactControlledValue = input.value;
      });

      let parentModalEscapes = 0;
      modalWrapper.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') parentModalEscapes += 1;
      });

      try {
        expect(isSearchLikeInput(input)).toBe(true);
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(input.getAttribute('autocomplete')).toBe('off');
        expect(input.getAttribute('autocorrect')).toBe('off');
        expect(input.getAttribute('autocapitalize')).toBe('off');
        expect(input.getAttribute('spellcheck')).toBe('false');

        // 1st Escape clears non-empty search input and stops propagation to parent modal
        const firstEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(firstEsc);
        expect(reactControlledValue).toBe('');
        expect(input.value).toBe('');
        expect(parentModalEscapes).toBe(0);

        // 2nd Escape on now-empty search input propagates normally so parent modal can close
        const secondEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(secondEsc);
        expect(parentModalEscapes).toBe(1);

        // BFCache restore (pageshow with persisted === true) purges mounted search inputs
        reactControlledValue = 'StaleBFCacheName';
        input.value = reactControlledValue;
        const bfcacheShow = new Event('pageshow') as PageTransitionEvent;
        Object.defineProperty(bfcacheShow, 'persisted', { value: true });
        window.dispatchEvent(bfcacheShow);
        expect(reactControlledValue).toBe('');
        expect(input.value).toBe('');

        // Combobox / aria-autocomplete inputs keep their dedicated dialog Escape handler
        const combo = document.createElement('input');
        combo.type = 'search';
        combo.setAttribute('aria-autocomplete', 'list');
        combo.value = 'sha';
        modalWrapper.appendChild(combo);
        combo.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        );
        expect(combo.value).toBe('sha');
        expect(parentModalEscapes).toBe(2);

        expect(clearAllMountedSearchInputs(modalWrapper)).toBe(1);
        expect(combo.value).toBe('');
      } finally {
        dispose();
        modalWrapper.remove();
      }
    });

    it('is lazily installed in App.tsx and mobile 768px 16px search font-size floor is enforced in club-engine.css', () => {
      const appSource = readRepoFile('src/App.tsx');
      expect(appSource).toContain("import('./lib/transientSearchInputGuard')");
      expect(appSource).toContain('installTransientSearchInputGuard()');

      const cssSource = readRepoFile('src/styles/club-engine.css');
      expect(cssSource).toMatch(
        /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?input\[type='search'\][\s\S]*?font-size:\s*max\(16px,\s*1rem\)/
      );
    });

    it('resets search inputs across internal sub-tabs and strips ?q= on SearchPage clear/leave/bfcache', () => {
      const union = readRepoFile('src/pages/UnionDashboardPage.tsx');
      expect(union).toContain('if (!options?.preserveClubSearch) setClubSearch');
      expect(union).toContain("setAgentSearch('')");
      expect(union).toContain("setRosterSearch('')");
      expect(union).toContain("setAdminSearch('')");

      const agent = readRepoFile('src/pages/AgentDashboardPage.tsx');
      expect(agent).toContain("if (prev !== next) setPlayerSearch('')");

      const clubDash = readRepoFile('src/pages/club/ClubDashboard.tsx');
      expect(clubDash).toContain("setMemberSearch('')");

      const cashier = readRepoFile('src/pages/CashierTradePage.tsx');
      expect(cashier).toContain('options?: { preserveHistorySearch?: boolean }');
      expect(cashier).toContain("setRecordQuery('')");
      expect(cashier).toContain("setHistorySearch('')");
      expect(cashier).toContain("setSentSearch('')");

      const friends = readRepoFile('src/pages/FriendsPage.tsx');
      expect(friends).toContain("if (tab !== activeTab) setSearchQuery('')");

      const searchPage = readRepoFile('src/pages/SearchPage.tsx');
      expect(searchPage).toContain("next.set('q', nextQuery.trim())");
      expect(searchPage).toContain("updateLocation('', category, true)");
      expect(searchPage).toContain('stripQueryFromCurrentHistoryEntry');
      expect(searchPage).toContain("window.addEventListener('pageshow', onPageShow)");
    });
  });

  describe('2. Proactive expiring-JWT refresh before Realtime phx_join & wake', () => {
    it('returns null synchronously when token is fresh and single-flights refreshSession + setAuth when exp < 30s', async () => {
      const nowMs = 1_700_000_000_000;
      const freshToken = makeJwt(Math.floor((nowMs + 120_000) / 1000));
      const expiringToken = makeJwt(Math.floor((nowMs + 12_000) / 1000));
      const renewedToken = makeJwt(Math.floor((nowMs + 3_600_000) / 1000));

      expect(decodeJwtExpMs(freshToken)).toBe(Math.floor((nowMs + 120_000) / 1000) * 1000);
      expect(isJwtExpiringSoon(freshToken, nowMs)).toBe(false);
      expect(isJwtExpiringSoon(expiringToken, nowMs)).toBe(true);

      const refreshSession = vi.fn(async () => ({
        data: { session: { access_token: renewedToken } },
      }));
      const setAuth = vi.fn();

      // Fresh token: strictly synchronous null (0 microtasks added to normal channel subscribe)
      const syncResult = refreshExpiringRealtimeJwtIfNeeded(
        { refreshSession },
        { accessTokenValue: freshToken, setAuth },
        undefined,
        nowMs
      );
      expect(syncResult).toBeNull();
      expect(refreshSession).not.toHaveBeenCalled();

      // Expiring token: concurrent callers share 1 refreshSession() flight and update realtime.setAuth
      const auth = { refreshSession };
      const realtime = { accessTokenValue: expiringToken, setAuth };
      const [p1, p2] = [
        refreshExpiringRealtimeJwtIfNeeded(auth, realtime, undefined, nowMs),
        ensureFreshRealtimeJwtOnWake(auth, realtime, nowMs),
      ];
      expect(p1).toBeInstanceOf(Promise);
      await Promise.all([p1, p2]);
      expect(refreshSession).toHaveBeenCalledTimes(1);
      expect(setAuth).toHaveBeenCalledWith(renewedToken);
    });
  });

  describe('3. Full wake & network-switch signals + raw channel failure retirement', () => {
    it('wires pageshow, ca:native-resume, and connectionchange across liveness, MasterBus, PostgresSyncHooks, and useProfileAccountSync', () => {
      expect(RESUME_EVENTS).toContain('pageshow');
      expect(RESUME_EVENTS).toContain('ca:native-resume');
      expect(RESUME_EVENTS).toContain('connectionchange');

      expect(readRepoFile('src/core/MasterBus.ts')).toContain('NATIVE_RESUME_EVENT');
      expect(readRepoFile('src/services/PostgresSyncHooks.ts')).toContain('NATIVE_RESUME_EVENT');
      expect(readRepoFile('src/hooks/useProfileAccountSync.ts')).toContain('NATIVE_RESUME_EVENT');

      expect(readRepoFile('src/services/PresenceService.ts')).toContain(
        '__retiredByRealtimeFailure'
      );
      expect(readRepoFile('src/components/messenger/dock/MessengerDock.jsx')).toContain(
        '__retiredByRealtimeFailure'
      );
      expect(readRepoFile('src/components/messenger/dock/MessengerChat.jsx')).toContain(
        '__retiredByRealtimeFailure'
      );
      expect(readRepoFile('src/components/table/RealTimeResultPanel.tsx')).toContain(
        '__retiredByRealtimeFailure'
      );
    });
  });

  describe('4. 50ms coalescer, cross-tab BroadcastChannel isolation, walletMutationEpoch & direct wallet_snapshot', () => {
    it('coalesces rapid wallet event bursts in a 50ms window', () => {
      vi.useFakeTimers();
      expect(WALLET_EVENT_COALESCE_MS).toBe(50);
      let runs = 0;
      coalesceWalletBurst('wallet:club-1', () => {
        runs += 1;
      });
      coalesceWalletBurst('wallet:club-1', () => {
        runs += 1;
      });
      const cancel = coalesceWalletBurst('wallet:club-1', () => {
        runs += 1;
      });

      vi.advanceTimersByTime(49);
      expect(runs).toBe(0);
      vi.advanceTimersByTime(1);
      expect(runs).toBe(1);
      cancel();
    });

    it('synchronizes wallet cache across tabs via BroadcastChannel while isolating userId and monotonic timestamps', () => {
      vi.useFakeTimers();
      // @ts-expect-error -- installing multi-tab mock BroadcastChannel on window
      window.BroadcastChannel = MockBroadcastChannel;

      const receivedKeys: string[] = [];
      const unsubTabB = subscribeWalletCacheUpdates((event) => {
        if (event.type === 'UPSERT') receivedKeys.push(event.key);
      });

      const keyUserA = walletCacheKey('userA', 'club1');
      writeWalletCacheDebounced(keyUserA, {
        playerBalance: 4200,
        agentBalance: 500,
        promoBalance: 50,
        creditLimit: 0,
        creditUsed: 0,
        role: 'agent',
      });
      vi.advanceTimersByTime(850);

      // Simulate a second tab broadcasting a newer UPSERT for userA and an invalid mismatched userId frame
      const peerTab = new MockBroadcastChannel(WALLET_LIVE_SYNC_CHANNEL);
      peerTab.postMessage({
        type: 'UPSERT',
        tabId: 'remote-tab-2',
        userId: 'userA',
        key: keyUserA,
        envelope: {
          at: Date.now() + 5_000,
          data: {
            playerBalance: 9800,
            agentBalance: 500,
            promoBalance: 50,
            creditLimit: 0,
            creditUsed: 0,
            role: 'agent',
          },
        },
      });
      // Spoofed/mismatched userId -> key must be rejected
      peerTab.postMessage({
        type: 'UPSERT',
        tabId: 'remote-tab-3',
        userId: 'userB',
        key: keyUserA,
        envelope: {
          at: Date.now() + 10_000,
          data: {
            playerBalance: 1,
            agentBalance: null,
            promoBalance: 0,
            creditLimit: 0,
            creditUsed: 0,
            role: 'player',
          },
        },
      });

      expect(readWalletCacheEntry<{ playerBalance: number }>(keyUserA)?.data.playerBalance).toBe(
        9800
      );
      expect(receivedKeys).toContain(keyUserA);

      // Remote CLEAR purges memory cache
      localStorage.removeItem(keyUserA);
      peerTab.postMessage({ type: 'CLEAR', tabId: 'remote-tab-2' });
      expect(readWalletCacheEntry(keyUserA)).toBeNull();

      peerTab.close();
      unsubTabB();
    });

    it('prevents stale pre-mutation reads from clobbering post-transfer balances via monotonic walletMutationEpoch', () => {
      const startedBeforeTransfer = getWalletMutationEpoch();
      expect(isWalletReadCurrent(startedBeforeTransfer)).toBe(true);

      const postTransferEpoch = bumpWalletMutationEpoch('userA');
      expect(postTransferEpoch).toBeGreaterThan(startedBeforeTransfer);
      expect(isWalletReadCurrent(startedBeforeTransfer)).toBe(false);
      expect(isWalletReadCurrent(postTransferEpoch)).toBe(true);
    });

    it('applies committed zero-roundtrip wallet_snapshot payloads strictly in monotonic tx_seq order', () => {
      const snapshots: number[] = [];
      const unsub = subscribeDirectWalletSnapshots((snap) => {
        if (typeof snap.figures.chipBalance === 'number') {
          snapshots.push(snap.figures.chipBalance);
        }
      });

      expect(
        applyDirectWalletSnapshot({
          userId: 'userA',
          clubId: '11111111-2222-3333-4444-555555555555',
          txSeq: '900100',
          figures: { chipBalance: 1500, promoBalance: 25, lockedChips: 0 },
        })
      ).toBe(true);

      // Out-of-order / duplicate older tx_seq is rejected
      expect(
        applyDirectWalletSnapshot({
          userId: 'userA',
          clubId: '11111111-2222-3333-4444-555555555555',
          txSeq: '900099',
          figures: { chipBalance: 200 },
        })
      ).toBe(false);
      expect(
        applyDirectWalletSnapshot({
          userId: 'userA',
          clubId: '11111111-2222-3333-4444-555555555555',
          txSeq: '900100',
          figures: { chipBalance: 200 },
        })
      ).toBe(false);

      // Advancing tx_seq is accepted
      expect(
        applyDirectWalletSnapshot({
          userId: 'userA',
          clubId: '11111111-2222-3333-4444-555555555555',
          txSeq: '900101',
          figures: { chipBalance: 2750 },
        })
      ).toBe(true);

      expect(snapshots).toEqual([1500, 2750]);
      unsub();
    });
  });

  describe('5. Live-wallet production SLO gate evaluator (scripts/ops/live-wallet-slo-report.mjs)', () => {
    it('passes healthy recovery metrics and fails on false degraded toasts or p95 revival breach', () => {
      const healthy = evaluateWalletSlo({
        revivals: [
          { rejoined: true, waited_ms: 420, channel: 'club-roster-wallet:abc' },
          { rejoined: true, waited_ms: 890, channel: 'member-record-wallet-abc' },
          { rejoined: true, waited_ms: 1350, channel: 'profile-account:u1' },
        ],
        errors: [],
      });
      expect(healthy.verdict).toBe('PASS');
      expect(healthy.metrics.falseToastCount).toBe(0);
      expect(healthy.metrics.revivalRejoinRate).toBe(1);

      const degraded = evaluateWalletSlo({
        revivals: [{ rejoined: true, waited_ms: 14_000, channel: 'club-roster-wallet:abc' }],
        errors: [{ message: 'The Live Wallet Connection Could Not Be Established.' }],
      });
      expect(degraded.verdict).toBe('FAIL');
      expect(degraded.findings.length).toBeGreaterThanOrEqual(2);
    });
  });
});

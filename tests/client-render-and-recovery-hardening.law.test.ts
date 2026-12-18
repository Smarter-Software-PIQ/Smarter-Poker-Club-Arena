import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../src/lib/supabase';
import { supabaseConnectionWatchdog } from '../src/utils/supabaseConnectionWatchdog';

const ROOT = resolve(__dirname, '..');
const read = (relPath: string) => readFileSync(resolve(ROOT, relPath), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

afterEach(() => {
  supabaseConnectionWatchdog.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('LAW: client render, hidden lobby, and self-heal recovery hardening', () => {
  it('1. useEngineTableState never imports or calls synchronous ReactDOM.flushSync and supports hidden-slot churn gating', () => {
    const src = read('src/hooks/useEngineTableState.ts');
    const code = stripComments(src);
    expect(code).not.toContain('flushSync');
    expect(code).not.toContain('react-dom');
    expect(code).toContain('enqueueDiscreteFrame');
    expect(code).toContain('shouldCommitHiddenSnapshot');
    expect(code).toContain('isVisible?: boolean');
  });

  it('2. ClubHomePage gates occupancyTimer and background reloads on isVisibleRef + document.visibilityState and coalesces return refresh', () => {
    const src = read('src/pages/ClubHomePage.tsx');
    const code = stripComments(src);
    const timerStart = code.indexOf('occupancyTimer = setInterval(');
    expect(timerStart).toBeGreaterThan(-1);
    const timerBlock = code.slice(timerStart, code.indexOf('}, 20_000);', timerStart));
    expect(timerBlock).toContain('isVisibleRef.current');
    expect(timerBlock).toContain('document.visibilityState');
    expect(timerBlock).toContain('needsRefreshOnVisibleRef.current = true');
    expect(code).toContain('sharedAuthPromise');
    expect(code).toContain('readSharedMembership');
  });

  it('3. supabase.ts and realtimeAdmission.ts recover from transient WebSocket refusal latches and restrict wake retries to idempotent GET/HEAD reads', () => {
    const admissionCode = stripComments(read('src/lib/realtimeAdmission.ts'));
    const supabaseCode = stripComments(read('src/lib/supabase.ts'));

    expect(admissionCode).toContain('REALTIME_REFUSAL_COOLDOWN_MS');
    expect(admissionCode).toContain('clearRefusal(): void');
    expect(admissionCode).toMatch(/addEventListener\('online'/);
    expect(admissionCode).toMatch(/addEventListener\('visibilitychange'/);

    expect(supabaseCode).toContain('REALTIME_DEGRADED_COOLDOWN_MS');
    expect(supabaseCode).toContain('clearDegraded');
    expect(supabaseCode).toContain('getActiveDegradedError');
    expect(supabaseCode).toMatch(/method !== 'GET' && method !== 'HEAD'/);
    expect(supabaseCode).toContain('if (/\\/rest\\/v1\\/rpc\\//.test(requestUrl)) return false;');
  });

  it('4. supabaseConnectionWatchdog reconnects transport and rejoins closed channels behaviorally without calling channel.subscribe()', async () => {
    const code = stripComments(read('src/utils/supabaseConnectionWatchdog.ts'));
    expect(code).not.toMatch(/\.subscribe\s*\(/);
    expect(code).toMatch(/rt\.connect\(\)/);
    expect(code).toMatch(/ch\.rejoin\(\)/);

    vi.stubEnv('VITE_SUPABASE_URL', 'https://certification.supabase.invalid');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_certification');
    const realFetch = globalThis.fetch;
    const sbRecord = supabase as unknown as Record<string, unknown>;
    const prevGetChannels = sbRecord.getChannels;
    const prevRealtime = sbRecord.realtime;
    try {
      const subscribeSpy = vi.fn();
      const rejoinSpy = vi.fn();
      const connectSpy = vi.fn();
      sbRecord.getChannels = vi.fn().mockReturnValue([
        {
          state: 'errored',
          topic: 'realtime:law-check',
          rejoin: rejoinSpy,
          subscribe: subscribeSpy,
        },
      ]);
      sbRecord.realtime = {
        isConnected: vi.fn().mockReturnValue(false),
        connect: connectSpy,
      };
      const wd = supabaseConnectionWatchdog as unknown as {
        checkHealth: () => Promise<void>;
        consecutiveFailures: number;
        isConnected: boolean;
      };
      wd.isConnected = false;
      wd.consecutiveFailures = 5;
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;

      await wd.checkHealth();
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(rejoinSpy).toHaveBeenCalledTimes(1);
      expect(subscribeSpy).not.toHaveBeenCalled();
    } finally {
      sbRecord.getChannels = prevGetChannels;
      sbRecord.realtime = prevRealtime;
      globalThis.fetch = realFetch;
    }
  });

  it('5. public/sw-bus.js scopes activate cache deletion strictly to club-arena-* and throttles trimCache key scans', () => {
    const code = stripComments(read('public/sw-bus.js'));
    const activateStart = code.indexOf("sw.addEventListener('activate'");
    expect(activateStart).toBeGreaterThan(-1);
    const activateBlock = code.slice(activateStart);
    expect(activateBlock).toContain("key.startsWith('club-arena-')");
    expect(activateBlock).toContain('key !== CACHE_NAME');
    expect(activateBlock).toContain('key !== MEDIA_CACHE');

    expect(code).toContain('const TRIM_WRITE_INTERVAL = 25;');
    expect(code).toContain('writesSinceTrim');
  });

  it('6. PersistentTableLayer passes resetKeys to ErrorBoundary and TablePage wires rAF ResizeObserver + one-tap Resync Table', () => {
    const layerCode = stripComments(read('src/components/table/PersistentTableLayer.tsx'));
    const boundaryCode = stripComments(read('src/components/common/ErrorBoundary.tsx'));
    const tableCode = stripComments(read('src/pages/TablePage.tsx'));

    expect(boundaryCode).toContain('resetKeys?: ReadonlyArray<unknown>');
    expect(boundaryCode).toContain('componentDidUpdate');
    expect(boundaryCode).toContain('Try Again');
    expect(layerCode).toMatch(/<ErrorBoundary[\s\S]{0,160}resetKeys=\{/);

    expect(tableCode).toContain('handleResyncTable');
    expect(tableCode).toContain("'Table Resynced'");
    expect(tableCode).toContain('data-testid="table-resync-button"');
    expect(tableCode).toContain('memoizedControllerSettings');
    expect(tableCode).toContain('hudUpperLeft');
    expect(tableCode).toContain('seatSlotHandlers');

    const shellGateCode = stripComments(read('src/hooks/useShellUpdateGate.ts'));
    expect(shellGateCode).not.toMatch(/\bfrom\s+['"]\.\.\/lib\/liveTableHold['"]/);
    expect(shellGateCode).not.toMatch(/\bfrom\s+['"]\.\.\/lib\/shellReloadBlocker['"]/);
    expect(shellGateCode).toContain("import('../lib/liveTableHold')");
    expect(shellGateCode).toContain("import('../lib/shellReloadBlocker')");
  });
});

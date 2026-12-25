import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childLocale } from './helpers/childLocale';

/**
 * Every test file runs with a throwaway HOME.
 *
 * TEST-INFRA FIX 2026-12-10. Several law tests run a workflow step's own bash
 * with stubbed `ssh` and `gh`. Those steps begin with
 * `printf '%s\n' "$STANDBY_HOST_KEY" > ~/.ssh/known_hosts` and
 * `printf '%s\n' "$SSH_KEY" > ~/.ssh/standby`, which is right on a hosted
 * runner and, on a developer's machine, replaced the real
 * ~/.ssh/known_hosts with the fixture line `127.0.0.1 ssh-ed25519 AAAA` on
 * every pre-push (2026-12-08 15:12, 2026-12-10 04:35, 17:41 and 18:10 CST).
 * The engine and Backup host pins were lost each time, so `ssh ca-engine`
 * refused the host key until someone pinned it again.
 *
 * A child process inherits process.env, so pointing HOME at a temp directory
 * here keeps every `~` a test's child writes inside that directory. The real
 * value stays readable as CLUB_ARENA_TEST_REAL_HOME for a test that must read
 * (never write) something there. Law:
 * tests/a-test-never-writes-the-developers-home.law.test.ts
 */
if (!process.env.CLUB_ARENA_TEST_REAL_HOME) {
  const realHome = process.env.HOME ?? '';
  const testHome = mkdtempSync(join(tmpdir(), 'club-arena-test-home-'));
  mkdirSync(join(testHome, '.ssh'), { mode: 0o700 });
  // Git refuses to commit without an identity; tests that build scratch
  // repositories had been borrowing the developer's global one.
  writeFileSync(
    join(testHome, '.gitconfig'),
    '[user]\n\tname = Club Arena Tests\n\temail = tests@club-arena.invalid\n[init]\n\tdefaultBranch = main\n[safe]\n\tdirectory = *\n'
  );
  process.env.CLUB_ARENA_TEST_REAL_HOME = realHome;
  process.env.HOME = testHome;
  process.on('exit', () => {
    try {
      rmSync(testHome, { recursive: true, force: true });
    } catch {
      // Best effort: the operating system clears its temp directory.
    }
  });
}

// A named locale for every child (PostgreSQL 17 on macOS will not start
// without one). See tests/helpers/childLocale.ts.
Object.assign(process.env, childLocale(process.env, process.platform));

/**
 * Unmount between tests.
 *
 * TEST-INFRA FIX 2026-08-21. React Testing Library only auto-cleans when it
 * can see a global afterEach at import time; with this setup it does not, so
 * every render() in a file PILED UP in the same document.body. The symptom is
 * not an obvious leak, it is "Found multiple elements with the text ..." on a
 * component that renders exactly one, which reads as a bug in the component
 * and is a bug in the harness. It also means each test inherits the DOM of
 * every test before it, so a passing test can be passing on the wrong element.
 */
afterEach(() => {
  cleanup();
});

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// Mock localStorage with actual storage
const localStorageData: Record<string, string> = {};

const localStorageMock = {
  getItem: (key: string) => localStorageData[key] ?? null,
  setItem: (key: string, value: string) => {
    localStorageData[key] = value;
  },
  removeItem: (key: string) => {
    delete localStorageData[key];
  },
  clear: () => {
    for (const key in localStorageData) {
      delete localStorageData[key];
    }
  },
  key: (index: number) => {
    const keys = Object.keys(localStorageData);
    return keys[index] ?? null;
  },
  get length() {
    return Object.keys(localStorageData).length;
  },
};

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
});

// The cashier reserves durable financial identities under Web Locks. Model
// the browser's per-name exclusion, including concurrent tabs in unit fixtures.
const browserLockTails = new Map<string, Promise<unknown>>();
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    request: (name: string, options: unknown, callback?: () => unknown) => {
      const action = typeof options === 'function' ? (options as () => unknown) : callback;
      if (!action) throw new TypeError('A Web Lock Callback Is Required');
      const available = !browserLockTails.has(name);
      const invoke = action as (lock: { name: string; mode: string } | null) => unknown;
      if (
        typeof options === 'object' &&
        options &&
        'ifAvailable' in options &&
        options.ifAvailable &&
        !available
      )
        return Promise.resolve(invoke(null));
      const prior = browserLockTails.get(name) ?? Promise.resolve();
      const next = prior.catch(() => undefined).then(() => invoke({ name, mode: 'exclusive' }));
      browserLockTails.set(name, next);
      void next
        .finally(() => {
          if (browserLockTails.get(name) === next) browserLockTails.delete(name);
        })
        .catch(() => undefined);
      return next;
    },
  },
});

// Mock Supabase
//
// TEST-INFRA FIX 2026-08-15: `from: vi.fn()` returns UNDEFINED, so the very
// common `supabase.from('x').select('y').eq(...)` threw "Cannot read
// properties of undefined (reading 'select')" the moment any service touched
// the database. Individual suites worked around it by re-mocking the module
// themselves; the ones that did not, died.
//
// This builds a chainable PostgREST-shaped stub: every filter/modifier returns
// the same builder, and the builder is thenable, so it resolves to
// `{ data: [], error: null }` whether the caller awaits the chain directly, or
// calls .single() / .maybeSingle() first. Suites that need specific rows still
// override with their own vi.mock — this only stops the default from crashing.
vi.mock('../src/lib/supabase', () => ({
  getAuthUser: vi.fn(async () => ({ data: { user: null }, error: null })),
  supabase: {
    auth: {
      signInWithPassword: vi.fn(() => Promise.resolve({ data: { user: null }, error: null })),
      signUp: vi.fn(() => Promise.resolve({ data: { user: null }, error: null })),
      resetPasswordForEmail: vi.fn(() => Promise.resolve({ data: {}, error: null })),
      signOut: vi.fn(() => Promise.resolve({ error: null })),
      getUser: vi.fn(() => Promise.resolve({ data: { user: null }, error: null })),
      getSession: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: vi.fn(() => {
      const result = { data: [], error: null, count: 0, status: 200, statusText: 'OK' };
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      for (const method of [
        'select',
        'insert',
        'update',
        'upsert',
        'delete',
        'eq',
        'neq',
        'gt',
        'gte',
        'lt',
        'lte',
        'like',
        'ilike',
        'is',
        'in',
        'contains',
        'containedBy',
        'rangeGt',
        'rangeLt',
        'overlaps',
        'match',
        'not',
        'or',
        'filter',
        'order',
        'limit',
        'range',
        'abortSignal',
        'returns',
      ]) {
        builder[method] = vi.fn(chain);
      }
      builder.single = vi.fn(() => Promise.resolve({ data: null, error: null }));
      builder.maybeSingle = vi.fn(() => Promise.resolve({ data: null, error: null }));
      // Thenable, so `await supabase.from('x').select('y').eq(...)` resolves
      // without the caller having to call .single() first.
      builder.then = (resolve: (v: typeof result) => unknown) =>
        Promise.resolve(result).then(resolve);
      return builder;
    }),
    rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    channel: vi.fn(() => {
      const ch: Record<string, unknown> = {};
      ch.on = vi.fn(() => ch);
      ch.subscribe = vi.fn((cb?: (s: string) => void) => {
        cb?.('SUBSCRIBED');
        return ch;
      });
      ch.unsubscribe = vi.fn(() => Promise.resolve('ok'));
      ch.send = vi.fn(() => Promise.resolve('ok'));
      return ch;
    }),
    removeChannel: vi.fn(() => Promise.resolve('ok')),
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(() => Promise.resolve({ data: null, error: null })),
        download: vi.fn(() => Promise.resolve({ data: null, error: null })),
        getPublicUrl: vi.fn(() => ({ data: { publicUrl: '' } })),
        remove: vi.fn(() => Promise.resolve({ data: null, error: null })),
      })),
    },
  },
}));

// Mock MasterBus
//
// TEST-INFRA FIX 2026-08-15: this mock used to expose exactly three methods —
// emit, on, off — and TWO OF THOSE DO NOT EXIST on the real MasterBusCore. The
// real surface is subscribe / emit / subscribeDebounced / getOrCreateChannel /
// removeRegisteredChannel / onEvent / init / reset / ... Any module that
// subscribes at import time (AchievementTriggerService does, at module scope)
// therefore threw `masterBus.subscribe is not a function` while the test file
// was still being collected, which fails the WHOLE SUITE before a single test
// runs. That is the single largest cause of the red suite: the code was fine
// and the harness was lying about it.
//
// Mirrors the real contract where it matters: subscribe() returns an
// unsubscribe function, and getOrCreateChannel() returns a chainable channel.
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    init: vi.fn(() => ({ online: true })),
    // The real subscribe returns an unsubscribe function. Handing back
    // undefined made every `const off = masterBus.subscribe(...)` + `off()`
    // cleanup throw on unmount.
    subscribe: vi.fn(() => vi.fn()),
    subscribeDebounced: vi.fn(() => vi.fn()),
    emit: vi.fn(),
    onEvent: vi.fn(() => vi.fn()),
    executeOptimistic: vi.fn(async (_e: unknown, _p: unknown, fn: () => unknown) => fn?.()),
    getOrCreateChannel: vi.fn(() => {
      const ch: Record<string, unknown> = {};
      ch.on = vi.fn(() => ch);
      ch.subscribe = vi.fn((cb?: (s: string) => void) => {
        cb?.('SUBSCRIBED');
        return ch;
      });
      ch.unsubscribe = vi.fn(() => Promise.resolve('ok'));
      ch.send = vi.fn(() => Promise.resolve('ok'));
      ch.track = vi.fn(() => Promise.resolve('ok'));
      ch.presenceState = vi.fn(() => ({}));
      return ch;
    }),
    removeRegisteredChannel: vi.fn(),
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    hasChannel: vi.fn(() => false),
    getChannelCount: vi.fn(() => 0),
    getStatus: vi.fn(() => ({ online: true })),
    isOnline: vi.fn(() => true),
    reset: vi.fn(),
    getDiagnostics: vi.fn(() => ({ subscribers: {}, channels: [], eventLog: [] })),
    getEventLog: vi.fn(() => []),
    clearEventLog: vi.fn(),
  },
  // Some modules import the hook rather than the singleton.
  useMasterBusSubscription: vi.fn(),
}));

// Mock framer-motion with proper React.createElement.
//
// This used to hardcode ONLY `motion.div` and `motion.button`. Every other
// tag - motion.ol, motion.ul, motion.li, motion.path, motion.span - came back
// `undefined`, so any component using one threw "Element type is invalid" the
// moment a test tried to render it. The practical effect was that those
// components could not be render-tested at all, which is why a page-level
// crash could ship with a fully green suite.
//
// A Proxy covers every tag, present and future, so the harness can never
// again be the reason a component is untested.
vi.mock('framer-motion', async () => {
  const React = (await vi.importActual('react')) as typeof import('react');
  const actual = await vi.importActual('framer-motion');

  /** Props framer-motion consumes itself; forwarding them to the DOM makes
   *  React warn about unknown attributes and pollutes every snapshot. */
  const MOTION_ONLY = new Set([
    'variants',
    'initial',
    'animate',
    'exit',
    'transition',
    'whileHover',
    'whileTap',
    'whileFocus',
    'whileDrag',
    'whileInView',
    'layout',
    'layoutId',
    'drag',
    'dragConstraints',
    'onAnimationStart',
    'onAnimationComplete',
    'viewport',
    'custom',
  ]);

  const strip = (props: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(props ?? {})) {
      if (!MOTION_ONLY.has(k)) out[k] = props[k];
    }
    return out;
  };

  const cache = new Map<string, unknown>();
  const motionProxy = new Proxy(
    {},
    {
      get(_target, tag: string) {
        if (typeof tag !== 'string') return undefined;
        if (!cache.has(tag)) {
          const Component = React.forwardRef<unknown, Record<string, unknown>>((props, ref) =>
            React.createElement(tag, { ...strip(props), ref })
          );
          Component.displayName = `motion.${tag}`;
          cache.set(tag, Component);
        }
        return cache.get(tag);
      },
    }
  );

  return {
    ...actual,
    motion: motionProxy,
    AnimatePresence: (props: any) => props.children,
  };
});

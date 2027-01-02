/* Render-harness stand-in for src/lib/supabase.ts: every read answers from
   Kings Club fixtures so the pages render offline. Never shipped. */
import { fixtures, rpcFixtures } from './fixtures';

type Result = { data: unknown; error: null; count?: number };

/* Tables whose reads are keyed by .eq() (the tournament page reads one row by id). */
const EQ_KEYED = new Set(['tournaments', 'tournament_players_public']);

function builder(rows: unknown, single = false, eqKeyed = false): any {
  const all = Array.isArray(rows) ? rows : rows == null ? [] : [rows];
  let mode: 'list' | 'single' = single ? 'single' : 'list';
  /* Honour .in() on a column every row carries (the cashout and agent reads filter by id lists). */
  const filters: Array<(r: any) => boolean> = [];
  const keyed = (c: string) => all.length > 0 && all.every((r: any) => r && c in r);
  const filtered = () => all.filter((r) => filters.every((f) => f(r)));
  const result = (): Result => {
    const list = filtered();
    return mode === 'single'
      ? { data: list[0] ?? null, error: null }
      : {
          data: Array.isArray(rows) || rows == null ? list : rows,
          error: null,
          count: list.length,
        };
  };
  const target: any = {
    eq: (c: string, v: unknown) => {
      if (eqKeyed && keyed(c)) filters.push((r) => r[c] === v);
    },
    in: (c: string, v: unknown[]) => {
      if (keyed(c) && Array.isArray(v)) filters.push((r) => v.includes(r[c]));
    },
    then: (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(ok, bad),
    catch: (bad: (e: unknown) => unknown) => Promise.resolve(result()).catch(bad),
    finally: (f: () => void) => Promise.resolve(result()).finally(f),
    maybeSingle: () => {
      mode = 'single';
    },
    single: () => {
      mode = 'single';
    },
  };
  const proxy: any = new Proxy(target, {
    get(t, key) {
      if (key in t) {
        const v = t[key];
        return typeof v === 'function' && key !== 'then' && key !== 'finally' && key !== 'catch'
          ? (...a: unknown[]) => (v(...a), proxy)
          : v;
      }
      return () => proxy;
    },
  });
  return proxy;
}

function chain(rows: unknown) {
  const b = builder(rows);
  return b;
}

const channel = () => {
  const c: any = {
    on: () => c,
    subscribe: (cb?: (s: string) => void) => (cb?.('SUBSCRIBED'), c),
    unsubscribe: () => Promise.resolve('ok'),
    send: () => Promise.resolve('ok'),
    track: () => Promise.resolve('ok'),
    presenceState: () => ({}),
  };
  return c;
};

const user = { id: fixtures.ownerId, email: 'owner@kings.club', user_metadata: {} };
const session = { access_token: 'h', refresh_token: 'h', expires_at: 4e9, user };

/* Two-factor (staff step-up, 2026-12-11). localStorage
   `harness_mfa_verified` = '1' renders an enrolled account; anything else an
   account with no factor. No secret here is real: a fixed demo key. */
const mfaVerified = () => {
  try {
    return localStorage.getItem('harness_mfa_verified') === '1';
  } catch {
    return false;
  }
};
const secondFactorStatus = () => ({
  signed_in: true,
  aal: 'aal1',
  staff: true,
  has_verified_factor: mfaVerified(),
  required: false,
  prompt_enrollment: !mfaVerified(),
  blocked: false,
});
/* The shape supabase-js returns: the raw SVG after an unescaped prefix. */
const DEMO_QR =
  'data:image/svg+xml;utf-8,' +
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" shape-rendering="crispEdges"><rect width="21" height="21" fill="#fff"/><path d="M0 0h7v7H0zM14 0h7v7h-7zM0 14h7v7H0z" fill="#000"/><path d="M1 1h5v5H1zM15 1h5v5h-5zM1 15h5v5H1z" fill="#fff"/><path d="M2 2h3v3H2zM16 2h3v3h-3zM2 16h3v3H2zM9 1h1v2H9zM11 3h2v1h-2zM8 8h2v2H8zM12 9h3v1h-3zM9 12h1v3H9zM14 14h2v2h-2zM17 12h2v1h-2zM12 17h3v1h-3zM18 17h2v3h-2z" fill="#000"/></svg>';
const mfa = {
  listFactors: () =>
    Promise.resolve({
      data: { all: mfaVerified() ? [{ id: 'demo', factor_type: 'totp', status: 'verified' }] : [] },
      error: null,
    }),
  challenge: () => Promise.resolve({ data: { id: 'demo-challenge' }, error: null }),
  verify: () => Promise.resolve({ data: null, error: { message: 'Invalid TOTP code entered' } }),
  enroll: () =>
    Promise.resolve({
      data: {
        id: 'demo',
        totp: { qr_code: DEMO_QR, secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', uri: '' },
      },
      error: null,
    }),
  unenroll: () => Promise.resolve({ data: {}, error: null }),
};

export const supabase: any = {
  from: (table: string) => {
    const b: any = EQ_KEYED.has(table)
      ? builder(fixtures.tables[table] ?? [], false, true)
      : chain(fixtures.tables[table] ?? []);
    return b;
  },
  rpc: (name: string, args?: unknown) => {
    const fixture = rpcFixtures[name] ?? null;
    return chain(
      name === 'fn_ca_my_second_factor_status'
        ? secondFactorStatus()
        : typeof fixture === 'function'
          ? fixture(args)
          : fixture
    );
  },
  channel,
  removeChannel: () => Promise.resolve('ok'),
  removeAllChannels: () => Promise.resolve([]),
  getChannels: () => [],
  realtime: { setAuth: () => Promise.resolve(), connect: () => undefined, isConnected: () => true },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
  storage: {
    from: () => ({
      getPublicUrl: (p: string) => ({ data: { publicUrl: p } }),
      upload: () => Promise.resolve({ data: null, error: null }),
    }),
  },
  auth: {
    getSession: () => Promise.resolve({ data: { session }, error: null }),
    getUser: () => Promise.resolve({ data: { user }, error: null }),
    refreshSession: () => Promise.resolve({ data: { session }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    signOut: () => Promise.resolve({ error: null }),
    mfa,
  },
};
export const REQUEST_TOKEN_MARGIN_MS = 90_000;
export async function requestAccessToken() {
  return 'h';
}
export async function getAuthUser() {
  return { data: { user }, error: null };
}
export type SupabaseClient = typeof supabase;
export default supabase;

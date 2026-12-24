/* Offline stand-in for src/lib/supabase.ts in the money popup cases. Every
   answer arrives late, the way a real one does, so a popup opens on its loading
   state and grows. Nothing leaves the page and no write is ever answered. */
export const FIXTURE_USER_ID = '00000000-0000-4000-8000-0000000000aa';
export const CLUB_ID = '00000000-0000-4000-8000-0000000000c1';
export const UNION_ID = '00000000-0000-4000-8000-0000000000d1';
export const ANSWER_DELAY_MS = 200;

const people = Array.from({ length: 14 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
  user_id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
  member_id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
  club_id: CLUB_ID,
  username: `fixture_player_${i}`,
  display_name: `Fixture Player ${i}`,
  alias: `Fixture ${i}`,
  nickname: `Fixture ${i}`,
  role: 'member',
  status: 'active',
  chip_balance: 1250.5,
  agent_wallet_balance: 0,
  avatar_url: null,
  is_agent: false,
}));
const movements = Array.from({ length: 12 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`,
  type: 'credit',
  transaction_type: 'admin_grant',
  category: 'club_bank_send',
  amount: 100 + i,
  diamonds: 100 + i,
  balance_after: 1000 + i,
  description: 'Fixture movement',
  direction: 'in',
  created_at: new Date(Date.UTC(2026, 11, 24, 12, i)).toISOString(),
}));
const rowsFor: Record<string, unknown> = {
  club_members: [{ ...people[0], role: 'owner', chip_balance: 5000, club_id: CLUB_ID }],
  profiles: [{ ...people[0], id: FIXTURE_USER_ID, diamonds: 250000, diamond_balance: 250000 }],
  clubs: [{ id: CLUB_ID, name: 'Fixture Club', chip_treasury: 90000, union_id: UNION_ID }],
  unions: [{ id: UNION_ID, name: 'Fixture Union', owner_id: FIXTURE_USER_ID }],
  union_clubs: [
    { club_id: CLUB_ID, union_id: UNION_ID, clubs: { id: CLUB_ID, name: 'Fixture Club' } },
  ],
  diamond_transactions: movements,
  union_wallet_transactions: movements,
  fn_club_cashier_members: people,
  fn_my_wallet_ledger: movements,
  fn_club_bank_ledger: movements,
  fn_promo_wallet_ledger: movements,
  fn_player_spendable_balance: 5000,
  fn_club_money_panel: {
    ok: true,
    authorized: true,
    scope: 'club',
    in_union: false,
    union_id: null,
    club_name: 'Fixture Club',
    chip_treasury: 90000,
    club_bank: 90000,
    role: 'owner',
    diamonds: 250000,
  },
  fn_cashier_mint_scope: 'club',
  fn_ca_bridge_rate: 100,
  get_my_full_profile: [
    { ...people[0], id: FIXTURE_USER_ID, diamonds: 250000, diamond_balance: 250000 },
  ],
};

const late = <V>(value: V) =>
  new Promise<V>((done) => setTimeout(() => done(value), ANSWER_DELAY_MS));

function builder(value: unknown): any {
  let single = false;
  const answer = () =>
    late(
      single
        ? { data: Array.isArray(value) ? (value[0] ?? null) : value, error: null }
        : { data: value, error: null, count: Array.isArray(value) ? value.length : 0 }
    );
  const target: any = {
    then: (ok: any, bad?: any) => answer().then(ok, bad),
    catch: (bad: any) => answer().catch(bad),
    finally: (f: any) => answer().finally(f),
  };
  const proxy: any = new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'maybeSingle' || key === 'single') return () => ((single = true), proxy);
      return () => proxy;
    },
  });
  return proxy;
}
const channel = () => {
  const c: any = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === 'then'
          ? undefined
          : k === 'unsubscribe'
            ? () => Promise.resolve('ok')
            : k === 'presenceState'
              ? () => ({})
              : () => c,
    }
  );
  return c;
};
const user = { id: FIXTURE_USER_ID, email: 'fixture@smarter.poker', user_metadata: {} };
const session = { access_token: 'fixture', refresh_token: 'fixture', expires_at: 4e9, user };
export const supabase: any = {
  from: (table: string) => builder(rowsFor[table] ?? []),
  rpc: (name: string) => builder(rowsFor[name] ?? null),
  channel,
  removeChannel: () => Promise.resolve('ok'),
  removeAllChannels: () => Promise.resolve([]),
  getChannels: () => [],
  realtime: { setAuth: () => undefined, connect: () => undefined },
  functions: { invoke: () => late({ data: null, error: null }) },
  auth: {
    getSession: () => Promise.resolve({ data: { session }, error: null }),
    getUser: () => Promise.resolve({ data: { user }, error: null }),
    refreshSession: () => Promise.resolve({ data: { session }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    signOut: () => Promise.resolve({ error: null }),
  },
};
export const REQUEST_TOKEN_MARGIN_MS = 90_000;
export const requestAccessToken = async () => 'fixture';
export const getAuthUser = async () => user;
export type SupabaseClient = typeof supabase;
export default supabase;

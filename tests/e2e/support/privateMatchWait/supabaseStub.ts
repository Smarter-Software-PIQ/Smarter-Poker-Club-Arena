/**
 * One private match in memory, answering the real TablePage the way the
 * database does: rows through from(), the match's doors through rpc(). The
 * spec changes `window.__match` and the page finds out the way it does live,
 * from its own reads.
 */
export const HERO = 'a0000000-0000-4000-8000-000000000002';
export const FRIEND = 'a0000000-0000-4000-8000-000000000005';
export const MATCH = 'c0000000-0000-4000-8000-000000000001';
export const TABLE = 'd0000000-0000-4000-8000-000000000001';
const CLUB = 'b0000000-0000-4000-8000-000000000001';

export interface MatchWorld {
  seats: string[];
  status: string;
  creator: string;
  closedByCreator: boolean;
  dueInMs: number;
  /** The next answer of the close door; null closes the match. */
  refuse: string | null;
  calls: string[];
}
declare global {
  interface Window {
    __match: MatchWorld;
  }
}
const world = (window.__match ??= {
  seats: [HERO],
  status: 'REGISTERING',
  creator: HERO,
  closedByCreator: false,
  dueInMs: 95 * 60_000,
  refuse: null,
  calls: [],
});
const born = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const rows = (table: string): Record<string, unknown>[] => {
  switch (table) {
    case 'tables':
      return [
        {
          id: TABLE,
          name: '5 Chip Spin NLH',
          club_id: CLUB,
          union_id: null,
          tournament_id: MATCH,
          max_players: 3,
          status: 'waiting',
          game_type: 'NLH',
          game_variant: 'nlh',
          small_blind: 10,
          big_blind: 20,
          arena: { id: CLUB, asset: 'chips', is_platform: false, union_id: null },
        },
      ];
    case 'tournaments':
      return [
        {
          id: MATCH,
          name: '5 Chip Spin NLH',
          club_id: CLUB,
          union_id: null,
          status: world.status,
          variant: 'spin',
          tournament_type: 'SPIN',
          format_contract: 'spin-v1',
          max_players: 3,
          buy_in_amount: 5,
          buy_in_fee: 0,
          starting_chips: 300,
          current_level: 0,
          blind_structure: [{ level: 1, smallBlind: 10, bigBlind: 20, durationMinutes: 3 }],
          start_time: iso(born + 600_000),
          created_at: iso(born),
        },
      ];
    case 'table_seats':
      return world.seats.map((user_id, i) => ({
        table_id: TABLE,
        seat_number: i + 1,
        user_id,
        stack: 0,
        is_sitting_out: false,
        joined_at: iso(born),
        left_at: null,
      }));
    case 'profiles':
    case 'ca_listed_profiles':
      return [
        { id: HERO, username: 'KingFish', display_name: 'KingFish', avatar_url: null },
        { id: FRIEND, username: 'Rivera', display_name: 'Rivera', avatar_url: null },
      ];
    case 'clubs':
      return [{ id: CLUB, name: 'Kings Club', union_id: null, is_union: false }];
    default:
      return [];
  }
};

const live = () => world.status === 'REGISTERING' && world.seats.length < 3;
const doors: Record<string, () => unknown> = {
  fn_db_now: () => iso(Date.now()),
  fn_private_game_hold_state: () => ({
    ok: true,
    held: true,
    is_creator: world.creator === HERO,
    ...(world.creator === HERO ? { invite_token: 'tok_abcdefghijklmnop' } : {}),
    inviter_name: world.creator === HERO ? null : 'Rivera',
    admitted: world.creator !== HERO,
    permanent_private: true,
    exclusive: true,
    table_id: TABLE,
    live: live(),
    outcome: live() ? 'holding' : 'started',
    seats_held: 2,
    held_open: 3 - world.seats.length,
    // Production's rolling 15 minutes: never the refund.
    hold_expires_at: iso(Date.now() + 900_000),
  }),
  fn_private_match_refund_promise: () => ({
    ok: true,
    tournament_id: MATCH,
    format: 'spin',
    is_creator: world.creator === HERO,
    state: world.closedByCreator
      ? 'closed_by_creator'
      : world.status === 'CANCELLED'
        ? 'refunded'
        : live()
          ? 'waiting'
          : 'starting',
    seated: world.seats.length,
    seats: 3,
    refund_due_at: live() ? iso(born + world.dueInMs) : null,
    refund_basis: live() ? 'unfilled_timeout' : null,
    refund_checked_every_seconds: live() ? 600 : null,
    platform_frozen: false,
    server_now: iso(Date.now()),
  }),
  fn_close_private_seat_first_match: () => {
    if (world.refuse) return { ok: false, reason: world.refuse };
    const refunded_count = world.seats.length;
    Object.assign(world, { status: 'CANCELLED', closedByCreator: true, seats: [] });
    return { ok: true, closed: true, already_closed: false, refunded_count };
  },
};

type Row = Record<string, unknown>;
function query(all: Row[], single = false) {
  const tests: Array<(r: Row) => boolean> = [];
  let one = single;
  const result = () => {
    const data = all.filter((r) => tests.every((t) => t(r)));
    return { data: one ? (data[0] ?? null) : data, error: null, count: data.length };
  };
  const known: Record<string, (...a: never[]) => void> = {
    eq: (c: string, v: unknown) => tests.push((r) => !(c in r) || r[c] === v),
    is: (c: string, v: unknown) => tests.push((r) => !(c in r) || r[c] === v),
    in: (c: string, v: unknown[]) => tests.push((r) => !(c in r) || v.includes(r[c])),
    single: () => (one = true),
    maybeSingle: () => (one = true),
  } as never;
  const q: unknown = new Proxy(
    {},
    {
      get: (_, key: string) => {
        if (key === 'then' || key === 'catch' || key === 'finally') {
          const p = Promise.resolve(result()) as unknown as Record<
            string,
            (...a: unknown[]) => unknown
          >;
          return p[key].bind(p);
        }
        return (...args: never[]) => (known[key]?.(...args), q);
      },
    }
  );
  return q;
}
const answer = (data: unknown) => {
  const done = Promise.resolve({ data, error: null });
  const q: unknown = new Proxy(done, {
    get: (t, key: string) =>
      key === 'then' || key === 'catch' || key === 'finally'
        ? (t as never as Record<string, (...a: unknown[]) => unknown>)[key].bind(t)
        : () => q,
  });
  return q;
};
const channel = () => {
  const c = {
    on: () => c,
    subscribe: () => c,
    unsubscribe: () => Promise.resolve('ok'),
    send: () => Promise.resolve('ok'),
    track: () => Promise.resolve('ok'),
    presenceState: () => ({}),
    state: 'joined',
    topic: 'fixture',
  };
  return c;
};
const user = { id: HERO, email: 'hero@example.com', user_metadata: {} };
const session = { access_token: 'h', refresh_token: 'h', expires_at: 4e9, user };
export const supabase = {
  from: (table: string) => query(rows(table)),
  rpc: (name: string) => {
    world.calls.push(name);
    return answer(doors[name]?.() ?? null);
  },
  channel,
  removeChannel: () => Promise.resolve('ok'),
  getChannels: () => [],
  realtime: { setAuth: () => undefined, connect: () => undefined, isConnected: () => true },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
  storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: p } }) }) },
  auth: {
    getSession: () => Promise.resolve({ data: { session }, error: null }),
    getUser: () => Promise.resolve({ data: { user }, error: null }),
    refreshSession: () => Promise.resolve({ data: { session }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    signOut: () => Promise.resolve({ error: null }),
  },
};
export const REQUEST_TOKEN_MARGIN_MS = 90_000;
export const WAKE_GET_RETRY_WINDOW_MS = 5_000;
export const WAKE_GET_RETRY_DELAY_MS = 300;
export const REALTIME_DEGRADED_COOLDOWN_MS = 1_000;
export const noteSupabaseForegroundWake = () => undefined;
export const markRealtimeSignedOut = () => undefined;
export const sendRest = () => Promise.resolve(new Response('null'));
export const requestAccessToken = () => Promise.resolve('h');
export const getAuthUser = () => Promise.resolve({ data: { user }, error: null });
export default supabase;

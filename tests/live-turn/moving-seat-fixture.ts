/** One player, up to three tables, and every frame they could see: the fixture
 *  behind moved-seat.pw.ts and arriving-at-a-table.pw.ts. The engine speaks the
 *  production protocol and Supabase answers in the browser at production-like
 *  latency. Nothing leaves this machine. */
import { TERMS_REVISION } from '../../src/components/legal/legalDates';
import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { PLAYER, newBackend, signIn } from '../stale-client/mock-backend';

const ENGINE_HOST = 'engine.smarter.poker';
export const FROM = '7a8b0000-0000-4000-8000-0000000000e1';
export const TO = '7a8b0000-0000-4000-8000-0000000000e2';
export const NEXT = '7a8b0000-0000-4000-8000-0000000000e3';
/** The Lightning room the chair at FROM is taken into. */
export const ROOM = '7a8b0000-0000-4000-8000-0000000000e5';
export const LAST = '7a8b0000-0000-4000-8000-0000000000e4';
const TABLES = [FROM, TO, NEXT, LAST];
const CLUSTER = 'c1a50000-0000-4000-8000-0000000000e1';
const TOURNAMENT = '70a40000-0000-4000-8000-0000000000e1';
/** The event of a second chair, for a player in two tournaments at once. */
const OTHER_TOURNAMENT = '70a40000-0000-4000-8000-0000000000e2';
const CLUB = 'c1ab0000-0000-4000-8000-0000000000e1';
export const HERO_SEAT: Record<string, number> = {
  [FROM]: 8,
  [TO]: 4,
  [NEXT]: 6,
  [LAST]: 2,
  [ROOM]: 5,
};
const NAME: Record<string, string> = {
  [FROM]: 'Fixture Free Buy - Table 13',
  [TO]: 'Fixture Free Buy - Table 46',
  [NEXT]: 'Fixture Free Buy - Table 7',
  [LAST]: 'Fixture Free Buy - Table 21',
};

const PREFIX: Record<string, string> = {
  [FROM]: 'Old',
  [TO]: 'New',
  [NEXT]: 'Next',
  [LAST]: 'Last',
  [ROOM]: 'Room',
};
const villain = (table: string, seat: number) =>
  `0bb0ffee-0000-4000-8000-0000000${table.slice(-2)}0${String(seat).padStart(2, '0')}`;
const villainName = (table: string, seat: number) => `${PREFIX[table]}${seat}`;

export type Game = 'tournament' | 'cash';

/** The player's own turn, as the engine publishes it: `leftMs` still on a 15 s clock. */
export interface HeroTurn {
  leftMs: number;
}
const TURN_MS = 15_000;
export const CARDS = [
  { rank: 'A', suit: 's' },
  { rank: 'K', suit: 'd' },
];

function snapshot(
  table: string,
  hand: number,
  heroSeated: boolean,
  game: Game,
  turn: HeroTurn | null = null
) {
  const now = Date.now();
  const startedAt = turn ? now - (TURN_MS - turn.leftMs) : 0;
  const players = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    .filter((seat) => seat !== HERO_SEAT[table] || heroSeated)
    .map((seat) => {
      const hero = seat === HERO_SEAT[table];
      return {
        seat,
        user_id: hero ? PLAYER : villain(table, seat),
        username: hero ? 'Fixture' : villainName(table, seat),
        avatar_url: '',
        equipped_frame: '',
        equipped_aura: '',
        stack: 5000,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_disconnected: false,
        time_bank_remaining: 40,
        time_bank_uses_remaining: 2,
        position: '',
        session_baseline: 0,
        is_waiting_for_bb: false,
        is_mucked: false,
        hand_name: '',
      };
    });
  return {
    table_id: table,
    hand_id: `4a4d0000-0000-4000-8000-${String(hand).padStart(12, '0')}`,
    hand_number: hand,
    pot: 1200,
    community_cards: [],
    community_cards2: [],
    community_cards3: [],
    hand_variant: 'nlh',
    ante: 800,
    ante_mode: 'big_blind',
    current_bet: 800,
    current_player: turn ? PLAYER : null,
    dealer_seat: 3,
    stage: 'preflop',
    winner_ids: [],
    winners: [],
    min_raise: 800,
    last_raise: 800,
    betting_structure: 'no_limit',
    action_context: turn ? `hand-${hand}:preflop:${HERO_SEAT[table]}` : null,
    turn_start_time_ms: startedAt,
    turn_duration_ms: turn ? TURN_MS : 0,
    server_time_ms: now,
    discard_deadline_ms: null,
    discard_deadlines: {},
    discard_duration_ms: 0,
    turn_deadline_ms: turn ? startedAt + TURN_MS : 0,
    time_bank_active: false,
    disconnect_states: {},
    max_seats: 9,
    is_anonymous: false,
    waiting_for_bb_user_ids: [],
    post_bb_deferred_user_ids: [],
    posting_bb_user_ids: [],
    pots: [],
    action_history: [],
    players,
  };
}

export interface Timing {
  /** The `tables` row read (the slow one in production). */
  table: number;
  /** The seat roster read. */
  roster: number;
  /** SUBSCRIBE to first SNAPSHOT. */
  engine: number;
  /** Every other REST read. */
  rest: number;
}

class TwoTableEngine {
  private sockets = new Set<WebSocketRoute>();
  private seq = 0;
  readonly state = new Map<string, ReturnType<typeof snapshot>>();
  /** Tables whose engine never answers a SUBSCRIBE. */
  readonly silent = new Set<string>();
  /** Tables where the player holds cards: re-sent on every SUBSCRIBE and RESYNC. */
  readonly dealt = new Map<string, number>();
  constructor(readonly timing: Timing) {}

  private sendCards(ws: WebSocketRoute, tableId: string): void {
    const hand = this.dealt.get(tableId);
    if (hand === undefined) return;
    ws.send(
      JSON.stringify({
        type: 'USER_EVENT',
        tableId,
        payload: {
          kind: 'hole_cards',
          row: {
            table_id: tableId,
            user_id: PLAYER,
            seat_number: HERO_SEAT[tableId],
            hand_number: hand,
            cards: CARDS,
          },
        },
      })
    );
  }

  /** New state for a table, to every open socket. */
  publish(tableId: string, state: ReturnType<typeof snapshot>): void {
    this.state.set(tableId, state);
    for (const ws of this.sockets) {
      ws.send(JSON.stringify({ type: 'SNAPSHOT', tableId, seq: ++this.seq, state }));
      this.sendCards(ws, tableId);
    }
  }

  /** The link drops; the page reconnects by itself. */
  async drop(): Promise<void> {
    for (const ws of [...this.sockets]) await ws.close({ code: 1012, reason: 'link lost' });
    this.sockets.clear();
  }

  async install(page: Page): Promise<void> {
    await page.routeWebSocket(
      (url) => url.hostname === ENGINE_HOST,
      (ws) => {
        this.sockets.add(ws);
        ws.onClose(() => this.sockets.delete(ws));
        ws.onMessage((data) => {
          const msg = JSON.parse(String(data)) as { type?: string; tableId?: string };
          const tableId = msg.tableId;
          if (!tableId || this.silent.has(tableId)) return;
          if (msg.type === 'SUBSCRIBE' || msg.type === 'RESYNC') {
            setTimeout(() => {
              if (msg.type === 'SUBSCRIBE') {
                ws.send(JSON.stringify({ type: 'SUBSCRIBED', tableId }));
              }
              const state = this.state.get(tableId);
              if (state)
                ws.send(JSON.stringify({ type: 'SNAPSHOT', tableId, seq: ++this.seq, state }));
              this.sendCards(ws, tableId);
            }, this.timing.engine);
          }
        });
      }
    );
    await page.route(
      (url) => url.hostname === ENGINE_HOST,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
          body: JSON.stringify({ ok: true, success: true, status: 'ok' }),
        })
    );
  }

  /** The balancer's private word to the table it is taking the player from. */
  seatMoved(from: string, to: string): void {
    for (const ws of this.sockets)
      ws.send(
        JSON.stringify({
          type: 'EVENT',
          tableId: from,
          seq: 9001,
          ts: Date.now(),
          payload: {
            type: 'seat_moved',
            table_id: from,
            user_id: PLAYER,
            to_table_id: to,
            to_seat: HERO_SEAT[to],
            timestamp: Date.now(),
          },
        })
      );
  }
}

const seatRow = (
  table: string,
  seat: number,
  user: string,
  name: string,
  tournament: string | null
) => ({
  id: `5ea70000-0000-4000-8000-${table.slice(-1)}${String(seat).padStart(11, '0')}`,
  table_id: table,
  seat_number: seat,
  user_id: user,
  player_id: user,
  stack: 5000,
  status: 'active',
  is_sitting_out: false,
  is_away: false,
  left_at: null,
  horse_id: null,
  joined_at: new Date().toISOString(),
  club_id: CLUB,
  profiles: { id: user, username: name, alias: name, avatar_url: null, arena_avatar_url: null },
  tables: {
    id: table,
    tournament_id: tournament,
    name: NAME[table],
    status: 'playing',
  },
});

const tableRow = (id: string, game: Game, tournament: string | null) => ({
  id,
  club_id: CLUB,
  union_id: null,
  tournament_id: tournament,
  cluster_id: game === 'cash' ? CLUSTER : null,
  arena: { id: CLUB, asset: 'chips', is_platform: false, union_id: null },
  name: NAME[id],
  game_variant: 'nlh',
  game_type: game,
  status: 'playing',
  stakes: '25/50',
  small_blind: 400,
  big_blind: 800,
  max_players: 9,
  current_players: 9,
  is_deleted: false,
  created_at: '2026-12-22T00:00:00Z',
});

export interface OpenOptions {
  /** Record from the first byte of the first document instead of settling. */
  settle?: boolean;
  /** Where the page starts; the table itself unless named. */
  path?: string;
  /** Every table the player is sitting at. */
  seatedAt?: string[];
  /** How long the theme read hangs; the usual delay unless named. */
  theme?: number;
  /** The player bought in for Lightning at FROM; `openRoom()` opens it. */
  lightning?: boolean;
}

export async function open(
  page: Page,
  timing: Timing,
  game: Game = 'tournament',
  {
    settle = true,
    path = `table/${FROM}`,
    seatedAt = [FROM],
    theme,
    lightning = false,
  }: OpenOptions = {}
) {
  let heroAt = seatedAt[0];
  const seats = new Set(seatedAt);
  const twoEvents = seatedAt.length > 1;
  const eventOf = (id: string) =>
    game !== 'tournament'
      ? null
      : twoEvents && (id === NEXT || id === LAST)
        ? OTHER_TOURNAMENT
        : TOURNAMENT;
  const engine = new TwoTableEngine(timing);
  engine.state.set(FROM, snapshot(FROM, 210, true, game));
  engine.state.set(TO, snapshot(TO, 87, true, game));
  engine.state.set(NEXT, snapshot(NEXT, 55, true, game));
  engine.state.set(LAST, snapshot(LAST, 31, true, game));
  const events = [TOURNAMENT, OTHER_TOURNAMENT].map((id) => ({
    id,
    club_id: CLUB,
    name: id === TOURNAMENT ? 'Fixture Free Buy' : 'Fixture Nightly',
    game_type: 'nlh',
    variant: 'nlh',
    tournament_type: 'mtt',
    format_contract: 'mtt-v1',
    status: 'RUNNING',
    buy_in_amount: 0,
    buy_in_fee: 0,
    starting_chips: 5000,
    current_level: 3,
    level_started_at: new Date().toISOString(),
    start_time: new Date().toISOString(),
    started_at: new Date().toISOString(),
    current_players: 90,
    max_players: 500,
    table_size: 9,
    on_break: false,
  }));
  let roomOpen = false;
  if (lightning) {
    const hand = snapshot(ROOM, 501, true, game);
    engine.state.set(ROOM, {
      ...hand,
      lightning_original_top_up: true,
      lightning: {
        hand_id: hand.hand_id,
        cluster_id: CLUSTER,
        name: 'NLH 400/800 Lightning Games',
        small_blind: 400,
        big_blind: 800,
        variant: 'nlh',
        fast_fold_available: true,
        fold_on_turn: true,
      },
    } as typeof hand);
    engine.dealt.set(ROOM, 501);
    await page.addInitScript(
      ([anchorTableId, clusterId]) =>
        sessionStorage.setItem(
          'ca.lightning.entry-intent.v1',
          JSON.stringify([{ anchorTableId, clusterId, at: Date.now() }])
        ),
      [FROM, CLUSTER] as const
    );
  }
  const b = newBackend({
    engineHttp: 'answered',
    rpc: {
      ...(lightning
        ? {
            fn_lightning_my_session: () => ({
              body: roomOpen
                ? {
                    ok: true,
                    cluster_mode: 'lightning',
                    pool_session_id: ROOM,
                    state: 'active',
                    anchor_table_id: FROM,
                    seat_number: HERO_SEAT[FROM],
                    occupancy_id: '0cc00000-0000-4000-8000-0000000000e5',
                  }
                : { ok: true, cluster_mode: 'lightning', pool_session_id: null, state: null },
            }),
          }
        : {}),
      fn_poker_arena_context: () => ({
        body: {
          arena: { id: CLUB, asset: 'chips', is_platform: false, union_id: null },
          member: true,
          role: 'player',
          cashGamesEnabled: true,
          tournamentsEnabled: true,
        },
      }),
    },
    tables: {
      tournaments: events,
      clubs: [
        {
          id: CLUB,
          slug: 'live-turn-club',
          name: 'Live Turn Club',
          asset: 'chips',
          is_platform: false,
          is_union: false,
          union_id: null,
          owner_id: null,
          member_count: 10,
          created_at: '2026-09-08T00:00:00Z',
        },
      ],
      club_members: [
        { club_id: CLUB, user_id: PLAYER, role: 'member', status: 'active', chip_balance: 5000 },
      ],
      profiles: [
        {
          id: PLAYER,
          username: 'fixture',
          alias: 'Fixture',
          role: 'user',
          diamonds: 0,
          diamond_balance: 0,
          club_arena_tos_accepted_at: '2026-11-17T07:00:00Z',
          club_arena_tos_revision: TERMS_REVISION,
          avatar_url: '/hub/club-arena/default-avatar.png',
          arena_avatar_url: '/hub/club-arena/default-avatar.png',
        },
      ],
      user_table_settings: [{ user_id: PLAYER, auto_time_bank: false }],
    },
  });
  await signIn(page, b);
  const answer = async (
    route: Parameters<Parameters<Page['route']>[1]>[0],
    rows: Record<string, unknown>[],
    delay: number
  ) => {
    await new Promise((r) => setTimeout(r, delay));
    const single = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object');
    await route
      .fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'content-range': `0-${rows.length}/*` },
        body: JSON.stringify(single ? (rows[0] ?? null) : rows),
      })
      .catch(() => undefined);
  };
  await page.route(
    (url) => url.hostname === 'example.supabase.co' && url.pathname.startsWith('/rest/v1/'),
    async (route, request) => {
      if (request.method() !== 'GET') return route.fallback();
      const url = new URL(request.url());
      const name = url.pathname.slice('/rest/v1/'.length);
      const q = url.searchParams;
      const has = (key: string, id: string) => !q.get(key) || q.get(key)!.includes(id);
      if (name === 'tables')
        return answer(
          route,
          TABLES.filter((id) => has('id', id)).map((id) => tableRow(id, game, eventOf(id))),
          timing.table
        );
      if (name === 'table_seats') {
        const rows = TABLES.filter((id) => has('table_id', id))
          .flatMap((id) =>
            [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((seat) => {
              if (seat === HERO_SEAT[id])
                return seats.has(id) ? [seatRow(id, seat, PLAYER, 'Fixture', eventOf(id))] : [];
              return [seatRow(id, seat, villain(id, seat), villainName(id, seat), eventOf(id))];
            })
          )
          .filter((row) => has('user_id', row.user_id));
        return answer(route, rows, timing.roster);
      }
      /* A seat list that includes the player is answered with their row alone:
         the short answer that used to rename every other seat "Player". */
      if (name === 'profiles' && !(q.get('id') ?? '').includes(PLAYER))
        return answer(
          route,
          TABLES.flatMap((id) =>
            [1, 2, 3, 4, 5, 6, 7, 8, 9].map((seat) => ({
              id: villain(id, seat),
              username: villainName(id, seat),
              alias: villainName(id, seat),
              avatar_url: null,
              arena_avatar_url: null,
            }))
          ).filter((row) => has('id', row.id)),
          timing.rest
        );
      if (name === 'tournament_players')
        return answer(
          route,
          [...seats]
            .map((id) => ({
              tournament_id: eventOf(id) ?? '',
              user_id: PLAYER,
              username: 'fixture',
              status: 'playing',
              chips: 5000,
              prize: 0,
              rebuys: 0,
              add_on: false,
              table_id: id,
              seat_number: HERO_SEAT[id],
              club_id: CLUB,
            }))
            .filter((row) => has('tournament_id', row.tournament_id)),
          timing.rest
        );
      if (name === 'tournaments')
        return answer(
          route,
          events.filter((e) => has('id', e.id)),
          timing.rest
        );
      await new Promise((r) =>
        setTimeout(r, name === 'user_theme_settings' ? (theme ?? timing.rest) : timing.rest)
      );
      return route.fallback();
    }
  );
  await page.addInitScript(() => {
    localStorage.setItem('ca_sound_enabled', 'false');
    localStorage.setItem('club_arena_sounds', 'false');
  });
  await engine.install(page);
  if (!settle) await page.addInitScript(recorder);
  await page.goto(path);
  if (!settle) return { engine, move: () => {}, openRoom: () => {} };
  await expect(page.locator('.seat__name', { hasText: 'Old1' }).first()).toBeVisible({
    timeout: 60_000,
  });
  // The player is looking at the old felt, not at its loading cover.
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(2_500);
  return {
    engine,
    openRoom: () => {
      roomOpen = true;
    },
    move: (to: string = TO, from: string = heroAt, turn: HeroTurn | null = null) => {
      heroAt = to;
      seats.delete(from);
      seats.add(to);
      if (turn) {
        engine.state.set(to, snapshot(to, 88, true, game, turn));
        engine.dealt.set(to, 88);
      }
      engine.state.set(from, snapshot(from, 210, false, game));
      engine.seatMoved(from, to);
    },
  };
}

export interface Frame {
  t: number;
  /** Which table's players are on screen. */
  felt: 'old' | 'new' | 'mixed' | 'none' | 'covered';
  /** Players drawn, and chairs in the ring. */
  players: number;
  chairs: number;
  /** The masthead on the felt. */
  brand: string;
  /** The felt's drawn box, in whole px. */
  box: string;
  /** Loading or connection words on screen. */
  words: string;
}

/** Reads the page once per animation frame; only what a player could see. */
export function recorder() {
  const w = window as unknown as { __frames: unknown[]; __stop: boolean };
  w.__frames = [];
  w.__stop = false;
  const t0 = performance.now();
  const seen = (el: Element | null) => {
    if (!el) return false;
    const node = el as HTMLElement & {
      checkVisibility?: (o: Record<string, boolean>) => boolean;
    };
    return node.checkVisibility
      ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      : node.getClientRects().length > 0;
  };
  let last = '';
  const step = () => {
    const names = [...document.querySelectorAll('.seat__name')]
      .filter(seen)
      .map((n) => (n.textContent ?? '').trim());
    const old = names.filter((n) => /^Old\d/i.test(n)).length;
    const fresh = names.filter((n) => /^(New|Next|Last|Room)\d/i.test(n)).length;
    const felt = [...document.querySelectorAll('.table-surface')].filter(seen)[0];
    const rect = felt?.getBoundingClientRect();
    /* The full-page loading cover sits over a felt whose seats are already
         in the document. A felt the player cannot see is not on screen. */
    const covered = [...document.querySelectorAll('.table-art-cover')].some(seen);
    const frame = {
      felt: covered ? 'covered' : old && fresh ? 'mixed' : old ? 'old' : fresh ? 'new' : 'none',
      players: names.length,
      chairs: [...document.querySelectorAll('.seat-wrapper')].filter(seen).length,
      brand: [...document.querySelectorAll('.table-brand__meta')]
        .filter(seen)
        .map((n) => (n.textContent ?? '').replace(/\s+/g, ' ').replace(/\d+:\d\d/g, 'CLOCK'))
        .join('|'),
      box: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : '-',
      words: [
        ...document.querySelectorAll(
          '[data-testid="table-connection-banner"], .multi-table-page__loading, .disconnect-toast'
        ),
      ]
        .filter(seen)
        .map((n) => (n.textContent ?? '').trim())
        .join('|'),
    };
    const key = JSON.stringify(frame);
    if (key !== last) {
      last = key;
      w.__frames.push({ t: Math.round(performance.now() - t0), ...frame });
    }
    if (!w.__stop) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export { snapshot };

export async function record(page: Page) {
  await page.evaluate(recorder);
  return () => recorded(page);
}

export const recorded = async (page: Page): Promise<Frame[]> =>
  page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });

/** A flash is a frame that is neither table: the loading cover, no players, a
 *  mixed ring, or a new felt still missing players sitting at it. */
export const flashesIn = (frames: Frame[]) =>
  frames.filter(
    (f) =>
      f.felt === 'covered' ||
      f.felt === 'none' ||
      f.felt === 'mixed' ||
      (f.felt === 'new' && f.players < 9)
  );

/** A tournament move never flashes: the old felt gives way to the complete new one, once.
 *
 * TheRake, 2026-12-22: "When it moves me to a new table the table flashes four
 * or five times before it shows up on my screen and there is a delay." Every
 * move that player had was a tournament balance or break, 9-max, on desktop.
 *
 * This is the built app, signed in as the fixture player at one table of a
 * tournament, with an engine socket that speaks the production protocol and a
 * Supabase that answers in the browser at production-like latency. The engine
 * moves the seat; every animation frame of the move is read off the page.
 * Nothing leaves this machine. FIXTURE EVIDENCE ONLY.
 *
 * LIVE_TURN_EXPECT_DEFECT=1 asserts the defect instead, for a build that
 * predates the fix: the witness that the suite can fail.
 */
import { TERMS_REVISION } from '../../src/components/legal/legalDates';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { PLAYER, newBackend, signIn } from '../stale-client/mock-backend';

const ENGINE_HOST = 'engine.smarter.poker';
const FROM = '7a8b0000-0000-4000-8000-0000000000e1';
const TO = '7a8b0000-0000-4000-8000-0000000000e2';
const NEXT = '7a8b0000-0000-4000-8000-0000000000e3';
const TABLES = [FROM, TO, NEXT];
const CLUSTER = 'c1a50000-0000-4000-8000-0000000000e1';
const TOURNAMENT = '70a40000-0000-4000-8000-0000000000e1';
const CLUB = 'c1ab0000-0000-4000-8000-0000000000e1';
const EXPECT_DEFECT = process.env.LIVE_TURN_EXPECT_DEFECT === '1';
const HERO_SEAT: Record<string, number> = { [FROM]: 8, [TO]: 4, [NEXT]: 6 };
const NAME: Record<string, string> = {
  [FROM]: 'Fixture Free Buy - Table 13',
  [TO]: 'Fixture Free Buy - Table 46',
  [NEXT]: 'Fixture Free Buy - Table 7',
};

test.skip(!process.env.LIVE_TURN_DIST, 'requires the isolated build under test');

const PREFIX: Record<string, string> = { [FROM]: 'Old', [TO]: 'New', [NEXT]: 'Next' };
const villain = (table: string, seat: number) =>
  `0bb0ffee-0000-4000-8000-0000000${table.slice(-2)}0${String(seat).padStart(2, '0')}`;
const villainName = (table: string, seat: number) => `${PREFIX[table]}${seat}`;

type Game = 'tournament' | 'cash';

function snapshot(table: string, hand: number, heroSeated: boolean, game: Game) {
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
    ...(game === 'tournament' ? { tournament_id: TOURNAMENT } : { cluster_id: CLUSTER }),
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
    current_player: null,
    dealer_seat: 3,
    stage: 'preflop',
    winner_ids: [],
    winners: [],
    min_raise: 800,
    last_raise: 800,
    betting_structure: 'no_limit',
    action_context: null,
    turn_start_time_ms: 0,
    turn_duration_ms: 0,
    server_time_ms: Date.now(),
    discard_deadline_ms: null,
    discard_deadlines: {},
    discard_duration_ms: 0,
    turn_deadline_ms: 0,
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

interface Timing {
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
  constructor(readonly timing: Timing) {}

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
            timestamp: Date.now(),
          },
        })
      );
  }
}

const seatRow = (table: string, seat: number, user: string, name: string, game: Game) => ({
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
    tournament_id: game === 'tournament' ? TOURNAMENT : null,
    name: NAME[table],
    status: 'playing',
  },
});

const tableRow = (id: string, game: Game) => ({
  id,
  club_id: CLUB,
  union_id: null,
  tournament_id: game === 'tournament' ? TOURNAMENT : null,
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

async function open(page: Page, timing: Timing, game: Game = 'tournament', settle = true) {
  let heroAt = FROM;
  const engine = new TwoTableEngine(timing);
  engine.state.set(FROM, snapshot(FROM, 210, true, game));
  engine.state.set(TO, snapshot(TO, 87, true, game));
  engine.state.set(NEXT, snapshot(NEXT, 55, true, game));
  const b = newBackend({
    engineHttp: 'answered',
    rpc: {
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
      tournaments: [
        {
          id: TOURNAMENT,
          club_id: CLUB,
          name: 'Fixture Free Buy',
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
        },
      ],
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
          TABLES.filter((id) => has('id', id)).map((id) => tableRow(id, game)),
          timing.table
        );
      if (name === 'table_seats') {
        const rows = TABLES.filter((id) => has('table_id', id))
          .flatMap((id) =>
            [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((seat) => {
              if (seat === HERO_SEAT[id])
                return heroAt === id ? [seatRow(id, seat, PLAYER, 'Fixture', game)] : [];
              return [seatRow(id, seat, villain(id, seat), villainName(id, seat), game)];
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
          [
            {
              tournament_id: TOURNAMENT,
              user_id: PLAYER,
              username: 'fixture',
              status: 'playing',
              chips: 5000,
              prize: 0,
              rebuys: 0,
              add_on: false,
              table_id: heroAt,
              seat_number: HERO_SEAT[heroAt],
              club_id: CLUB,
            },
          ],
          timing.rest
        );
      await new Promise((r) => setTimeout(r, timing.rest));
      return route.fallback();
    }
  );
  await page.addInitScript(() => {
    localStorage.setItem('ca_sound_enabled', 'false');
    localStorage.setItem('club_arena_sounds', 'false');
  });
  await engine.install(page);
  if (!settle) await page.addInitScript(recorder);
  await page.goto(`table/${FROM}`);
  if (!settle) return { engine, move: () => {} };
  await expect(page.locator('.seat__name', { hasText: 'Old1' }).first()).toBeVisible({
    timeout: 60_000,
  });
  // The player is looking at the old felt, not at its loading cover.
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(2_500);
  return {
    engine,
    move: (to: string = TO) => {
      const from = heroAt;
      heroAt = to;
      engine.state.set(from, snapshot(from, 210, false, game));
      engine.seatMoved(from, to);
    },
  };
}

interface Frame {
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
function recorder() {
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
    const fresh = names.filter((n) => /^(New|Next)\d/i.test(n)).length;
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

async function record(page: Page) {
  await page.evaluate(recorder);
  return () => recorded(page);
}

const recorded = async (page: Page): Promise<Frame[]> =>
  page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });

const CASES: { title: string; timing: Timing }[] = [
  {
    title: 'the table row lands after the roster and before the engine',
    timing: { roster: 120, table: 300, engine: 600, rest: 250 },
  },
  {
    title: 'the engine answers first',
    timing: { roster: 350, table: 450, engine: 60, rest: 250 },
  },
  {
    title: 'the table row lands first',
    timing: { roster: 400, table: 60, engine: 700, rest: 150 },
  },
];

/** A flash is a frame that is neither table: the loading cover, no players, a
 *  mixed ring, or a new felt still missing players sitting at it. */
const flashesIn = (frames: Frame[]) =>
  frames.filter(
    (f) =>
      f.felt === 'covered' ||
      f.felt === 'none' ||
      f.felt === 'mixed' ||
      (f.felt === 'new' && f.players < 9)
  );

async function watchMove(
  page: Page,
  timing: Timing,
  game: Game,
  act: (table: Awaited<ReturnType<typeof open>>) => Promise<void> | void,
  arrives: string
): Promise<Frame[]> {
  const table = await open(page, timing, game);
  const stop = await record(page);
  await act(table);
  await expect(page.locator('.seat__name', { hasText: arrives }).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForTimeout(2_500);
  const frames = await stop();
  await test.info().attach('frames.json', {
    body: JSON.stringify(frames, null, 1),
    contentType: 'application/json',
  });
  if (process.env.LIVE_TURN_PRINT) for (const f of frames) console.log(JSON.stringify(f));
  return frames;
}

/** The old felt, then the whole new one, and nothing between or after. */
function expectOneExchange(frames: Frame[]): void {
  expect(frames[0].felt).toBe('old');
  expect(flashesIn(frames), 'every frame is the old table or the whole new one').toEqual([]);
  const fresh = frames.filter((f) => f.felt === 'new');
  expect(new Set(fresh.map((f) => f.chairs)).size, 'the ring never changes size').toBe(1);
  expect(new Set(fresh.map((f) => f.box)).size, 'the felt never changes size').toBe(1);
  expect(new Set(fresh.map((f) => f.brand)).size, 'the masthead is whole at once').toBe(1);
  expect(
    fresh.filter((f) => /Loading|Connecting|Reconnecting/i.test(f.words)),
    'no loading words over the new table'
  ).toEqual([]);
  expect(frames.slice(frames.indexOf(fresh[0])).every((f) => f.felt === 'new')).toBe(true);
}

for (const game of ['tournament', 'cash'] as const)
  for (const { title, timing } of CASES)
    test(`a ${game} seat moves from the old felt to the whole new one, once: ${title}`, async ({
      page,
    }) => {
      const frames = await watchMove(page, timing, game, (t) => t.move(), 'New1');
      if (EXPECT_DEFECT) {
        expect(flashesIn(frames).length).toBeGreaterThan(0);
        return;
      }
      expectOneExchange(frames);
      expect(page.url()).toContain(TO);
    });

test('a second move before the first was drawn never shows a half-drawn table', async ({
  page,
}) => {
  test.skip(EXPECT_DEFECT, 'the defect is witnessed by the single moves');
  const timing = { roster: 300, table: 300, engine: 700, rest: 200 };
  const frames = await watchMove(
    page,
    timing,
    'tournament',
    async (t) => {
      t.move(TO);
      await page.waitForTimeout(250);
      t.move(NEXT);
    },
    'Next1'
  );
  /* The middle table may be shown on the way (the player did sit there), and
     then without them in it; what may never show is a table half drawn. */
  expect(frames.filter((f) => ['covered', 'none', 'mixed'].includes(f.felt))).toEqual([]);
  expect(page.url()).toContain(NEXT);
});

test('an engine that never answers cannot keep a moved player on the old table', async ({
  page,
}) => {
  test.skip(EXPECT_DEFECT, 'the defect is witnessed by the single moves');
  const timing = { roster: 250, table: 250, engine: 60, rest: 200 };
  const frames = await watchMove(
    page,
    timing,
    'tournament',
    (t) => {
      t.engine.silent.add(TO);
      t.move();
    },
    'New1'
  );
  expect(flashesIn(frames)).toEqual([]);
  const arrived = frames.find((f) => f.felt === 'new')!;
  // The two-second hold, plus the mount of the new page on a slow machine.
  expect(arrived.t).toBeLessThan(4_500);
});

test('a table opened from a link is uncovered with its players on it', async ({ page }) => {
  test.skip(EXPECT_DEFECT, 'a cold open is a different defect from a move');
  await open(page, { roster: 700, table: 60, engine: 1_100, rest: 60 }, 'cash', false);
  await expect(page.locator('.seat__name', { hasText: 'Old1' }).first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(2_000);
  const frames = await recorded(page);
  if (process.env.LIVE_TURN_PRINT) for (const f of frames) console.log(JSON.stringify(f));
  const uncovered = frames.filter((f) => f.box !== '-' && f.felt !== 'covered');
  expect(uncovered.length).toBeGreaterThan(0);
  expect(uncovered.filter((f) => f.players < 9)).toEqual([]);
});

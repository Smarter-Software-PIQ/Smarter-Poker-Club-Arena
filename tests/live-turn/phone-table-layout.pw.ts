/** The phone table's bottom row, hero seat, action pill and top inset.
 *
 * Dan, 2026-11-11, from his phone:
 *   3. The action buttons are far too small. Double them, growing upward until
 *      their top edge sits just under the bottom-center seat box (its name
 *      plate and the hand label under it). The Previous Hand button moves up
 *      with them. The hero's avatar is always the size of every other avatar.
 *   5. The action pill shows the hero's cards ONLY. The hero's own action
 *      (Check, Call, Fold, Bet, Raise, All In) shows on the seat, never in it.
 *   6. Nothing is ever cut off at the top: the notch, the Dynamic Island and
 *      the status bar of an installed app are always cleared.
 *
 * WHY THESE WERE BROKEN. Since 2026-10-25 a portrait phone lays the table out
 * at PHONE_TABLE_LAYOUT_WIDTH_PX (600 CSS px) and the browser scales it down
 * (useTableEnvironment). Every phone rule written as `@media (max-width:
 * 480px)` therefore never matched at the table, including the 2026-11-09
 * doubling of the buttons and the installed-app status bar floor. And the
 * browser reports env(safe-area-inset-top) in unscaled CSS px, so at a scale
 * of 0.65 the notch band was paid at 65% of its height (measured below).
 *
 * This is the built app in real phone viewports, signed in as the fixture
 * player, at a table whose engine socket is answered in the browser. Every
 * measurement is in the 600px layout's own CSS px unless it says device px.
 */
import { SIX_SEAT_PHONE_HERO_RATIO } from '../../src/components/table/mobileAvatarSize';
import { DRAWABLE_SEAT_RINGS } from '../../src/lib/tableSeatGeometry';
import { TERMS_REVISION } from '../../src/components/legal/legalDates';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { verifyLightningStaleCashout } from '../e2e/support/lightningStaleCashout';
import { verifyLightningPreviousHandReview } from '../e2e/support/lightningPreviousHandReview';
import {
  DESKTOP_LIVE_TABLE_SIZES,
  desktopLayoutViolations,
  readDesktopTableLayout,
} from '../e2e/support/desktopLiveTableLayout';
import { buttonOverShownCards, misreadWagers } from '../e2e/support/wagerOwnership';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLAYER, newBackend, signIn } from '../stale-client/mock-backend';

const ENGINE_HOST = 'engine.smarter.poker';
const TABLE = '7ab1e000-0000-4000-8000-0000000000bb';
const ROOM = '11a70000-0000-4000-8000-0000000000b1';
const CLUSTER = 'c1a50000-0000-4000-8000-0000000000b1';
const CLUB = 'c1ab0000-0000-4000-8000-0000000000c1';
/** The bar's button height before this change: the desktop clamp() at the
 *  600px layout width (36.5px + 2.545vw = 51.8px), which every phone drew. */
const PREVIOUS_BUTTON_PX = 51.8;
/** "Just below" the bottom-center seat: no overlap, and no more air than this. */
const MAX_SEAT_GAP_PX = 24;
/** An iPhone 15 Pro's Dynamic Island band, in device px (points). */
const NOTCH_PX = 59;
/** Evidence screenshots are taken at a real iPhone's density; the gate runs
 *  at 1x, which measures the same layout and keeps a failure's trace small. */
const SHOT_DPR = process.env.PHONE_LAYOUT_SHOTS ? 3 : 1;

test.skip(
  !process.env.LIVE_TURN_DIST && process.env.LIVE_TURN_DEV !== '1',
  'requires the isolated client under test'
);
test.skip(({ browserName }) => browserName !== 'chromium', 'safe-area emulation is Chromium CDP');
// A retained trace of this animated table did not finish writing inside the
// test's budget (measured: a red assertion became a 60s timeout). A failure
// keeps its screenshot and every assertion names the measurement it read.
test.use({ trace: 'off', screenshot: 'only-on-failure' });

type Card = { rank: string; suit: string };
const HERO_CARDS: Card[] = [
  { rank: 'T', suit: 'h' },
  { rank: '4', suit: 'c' },
];
const HERO_SIX: Card[] = [
  ...HERO_CARDS,
  { rank: '2', suit: 'd' },
  { rank: '2', suit: 'h' },
  { rank: '9', suit: 's' },
  { rank: 'J', suit: 'd' },
];
/** What an opponent turns over when an all-in is called. */
const SHOWN_HAND: Card[] = [
  { rank: 'A', suit: 's' },
  { rank: 'Q', suit: 'd' },
  { rank: '9', suit: 'c' },
  { rank: '7', suit: 'h' },
  { rank: '6', suit: 's' },
  { rank: '3', suit: 'c' },
];
const villain = (n: number) => `0bb0ffee-0000-4000-8000-0000000000${String(60 + n)}`;
const NAMES = [
  'KingFish',
  'Marlin',
  'Barracuda',
  'Snapper',
  'Grouper',
  'Wahoo',
  'Tarpon',
  'Bonito',
  'Mahi',
];

interface Scenario {
  heroDealerWithBet?: boolean;
  name: string;
  width: number;
  height: number;
  tournament?: 'sng' | 'spin' | 'mtt';
  seats: number;
  desktopWagers?: boolean;
  bombPot?: boolean;
  lightning?: boolean;
  plo4?: boolean;
  plo5?: boolean;
  /** A full ring of another game: Omaha by its card count, a second board (a
   *  double-board bomb pot), a saved note on every opponent. */
  game?: { cards: 2 | 4 | 5 | 6; boards?: 2; notes?: true };
  pricedOffTurn?: boolean;
  heroAlias?: string;
  heroStack?: number;
  bounties?: boolean;
  /** A Lightning game still in its feeder (MUST MOVE) game: its own table, the
   *  game's live players and Lightning start count as the database reports them. */
  feeder?: { live: number; on: number };
  /** Portraits: the hero's and the opponents'. Absent: initials everywhere. */
  art?: { hero: Portrait; opponents: Portrait[] };
  /** The fixture player holds no chair: every seat is somebody else's. */
  watching?: boolean;
}
type Portrait = 'photo' | 'wolf' | 'aztec' | 'initials';
const ART_HOST = 'https://smarter.poker';
const PORTRAIT_URL: Record<Portrait, string> = {
  photo: `${ART_HOST}/avatars/fixture/photo.png`,
  wolf: `${ART_HOST}/avatars/table/vip_wolf@2x.webp`,
  aztec: `${ART_HOST}/avatars/table/vip_aztec_warrior@2x.webp`,
  initials: '',
};

function variantOf(s: Scenario): string {
  if (s.game && s.game.cards > 2) return `plo${s.game.cards}`;
  return s.plo5 ? 'plo5' : s.plo4 ? 'plo4' : 'nlh';
}
const SECOND_BOARD: Card[] = [
  { rank: 'Q', suit: 'h' },
  { rank: '7', suit: 's' },
  { rank: '3', suit: 'd' },
];

function snapshot(s: Scenario, heroSeat: number) {
  const id = s.lightning ? ROOM : TABLE;
  const omaha = s.plo4 || s.plo5;
  const variant = variantOf(s);
  let v = 0;
  const fullRing = Array.from({ length: s.seats }, (_, i) => {
    const seat = i + 1;
    const hero = seat === heroSeat && !s.watching;
    const user = hero ? PLAYER : villain(++v);
    return {
      seat,
      user_id: user,
      username: hero ? (s.heroAlias ?? 'Fixture') : NAMES[v - 1],
      avatar_url: s.art
        ? PORTRAIT_URL[hero ? s.art.hero : s.art.opponents[(v - 1) % s.art.opponents.length]]
        : '',
      equipped_frame: '',
      equipped_aura: '',
      stack: hero ? (s.heroStack ?? 1000) : 1000,
      bet: s.desktopWagers ? 25 : s.heroDealerWithBet && hero ? 8 : omaha && seat === 4 ? 4 : 0,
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
      stay_remaining_ms: 0,
      stay_running: false,
      leave_locked: false,
      is_waiting_for_bb: false,
      is_mucked: false,
      hand_name: '',
    };
  });
  const players = omaha ? fullRing.filter((p) => p.seat === heroSeat || p.seat === 4) : fullRing;
  const now = Date.now();
  const acting = s.pricedOffTurn || s.watching;
  return {
    table_id: id,
    ...(s.lightning
      ? {
          lightning_original_top_up: true,
          hand_id: '4a4d0000-0000-4000-8000-000000000101',
          lightning: {
            hand_id: '4a4d0000-0000-4000-8000-000000000101',
            cluster_id: CLUSTER,
            name: variant.toUpperCase() + ' 0.25/0.50 Lightning Games',
            small_blind: 0.25,
            big_blind: 0.5,
            variant,
            fast_fold_available: s.pricedOffTurn === true,
            fold_on_turn: s.pricedOffTurn === true,
          },
        }
      : {}),
    hand_number: 101,
    pot: s.bounties ? 2000 : s.desktopWagers ? 150 + s.seats * 25 : omaha ? 16 : 15,
    community_cards: [
      { rank: 'K', suit: 's' },
      { rank: '8', suit: 'd' },
      { rank: '2', suit: 'c' },
    ],
    community_cards2: s.game?.boards === 2 ? SECOND_BOARD : [],
    community_cards3: [],
    hand_variant: variant,
    bomb_pot_in: s.bombPot ? 3 : null,
    bomb_pot_next_at: null,
    bomb_pot_waiting_for: null,
    kill_hand: null,
    kill_next: null,
    ante: 0,
    ante_mode: null,
    current_bet: s.desktopWagers ? 25 : omaha ? 4 : 0,
    current_player: acting ? players.find((p) => p.user_id !== PLAYER)!.user_id : PLAYER,
    dealer_seat: s.heroDealerWithBet ? heroSeat : omaha ? 4 : s.seats,
    stage: 'flop',
    winner_ids: [],
    winners: [],
    min_raise: 5,
    last_raise: 5,
    betting_structure: s.plo5 || (s.game?.cards ?? 2) > 2 ? 'pot_limit' : 'no_limit',
    action_context: `4a4d0000-0000-4000-8000-000000000101:flop:0:${heroSeat}:0`,
    turn_start_time_ms: now,
    turn_duration_ms: 600_000,
    server_time_ms: now,
    discard_deadline_ms: null,
    discard_deadlines: {},
    discard_duration_ms: 0,
    turn_deadline_ms: now + 600_000,
    time_bank_active: false,
    disconnect_states: {},
    max_seats: s.seats,
    is_anonymous: false,
    waiting_for_bb_user_ids: [],
    post_bb_deferred_user_ids: [],
    posting_bb_user_ids: [],
    pots: [],
    action_history: [],
    players,
  };
}

/** The engine for one table: the multiplexed protocol the page speaks. */
class TableEngine {
  private sockets = new Set<WebSocketRoute>();
  private seq = 0;
  private eventSeq = 0;
  private state: ReturnType<typeof snapshot>;
  private pinger: ReturnType<typeof setInterval> | null = null;

  private constructor(
    private s: Scenario,
    private heroSeat: number
  ) {
    this.state = snapshot(s, heroSeat);
  }

  get id(): string {
    return this.s.lightning ? ROOM : TABLE;
  }

  static async install(page: Page, s: Scenario, heroSeat: number): Promise<TableEngine> {
    const engine = new TableEngine(s, heroSeat);
    await page.routeWebSocket(
      (url) => url.hostname === ENGINE_HOST,
      (ws) => engine.onSocket(ws)
    );
    await page.route(
      (url) => url.hostname === ENGINE_HOST,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
          body: JSON.stringify({ ok: true, success: true }),
        })
    );
    engine.pinger = setInterval(() => engine.all({ type: 'PING', ts: Date.now() }), 5_000);
    return engine;
  }

  private disposers: Array<() => void> = [];

  onDispose(fn: () => void): void {
    this.disposers.push(fn);
  }

  dispose(): void {
    if (this.pinger) clearInterval(this.pinger);
    for (const fn of this.disposers.splice(0)) fn();
  }

  get connected(): boolean {
    return this.sockets.size > 0;
  }

  async disconnect(): Promise<void> {
    const sockets = [...this.sockets];
    this.sockets.clear();
    await Promise.all(sockets.map((ws) => ws.close({ code: 1012, reason: 'Service Restart' })));
  }

  private onSocket(ws: WebSocketRoute): void {
    ws.onMessage((data) => {
      let msg: { type?: string; tableId?: string } | null = null;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!msg?.type) return;
      if (msg.type === 'SUBSCRIBE') {
        this.sockets.add(ws);
        ws.send(JSON.stringify({ type: 'SUBSCRIBED', tableId: msg.tableId }));
        this.send(ws);
      } else if (msg.type === 'RESYNC') {
        this.send(ws);
      } else if (msg.type === 'UNSUBSCRIBE') {
        this.sockets.delete(ws);
      }
    });
    ws.onClose(() => this.sockets.delete(ws));
  }

  private all(frame: unknown): void {
    for (const ws of this.sockets) {
      try {
        ws.send(JSON.stringify(frame));
      } catch {
        /* a closed socket removes itself */
      }
    }
  }

  private holdDeal = false;

  holdFirstDeal(): void {
    this.holdDeal = true;
  }

  deliverDealtHand(): void {
    this.holdDeal = false;
    for (const ws of this.sockets) this.send(ws);
  }

  publicHandOnly(): void {
    this.all({ type: 'SNAPSHOT', tableId: this.id, seq: ++this.seq, state: this.state });
  }

  /**
   * The hero exactly as the engine's roster publishes a seat that holds no
   * cards this hand (`includeOccupiedSeats`: `is_sitting_out: true`, no
   * position), with the engine's own sit-out record beside it.
   */
  seatHeroNotDealtIn(record: 'CONNECTED' | 'SAT_OUT'): void {
    this.state = {
      ...this.state,
      current_player: this.state.players.find((p) => p.user_id !== PLAYER)!.user_id,
      players: this.state.players.map((p) =>
        p.user_id === PLAYER ? { ...p, cards: [], bet: 0, position: '', is_sitting_out: true } : p
      ),
      disconnect_states: {
        [PLAYER]: {
          state: record,
          sinceMs: Date.now(),
          graceDeadlineMs: null,
          sitOutReason: record === 'SAT_OUT' ? 'voluntary' : null,
        },
      },
    } as typeof this.state;
    this.publicHandOnly();
  }

  /** Another player published the same way: no cards this hand, with the engine's record for them. */
  seatVillainNotDealtIn(record: 'CONNECTED' | 'SAT_OUT'): string {
    const villainId = this.state.players.find((p) => p.user_id !== PLAYER)!.user_id;
    this.state = {
      ...this.state,
      current_player: PLAYER,
      players: this.state.players.map((p) =>
        p.user_id === villainId
          ? { ...p, cards: [], bet: 0, position: '', is_sitting_out: true }
          : p
      ),
      disconnect_states: {
        [PLAYER]: { state: 'CONNECTED', sinceMs: Date.now(), graceDeadlineMs: null },
        [villainId]: {
          state: record,
          sinceMs: Date.now(),
          graceDeadlineMs: null,
          sitOutReason: record === 'SAT_OUT' ? 'voluntary' : null,
        },
      },
    } as typeof this.state;
    this.publicHandOnly();
    return villainId;
  }

  /** One opponent acts and the next is up: the frames every ordinary turn sends. */
  opponentActs(step: number): void {
    const others = this.state.players.filter((p) => p.user_id !== PLAYER);
    const actor = others[step % others.length];
    const next = others[(step + 1) % others.length];
    const event = (payload: Record<string, unknown>) =>
      this.all({
        type: 'EVENT',
        tableId: this.id,
        seq: ++this.eventSeq,
        ts: Date.now(),
        payload: {
          table_id: this.id,
          hand_number: this.state.hand_number,
          timestamp: Date.now(),
          ...payload,
        },
      });
    if (step % others.length === 0) {
      this.state = {
        ...this.state,
        hand_number: this.state.hand_number + 1,
        stage: 'preflop',
        community_cards: [],
        players: this.state.players.map((p) => ({ ...p, bet: 0, is_folded: false })),
      };
      event({ type: 'hand_started', dealer_seat: this.state.dealer_seat });
    }
    const call = step % 3 === 0;
    event({
      type: 'player_action',
      seat: actor.seat,
      user_id: actor.user_id,
      action: call ? 'call' : 'fold',
      amount: call ? 5 : 0,
      stage: this.state.stage,
    });
    const now = Date.now();
    this.state = {
      ...this.state,
      current_player: next.user_id,
      action_context: `h${this.state.hand_number}:${this.state.stage}:${step}:${next.seat}`,
      turn_start_time_ms: now,
      turn_duration_ms: 15_000,
      turn_deadline_ms: now + 15_000,
      server_time_ms: now,
      players: this.state.players.map((p) =>
        p.seat === actor.seat ? { ...p, is_folded: !call, bet: call ? 5 : p.bet } : p
      ),
    };
    this.all({ type: 'SNAPSHOT', tableId: this.id, seq: ++this.seq, state: this.state });
    event({
      type: 'turn_change',
      seat: next.seat,
      user_id: next.user_id,
      action_context: this.state.action_context,
      turn_duration_ms: 15_000,
    });
  }

  /** What every seat has in front of it, as the engine publishes a street. A
   *  seat that is not named has bet nothing. */
  street(
    wagers: Record<number, { bet: number; allIn?: boolean }>,
    dealerSeat: number,
    stage: 'preflop' | 'flop' | 'turn' | 'river' = 'preflop'
  ): void {
    this.seq += 1;
    this.state = {
      ...this.state,
      stage,
      dealer_seat: dealerSeat,
      community_cards:
        stage === 'preflop'
          ? []
          : stage === 'turn' || stage === 'river'
            ? [
                ...snapshot(this.s, this.heroSeat).community_cards,
                { rank: '5', suit: 'h' },
                { rank: 'J', suit: 'd' },
              ].slice(0, stage === 'turn' ? 4 : 5)
            : this.state.community_cards,
      community_cards2: stage === 'preflop' ? [] : this.state.community_cards2,
      current_bet: Math.max(0, ...Object.values(wagers).map(({ bet }) => bet)),
      players: this.state.players.map((p) => ({
        ...p,
        bet: wagers[p.seat]?.bet ?? 0,
        is_all_in: !!wagers[p.seat]?.allIn,
        stack: wagers[p.seat]?.allIn ? 0 : 1000,
      })),
    } as typeof this.state;
    this.publicHandOnly();
  }

  dealTurn() {
    this.all({
      type: 'EVENT',
      tableId: this.id,
      seq: ++this.eventSeq,
      ts: Date.now(),
      payload: {
        type: 'community_cards_dealt',
        table_id: this.id,
        hand_number: this.state.hand_number,
        timestamp: Date.now(),
        stage: 'turn',
        board: ['Ks', '8d', '2c', '5h'],
        new_cards: ['5h'],
      },
    });
  }

  /** A full all-in runout has no active bettor. The pot stays when the stacks leave. */
  allInStreet(collected: boolean) {
    this.state = {
      ...this.state,
      current_player: '',
      pot: this.s.seats * 1000,
      community_cards: snapshot(this.s, this.heroSeat).community_cards,
    };
    const ring = Object.fromEntries(
      this.state.players.map(({ seat }) => [seat, { bet: collected ? 0 : 1000, allIn: true }])
    );
    this.street(ring, this.s.seats, collected ? 'flop' : 'preflop');
  }

  /** An all-in is called: these seats' hands are face up and the board runs out.
   *  `bet` is what is still in front of them, before the pot takes it. */
  runout(
    seats: number[],
    dealerSeat: number,
    stage: 'preflop' | 'flop' | 'turn' | 'river',
    bet = 0
  ): void {
    const count = this.s.game?.cards ?? 2;
    this.state = {
      ...this.state,
      current_player: '',
      pot: 2_000,
      players: this.state.players.map((p) => ({
        ...p,
        is_folded: !seats.includes(p.seat),
        cards: seats.includes(p.seat) ? SHOWN_HAND.slice(0, count) : [],
      })),
    } as typeof this.state;
    this.street(
      Object.fromEntries(seats.map((seat) => [seat, { bet, allIn: true }])),
      dealerSeat,
      stage
    );
  }

  /** A new hand: every chip off the felt, nothing kept from the last one. */
  freshHand(dealerSeat: number): void {
    this.state = {
      ...this.state,
      hand_number: this.state.hand_number + 1,
      players: this.state.players.map((p) => ({ ...p, cards: [], is_folded: false })),
    };
    this.street({}, dealerSeat);
  }

  giveHeroTurn(): void {
    this.state = { ...this.state, current_player: PLAYER };
    this.publicHandOnly();
  }

  nextLightningDeal(): void {
    const next = this.state.hand_number + 1;
    const id = '4a4d0000-0000-4000-8000-' + String(next).padStart(12, '0');
    if (!this.state.lightning) throw new Error('Expected a Lightning room');
    this.state = {
      ...this.state,
      hand_id: id,
      hand_number: next,
      lightning: { ...this.state.lightning, hand_id: id },
      action_context: id + ':flop:0:' + this.heroSeat + ':0',
      turn_start_time_ms: Date.now(),
    };
    this.seq++;
    this.deliverDealtHand();
  }

  releaseSettledRoom(): void {
    this.all({
      type: 'SNAPSHOT',
      tableId: this.id,
      seq: ++this.seq,
      state: {
        ...this.state,
        stage: 'waiting',
        players: [],
        current_player: null,
        community_cards: [],
        hand_id: null,
        lightning: null,
      },
    });
  }

  private send(ws: WebSocketRoute): void {
    if (this.holdDeal) return;
    ws.send(
      JSON.stringify({ type: 'SNAPSHOT', tableId: this.id, seq: this.seq, state: this.state })
    );
    if (this.s.watching) return;
    ws.send(
      JSON.stringify({
        type: 'USER_EVENT',
        tableId: this.id,
        payload: {
          kind: 'hole_cards',
          row: {
            table_id: this.id,
            user_id: PLAYER,
            seat_number: this.heroSeat,
            hand_number: this.state.hand_number,
            cards: this.s.game
              ? HERO_SIX.slice(0, this.s.game.cards)
              : this.s.plo5
                ? [
                    ...HERO_CARDS,
                    { rank: '2', suit: 'd' },
                    { rank: '2', suit: 'h' },
                    { rank: 'Q', suit: 's' },
                  ]
                : this.s.plo4
                  ? [...HERO_CARDS, { rank: '2', suit: 'd' }, { rank: '2', suit: 'h' }]
                  : HERO_CARDS,
          },
        },
      })
    );
  }

  /** The hero checks: the engine's own action event, then the next turn. */
  heroChecks(): void {
    this.eventSeq += 1;
    this.all({
      type: 'EVENT',
      tableId: this.id,
      seq: this.eventSeq,
      ts: Date.now(),
      payload: {
        type: 'player_action',
        table_id: this.id,
        hand_number: this.state.hand_number,
        seat: this.heroSeat,
        user_id: PLAYER,
        action: 'check',
        amount: 0,
        stage: 'flop',
        timestamp: Date.now(),
      },
    });
    const next = this.state.players.find((p) => p.seat !== this.heroSeat)!;
    this.seq += 1;
    this.state = {
      ...this.state,
      current_player: next.user_id,
      action_context: `4a4d0000-0000-4000-8000-000000000101:flop:1:${next.seat}:0`,
      action_history: [
        {
          seat: this.heroSeat,
          userId: PLAYER,
          action: 'check',
          amount: 0,
          timestamp: Date.now(),
          stage: 'flop',
        },
      ] as never[],
    };
    this.all({ type: 'SNAPSHOT', tableId: this.id, seq: this.seq, state: this.state });
  }
}

function backendFor(s: Scenario, heroSeat: number) {
  const profile = {
    id: PLAYER,
    username: 'fixture',
    alias: s.heroAlias ?? 'Fixture',
    full_name: 'Live Turn Fixture',
    role: 'user',
    diamonds: 0,
    diamond_balance: 0,
    club_arena_tos_accepted_at: '2026-11-17T07:00:00Z',
    club_arena_tos_revision: TERMS_REVISION,
    avatar_url: '/hub/club-arena/default-avatar.png',
    arena_avatar_url: '/hub/club-arena/default-avatar.png',
  };
  const arena = { id: CLUB, asset: 'chips', is_platform: false, union_id: null };
  const eventId = 'b1120000-0000-4000-8000-000000000011';
  const started = new Date(Date.now() - 60000).toISOString();
  return newBackend({
    engineHttp: 'answered',
    rpc: {
      /* A cash table with a VPIP floor, as production runs them, so the hero's
         VPIP readout is on the felt where the corner tools must clear it. */
      fn_cash_vpip_status: () => ({
        body: { ok: true, seated: true, required: 20, window: 10, hands: 12, vpip: 50 },
      }),
      ...(s.lightning && !s.feeder
        ? {
            fn_lightning_my_session: () => ({
              body: {
                pool_session_id: ROOM,
                cluster_id: CLUSTER,
                anchor_table_id: TABLE,
                occupancy_id: '66666666-1111-4444-8888-555555555555',
                seat_number: heroSeat,
                state: 'active',
                cluster_mode: 'lightning',
              },
            }),
          }
        : {}),
      ...(s.feeder
        ? {
            fn_cash_game_lobby: () => ({
              body: {
                lightning: {
                  lightning_enabled: true,
                  cluster_mode: 'must_move',
                  verdict: { live_eligible: s.feeder!.live },
                  thresholds: { on: s.feeder!.on, off: s.feeder!.on - 1 },
                },
              },
            }),
          }
        : {}),
      fn_poker_arena_context: () => ({
        body: {
          arena,
          member: true,
          role: 'player',
          cashGamesEnabled: true,
          tournamentsEnabled: true,
        },
      }),
    },
    tables: {
      tables: s.lightning
        ? []
        : [
            {
              id: TABLE,
              club_id: CLUB,
              arena,
              union_id: null,
              tournament_id: s.tournament ? eventId : null,
              name: s.game ? `${variantOf(s).toUpperCase()} 2/5` : 'NLH 2/5',
              ...(s.feeder ? { cluster_id: CLUSTER } : {}),
              game_variant: s.game ? variantOf(s) : 'nlh',
              game_type: s.tournament ? 'tournament' : 'cash',
              status: 'running',
              small_blind: 2,
              big_blind: 5,
              min_buy_in: 200,
              max_buy_in: 1000,
              max_players: s.seats,
              current_players: s.seats,
              action_time_seconds: 15,
              bomb_pot_enabled: !!s.bombPot,
              bomb_pot_frequency: s.bombPot ? 10 : null,
              is_deleted: false,
              created_at: '2026-09-29T00:00:00Z',
            },
          ],
      ...(s.plo4
        ? {
            user_theme_settings: [
              {
                user_id: PLAYER,
                game_type: 'ALL',
                table_id: 'carbon_red',
                background_id: 'midnight',
                button_id: 'classic-white',
                cards_id: 'classic_red',
              },
            ],
          }
        : {}),
      ...(s.tournament
        ? {
            tournaments: [
              {
                id: eventId,
                club_id: CLUB,
                is_bounty: s.bounties,
                name: `Fixture ${s.tournament}`,
                game_type: 'nlh',
                variant: 'nlh',
                tournament_type: s.tournament,
                format_contract: `${s.tournament}-v1`,
                status: 'RUNNING',
                current_players: s.seats,
                max_players: s.tournament === 'mtt' ? 100 : s.seats,
                starting_chips: 1000,
                level_started_at: started,
                started_at: started,
                start_time: started,
                current_level: 1,
                blind_structure: JSON.stringify([{ smallBlind: 2, bigBlind: 5, duration: 600 }]),
              },
            ],
            tournament_players: [
              {
                tournament_id: eventId,
                user_id: PLAYER,
                club_id: CLUB,
                table_id: TABLE,
                seat_number: heroSeat,
                status: 'playing',
                chips: 1000,
                current_bounty: s.bounties ? 15 : 0,
              },
              ...(s.bounties
                ? Array.from({ length: s.seats - 1 }, (_, i) => ({
                    tournament_id: eventId,
                    user_id: villain(i + 1),
                    table_id: TABLE,
                    seat_number: i + 2,
                    status: 'playing',
                    chips: 1000,
                    current_bounty: i % 2 ? 26.25 : 15,
                  }))
                : []),
            ],
          }
        : {}),
      profiles: [profile],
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
          member_count: s.seats,
          created_at: '2026-09-08T00:00:00Z',
        },
      ],
      club_members: [
        { club_id: CLUB, user_id: PLAYER, role: 'member', status: 'active', chip_balance: 5000 },
      ],
      user_table_settings: [{ user_id: PLAYER, auto_time_bank: false }],
      ...(s.game?.notes
        ? {
            player_notes: Array.from({ length: s.seats - 1 }, (_, i) => ({
              user_id: PLAYER,
              target_user_id: villain(i + 1),
              notes: 'Shoves light',
              color_label: 'red',
              tags: [],
            })),
          }
        : {}),
      table_seats:
        s.lightning || s.watching
          ? []
          : [
              {
                id: '5ea70000-0000-4000-8000-000000000003',
                table_id: TABLE,
                user_id: PLAYER,
                seat_number: heroSeat,
                stack: 1000,
                status: 'active',
                is_sitting_out: false,
                sit_out_at: null,
                left_at: null,
                leave_pending: false,
                joined_at: '2026-10-04T19:40:00Z',
                profiles: profile,
              },
            ],
    },
  });
}

async function openTable(page: Page, s: Scenario, holdFirstDeal = false): Promise<TableEngine> {
  const heroSeat = 1;
  // The Dynamic Island, as the phone reports it, before the first paint.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: s.desktopWagers ? { top: 0, bottom: 0 } : { top: NOTCH_PX, bottom: 34 },
  });
  // A phone can open its table with browser chrome showing, then reclaim that
  // screen space. The stable felt budget is smaller than the visible action slot.
  if (s.plo4)
    await cdp.send('Emulation.setSmallViewportHeightDifferenceOverride', { difference: 110 });
  await signIn(page, backendFor(s, heroSeat));
  if (s.lightning) {
    await page.addInitScript(
      ([room, cluster, club, variant]) => {
        sessionStorage.setItem(
          'ca.lightning.pool-sessions.v1',
          JSON.stringify([
            {
              poolSessionId: room,
              clusterId: cluster,
              meta: {
                clusterId: cluster,
                clubId: club,
                name: variant.toUpperCase() + ' 0.25/0.50 Lightning Games',
                variant,
                smallBlind: 0.25,
                bigBlind: 0.5,
                maxPlayers: 6,
                minBuyIn: 25,
                maxBuyIn: 50,
                handedness: 6,
                templateName: null,
                clusterMode: 'lightning',
                enabled: true,
              },
            },
          ])
        );
      },
      [ROOM, CLUSTER, CLUB, s.plo5 ? 'plo5' : s.plo4 ? 'plo4' : 'nlh'] as const
    );
  }
  await page.addInitScript(() => {
    localStorage.setItem('ca_sound_enabled', 'false');
    localStorage.setItem('club_arena_sounds', 'false');
  });
  // Portraits are the bundled fixture art, served here: nothing leaves the machine.
  await page.route(
    (url) => url.hostname === 'smarter.poker' && url.pathname.startsWith('/avatars/'),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = path.endsWith('photo.png')
        ? 'public/default-avatar.png'
        : `tests/e2e/fixtures/table-art/${path.split('/').pop()}`;
      return route.fulfill({
        path: resolve(process.cwd(), file),
        headers: { 'access-control-allow-origin': '*' },
      });
    }
  );
  if (s.plo4) {
    await page.route('**/storage/v1/object/public/assets/buttons/black/icon-*.webp', (route) => {
      const icon = new URL(route.request().url()).pathname.split('/').pop();
      const files: Record<string, string> = {
        'icon-hamburger.webp': 'public/images/btn-hamburger.webp',
        'icon-chat.webp': 'tests/e2e/fixtures/table-art/icon-chat.webp',
        'icon-prevhand.webp': 'tests/e2e/fixtures/table-art/icon-prevhand.webp',
      };
      return icon && files[icon]
        ? route.fulfill({
            path: resolve(files[icon]),
            headers: { 'access-control-allow-origin': '*' },
          })
        : route.fallback();
    });
  }
  const engine = await TableEngine.install(page, s, heroSeat);
  engine.onDispose(() => cdp.detach().catch(() => {}));
  if (holdFirstDeal) engine.holdFirstDeal();
  await page.goto(`table/${engine.id}`);
  await expect.poll(() => engine.connected, { timeout: 60_000 }).toBe(true);
  if (holdFirstDeal) return engine;
  if (s.watching) {
    await expect(page.locator('.seat__info')).toHaveCount(s.seats);
    await expect(page.locator('.seat--hero')).toHaveCount(0);
  } else {
    await expect(page.locator('.action-panel .action-btn').first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('.seat-wrapper--hero .seat__strength')).toBeVisible({
      timeout: 15_000,
    });
  }
  // Seat arrival and the deal settle before anything is measured.
  await page.waitForTimeout(2_000);
  return engine;
}

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

async function measure(page: Page) {
  return page.evaluate(async () => {
    /* The PAINTED avatar: the opaque pixels of each portrait as they land on
       screen (every ancestor transform, object-fit, and the disc's clip when
       it has one). The circle alone is not what a player compares: a bust
       portrait with transparent margins in a full-size circle reads small. */
    const alphaBoxes = new Map<string, { l: number; t: number; r: number; b: number } | null>();
    const alphaOf = async (src: string, minimumAlpha = 24) => {
      const key = `${src}|${minimumAlpha}`;
      if (alphaBoxes.has(key)) return alphaBoxes.get(key)!;
      let found: { l: number; t: number; r: number; b: number } | null = null;
      try {
        const bitmap = await createImageBitmap(await (await fetch(src)).blob());
        const c = document.createElement('canvas');
        c.width = bitmap.width;
        c.height = bitmap.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        let l = c.width,
          t = c.height,
          r = -1,
          b = -1;
        for (let y = 0; y < c.height; y++)
          for (let x = 0; x < c.width; x++)
            if (data[(y * c.width + x) * 4 + 3] > minimumAlpha) {
              if (x < l) l = x;
              if (x > r) r = x;
              if (y < t) t = y;
              if (y > b) b = y;
            }
        if (r >= 0)
          found = { l: l / c.width, t: t / c.height, r: (r + 1) / c.width, b: (b + 1) / c.height };
      } catch {
        found = null;
      }
      alphaBoxes.set(key, found);
      return found;
    };
    const painted = async (img: HTMLImageElement, disc: Element) => {
      const rect = img.getBoundingClientRect();
      const d = disc.getBoundingClientRect();
      const src = img.currentSrc || img.src;
      const a = img.naturalWidth > 0 && src ? await alphaOf(src) : null;
      if (!a) return { width: d.width, height: d.height, bottom: d.bottom };
      const cs = getComputedStyle(img);
      const fit =
        cs.objectFit === 'contain'
          ? Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight)
          : Math.max(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
      const w = img.naturalWidth * fit;
      const h = img.naturalHeight * fit;
      const x = rect.left + (rect.width - w) / 2;
      const y =
        rect.top + (rect.height - h) * (parseFloat(cs.objectPosition.split(/\s+/)[1]) / 100);
      let l = x + a.l * w,
        t = y + a.t * h,
        r = x + a.r * w,
        b = y + a.b * h;
      if (cs.objectFit === 'cover') {
        t = Math.max(t, rect.top);
        b = Math.min(b, rect.bottom);
        l = Math.max(l, rect.left);
        r = Math.min(r, rect.right);
      }
      // A fixed portrait zoom crops its hidden torso at the name plate.
      // getBoundingClientRect includes that hidden canvas; measure the actual
      // CSS inset before comparing paint with the action row or other seats.
      const inset = /^inset\(([^)]+)\)$/.exec(cs.clipPath);
      if (inset) {
        const values = inset[1].trim().split(/\s+/);
        const raw = values[2] || values[0];
        const cut = raw.endsWith('%')
          ? (parseFloat(raw) / 100) * rect.height
          : parseFloat(raw) * (rect.height / parseFloat(cs.height));
        if (Number.isFinite(cut)) b = Math.min(b, rect.bottom - cut);
      }
      if (getComputedStyle(disc).overflow !== 'visible') {
        l = Math.max(l, d.left);
        t = Math.max(t, d.top);
        r = Math.min(r, d.right);
        b = Math.min(b, d.bottom);
      }
      return { width: Math.max(0, r - l), height: Math.max(0, b - t), bottom: b };
    };
    const box = (e: Element): Box => {
      const r = e.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height,
      };
    };
    const shown = (e: Element) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0';
    };
    const buttons = [...document.querySelectorAll('.action-panel .action-btn')]
      .filter(shown)
      .map(box);
    const wrappers = [...document.querySelectorAll('.seat-wrapper')].filter(shown);
    // The bottom-center seat: the occupied chair whose centre is lowest on
    // the felt and nearest its middle. It is the hero's chair when seated.
    const mid = document.documentElement.clientWidth / 2;
    const bottomCenter = wrappers
      .filter((w) => w.querySelector('.seat__avatar-img'))
      .sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const score = (r: DOMRect) => r.top + r.height / 2 - Math.abs(r.left + r.width / 2 - mid);
        return score(rb) - score(ra);
      })[0];
    // The seat box ends at its lowest painted plate or label (name plate,
    // stack, hand label) - not at chips or cards it throws onto the felt.
    let seatBottom = 0;
    let heroCardsBottom = 0;
    for (const card of document.querySelectorAll('.seat-wrapper--hero img.card-image__img'))
      if (shown(card))
        heroCardsBottom = Math.max(heroCardsBottom, card.getBoundingClientRect().bottom);
    if (bottomCenter) {
      for (const el of bottomCenter.querySelectorAll(
        '.seat__avatar-img, .seat__info, .seat__name, .seat__stack, .seat__strength, .seat__hand-name'
      )) {
        if (!shown(el)) continue;
        const disc = el.closest('.seat__avatar');
        const bottom =
          el instanceof HTMLImageElement && disc
            ? (await painted(el, disc)).bottom
            : el.getBoundingClientRect().bottom;
        seatBottom = Math.max(seatBottom, bottom);
      }
    }
    const avatars: Array<
      Box & {
        hero: boolean;
        cap: boolean;
        paint: { width: number; height: number };
        scale: string;
        photo: boolean;
      }
    > = [];
    for (const w of wrappers) {
      const img = w.querySelector<HTMLImageElement>('.seat__avatar-img');
      const disc = w.querySelector('.seat__avatar');
      if (!img || !disc || !shown(img)) continue;
      avatars.push({
        hero: w.classList.contains('seat-wrapper--hero'),
        cap: w.classList.contains('seat-wrapper--cap'),
        ...box(disc),
        paint: await painted(img, disc),
        scale: (disc as HTMLElement).style.getPropertyValue('--sp-mobile-art-scale') || '1',
        // A photo or initials disc is clipped to its circle; character art
        // rises out of it, so their painted heights differ at one size.
        photo: !disc.classList.contains('seat__avatar--bust'),
      });
    }
    const prev = document.querySelector('.prev-hand-card-wrapper');
    const tabBar = document.querySelector('.table-tab-bar');
    const topControls = [
      ...document.querySelectorAll(
        '.table-tab-bar button, .table-tab-bar .table-menu__trigger, .table-tab-bar__tab'
      ),
    ]
      .filter(shown)
      .map(box);
    const vv = window.visualViewport;
    return {
      toolPaintBottoms: await Promise.all(
        Array.from(
          document.querySelectorAll<HTMLImageElement>(
            '.hud-bl-row .tbc-icon-img,.hud-bl-row .prev-hand-card__icon-img'
          ),
          async (img) => {
            const alpha = await alphaOf(img.currentSrc || img.src, 127);
            const rect = img.getBoundingClientRect();
            return alpha ? rect.top + alpha.b * rect.height : null;
          }
        )
      ),
      panel: box(document.querySelector('.action-panel')!),
      frame: box(document.querySelector('.action-panel-wrapper')!),
      heroToolsBottom: Math.max(
        0,
        ...[
          ...document.querySelectorAll(
            '.hero-vpip,.hud-bl-row button,.seat--hero .seat__position-badge,.seat--hero .seat__action,.seat--hero .seat__bounty'
          ),
        ]
          .filter(shown)
          .map((el) => box(el).bottom)
      ),
      safeInset: parseFloat(
        document.documentElement.style.getPropertyValue('--sp-phone-safe-bottom')
      ),
      scaler: document.querySelector('.table-scaler')!.getBoundingClientRect().toJSON(),
      layoutWidth: document.documentElement.clientWidth,
      scale: vv ? vv.scale : 1,
      buttons,
      seatBottom,
      heroCardsBottom,
      bottomCenterIsHero: !!bottomCenter?.classList.contains('seat-wrapper--hero'),
      avatars,
      prev: prev && shown(prev) ? box(prev) : null,
      tabBar: tabBar ? box(tabBar) : null,
      topControls,
      pillText: [...document.querySelectorAll('.table-tab-bar__tab')]
        .map((t) => (t as HTMLElement).innerText)
        .join(' | '),
    };
  });
}

test.describe('gameplay portrait scale and rail depth', () => {
  test.use({ viewport: { width: 400, height: 858 }, isMobile: true, hasTouch: true });
  for (const seats of [6, 9])
    test(`${seats}-max keeps large sides and recesses the top shoulders behind the active skin`, async ({
      page,
    }) => {
      const engine = await openTable(page, {
        name: 'portrait depth',
        seats,
        width: 400,
        height: 858,
        game: { cards: 5 },
        art: { hero: 'wolf', opponents: ['aztec'] },
      });
      try {
        const portraits = page.locator('.seat-wrapper--cap .seat__avatar-img[data-portrait]');
        await expect(portraits).toHaveCount(seats === 6 ? 1 : 2);
        const skin = await page
          .locator('.table-art')
          .evaluate((node: HTMLImageElement) => node.src);
        for (const portrait of await portraits.all()) {
          await expect(portrait).toHaveCSS('mask-image', /url\(/);
          const style = await portrait.evaluate((el) => getComputedStyle(el).maskImage);
          expect(style).toContain(skin);
          await expect(portrait).toHaveCSS('mask-composite', /^subtract/);
          const rail = (await page.locator('.table-art').boundingBox())!;
          const art = (await portrait.boundingBox())!;
          expect(art.y + art.height - rail.y).toBeGreaterThan(30);
        }
        const sides = page.locator(
          '.seat-wrapper:not(.seat-wrapper--cap,.seat-wrapper--hero) .seat__avatar-img[data-portrait]'
        );
        await expect(sides).toHaveCount(seats === 6 ? 4 : 6);
        for (const side of await sides.all())
          expect((await side.boundingBox())!.height).toBeGreaterThanOrEqual(
            seats === 6 ? 225 : 165
          );
        const design = await page.evaluate(() => {
          const rail = document.querySelector('.table-rail')!;
          const piping = getComputedStyle(rail, '::before');
          return {
            color: piping.borderTopColor,
            width: parseFloat(piping.borderTopWidth),
            type: Array.from(document.querySelectorAll('.table-brand__line'), (line) =>
              parseFloat(getComputedStyle(line).fontSize)
            ),
            frames: Array.from(document.querySelectorAll('.seat__info'), (frame) => {
              const rect = frame.getBoundingClientRect();
              return [
                rect.width,
                rect.height,
                parseFloat(getComputedStyle(frame.querySelector('.seat__name')!).fontSize),
              ];
            }),
            shifts: Array.from(
              document.querySelectorAll<HTMLElement>(
                '.seat-wrapper:not(.seat-wrapper--hero,.seat-wrapper--cap) .seat'
              ),
              (seat) => parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0
            ),
          };
        });
        expect(design.color).toBe('rgb(180, 0, 5)');
        expect(design.width).toBeGreaterThanOrEqual(5);
        expect(design.type.length).toBeGreaterThanOrEqual(3);
        expect(Math.min(...design.type)).toBeGreaterThanOrEqual(18);
        expect(design.frames).toHaveLength(seats);
        for (const [width, height, name] of design.frames) {
          expect(width).toBeGreaterThanOrEqual(110);
          expect(height).toBeGreaterThanOrEqual(49);
          expect(name).toBeGreaterThanOrEqual(17);
        }
        expect(design.shifts).toEqual(Array(seats === 6 ? 4 : 6).fill(0));
      } finally {
        await engine.dispose();
      }
    });
});

test.describe('mobile chip collection', () => {
  test.use({ viewport: { width: 400, height: 858 }, isMobile: true, hasTouch: true });
  test('the board is excluded throughout the sweep from the hero and both rails', async ({
    page,
  }) => {
    const engine = await openTable(page, {
      name: 'collection',
      width: 400,
      height: 858,
      seats: 9,
      bounties: true,
      tournament: 'mtt',
      art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
    });
    try {
      engine.street({ 1: { bet: 20 }, 3: { bet: 25 }, 8: { bet: 25 } }, 2, 'flop');
      await expect(page.locator('.cp-amount')).toHaveCount(3);
      const sample = await page.evaluateHandle(() => {
        const result = { frames: 0, unprotected: 0 };
        const watch = () => {
          const moving = document.querySelectorAll('.cp--collect');
          for (const el of moving) {
            result.frames++;
            if (!getComputedStyle(el).clipPath.startsWith('polygon(evenodd')) result.unprotected++;
          }
          if (!result.frames || moving.length) requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
        return result;
      });
      engine.dealTurn();
      await page.waitForFunction((r) => r.frames > 0, sample);
      await expect(page.locator('.cp--collect')).toHaveCount(0);
      expect((await sample.jsonValue()).unprotected).toBe(0);
    } finally {
      await engine.dispose();
    }
  });
});

for (const [width, height, seats] of [
  [400, 858, 9],
  [375, 667, 9],
  [375, 667, 6],
] as const) {
  test.describe(`bounty tournament ${width}x${height} ${seats}-max`, () => {
    test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });
    test('mobile bounty capsules and the dealer button stay clear at every seat', async ({
      page,
    }) => {
      const engine = await openTable(page, {
        name: 'bounties',
        width,
        height,
        seats,
        bounties: true,
        tournament: 'mtt',
        art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
      });
      try {
        const crowns = page.locator('.seat-wrapper--cap .seat__avatar-img[data-portrait]');
        await expect
          .poll(() =>
            crowns.evaluateAll(
              (images) =>
                images.length > 0 &&
                images.every((image) => {
                  const rect = image.getBoundingClientRect();
                  const img = image as HTMLImageElement;
                  const overflow =
                    (rect.width * img.naturalHeight) / img.naturalWidth - rect.height;
                  const css = getComputedStyle(image);
                  const offset =
                    parseFloat(css.getPropertyValue('--portrait-position')) -
                    parseFloat(css.objectPosition.split(' ')[1]);
                  return (
                    rect.top + (offset * overflow) / 100 >=
                    image.closest('.table-page')!.getBoundingClientRect().top
                  );
                })
            )
          )
          .toBe(true);
        if (seats === 9) {
          for (const [middle, lower] of [
            [3, 2],
            [8, 9],
          ]) {
            const upper = page.locator(`[data-seat-wrapper="${middle}"] .seat__info`);
            const bust = page.locator(`[data-seat-wrapper="${lower}"] .seat__avatar-img`);
            await expect(bust).toHaveCSS('mask-composite', /^intersect/);
            await expect
              .poll(async () => {
                const box = (await upper.boundingBox())!;
                return (await bust.boundingBox())!.y - box.y - box.height;
              })
              .toBeGreaterThan(2);
          }
        }
        const badges = page.locator('.seat__bounty');
        await expect(badges).toHaveCount(seats);
        const sizes = await badges.evaluateAll((nodes) =>
          nodes.map((node) => {
            const val = node.querySelector('.seat__bounty-val')!;
            const box = node.getBoundingClientRect();
            const head = node
              .closest('.seat')!
              .querySelector('.seat__info')!
              .getBoundingClientRect();
            const bar = document.querySelector('.table-tab-bar')!.getBoundingClientRect();
            return {
              value: val.textContent,
              centerError: Math.abs(box.left + box.width / 2 - head.left - head.width / 2),
              underBar: box.top >= bar.bottom,
              frameGap: head.top - box.bottom,
              clear: [...document.querySelectorAll('.seat__info,.seat__bounty')].every((other) => {
                if (other === node) return true;
                const r = other.getBoundingClientRect();
                return (
                  box.bottom <= r.top ||
                  box.top >= r.bottom ||
                  box.right <= r.left ||
                  box.left >= r.right
                );
              }),
              size:
                parseFloat(getComputedStyle(val).fontSize) /
                parseFloat(getComputedStyle(document.documentElement).fontSize),
              fits:
                node.scrollWidth <= node.clientWidth + 1 &&
                box.left >= 0 &&
                box.right <= innerWidth,
            };
          })
        );
        expect(sizes.map((b) => b.value)).toContain('26.25');
        for (const badge of sizes) {
          expect(badge.size).toBeCloseTo(1.08, 2);
          expect(badge.fits).toBe(true);
          expect(badge.clear).toBe(true);
          expect(badge.centerError).toBeLessThan(1);
          expect(badge.underBar).toBe(true);
          expect(badge.frameGap).toBeGreaterThanOrEqual(0);
          expect(badge.frameGap).toBeLessThan(2);
        }
        for (const [i, stage] of (['flop', 'turn', 'river'] as const).entries()) {
          engine.street(
            { 1: { bet: 8 }, 3: { bet: 25 }, 6: { bet: 125 }, [seats - 1]: { bet: 25 } },
            2,
            stage
          );
          await expect(page.locator('.community-cards__card')).toHaveCount(3 + i);
          await expect(page.locator('.seat__bet-chips .cp-amount')).toHaveCount(4);
          if (seats === 9) {
            await expect
              .poll(() =>
                page.evaluate(() => {
                  const rail = document.querySelector('.table-rail')!.getBoundingClientRect();
                  const stacks = [
                    ...document.querySelectorAll(
                      '.seat-wrapper[data-board-side="true"] .seat__bet-chips .cp-chip'
                    ),
                  ];
                  return (
                    stacks.length >= 2 &&
                    stacks.every((chip) => {
                      const box = chip.getBoundingClientRect();
                      return (
                        Math.min(box.left - rail.left, rail.right - box.right) > rail.width * 0.155
                      );
                    })
                  );
                })
              )
              .toBe(true);
          }
          await expect(page.locator('.pot-display__pile--pot')).toBeVisible();
          await expect
            .poll(() =>
              page.evaluate(() => {
                const cards = Array.from(document.querySelectorAll('.community-cards__card'), (c) =>
                  c.getBoundingClientRect()
                );
                return Array.from(
                  document.querySelectorAll(
                    '.pot-display__main,.pot-display__pile-chip,.seat__bet-chips .cp-chip,.seat__bet-chips .cp-amount,.seat__bounty'
                  )
                )
                  .filter((el) => {
                    const r = el.getBoundingClientRect();
                    return cards.some(
                      (c) =>
                        Math.max(
                          c.left - r.right,
                          r.left - c.right,
                          c.top - r.bottom,
                          r.top - c.bottom
                        ) < 4
                    );
                  })
                  .map((el) => el.className);
              })
            )
            .toEqual([]);
        }
        // Seat one is the hero. Verify every rotation with chips still out,
        // after the button has actually reached the selected chair.
        for (let dealer = 1; dealer <= seats; dealer++) {
          engine.street({ [dealer]: { bet: 25 } }, dealer, 'river');
          await expect(page.locator('.seat__bet-chips .cp-amount')).toHaveCount(1);
          await expect
            .poll(
              () =>
                page.evaluate((seat) => {
                  const chair = document.querySelector<HTMLElement>(
                    `[data-seat-wrapper="${seat}"]`
                  )!;
                  const d = document.querySelector<HTMLElement>('.dealer-button')!;
                  if (
                    Math.abs(parseFloat(chair.style.left) - Number(d.dataset.ownerX)) > 0.01 ||
                    Math.abs(parseFloat(chair.style.top) - Number(d.dataset.ownerY)) > 0.01 ||
                    d.getAnimations().some((a) => a.playState === 'running')
                  )
                    return ['moving'];
                  const b = d.getBoundingClientRect();
                  const obstacles = document.querySelectorAll(
                    '.seat__bounty,.seat__info,.seat__position-badge,.seat__avatar-wrap,.seat__cards .seat__card,.seat__bet-chips,.seat__action'
                  );
                  return [...obstacles]
                    .filter((el) => {
                      const r = el.getBoundingClientRect();
                      return (
                        r.width > 0 &&
                        r.height > 0 &&
                        b.left < r.right &&
                        b.right > r.left &&
                        b.top < r.bottom &&
                        b.bottom > r.top
                      );
                    })
                    .map((el) => el.className);
                }, dealer),
              { message: `Dealer seat ${dealer}` }
            )
            .toEqual([]);
        }
      } finally {
        await engine.dispose();
      }
    });
  });
}

const SCENARIOS: Scenario[] = [
  { name: 'iPhone SE 375x667, 6-max', width: 375, height: 667, seats: 6 },
  { name: 'iPhone SE 375x667, 9-max bomb pot', width: 375, height: 667, seats: 9, bombPot: true },
  { name: 'iPhone 14 390x844, 6-max', width: 390, height: 844, seats: 6 },
  {
    name: 'iPhone 14 390x844, 9-max bomb pot, photo hero',
    width: 390,
    height: 844,
    seats: 9,
    bombPot: true,
    art: { hero: 'photo', opponents: ['wolf', 'aztec', 'photo', 'initials'] },
  },
  { name: 'iPhone 14 390x844, Lightning', width: 390, height: 844, seats: 6, lightning: true },
  {
    name: 'iPhone 14 390x844, Lightning PLO4',
    width: 390,
    height: 844,
    seats: 6,
    lightning: true,
    plo4: true,
    art: { hero: 'wolf', opponents: ['aztec'] },
  },
  {
    name: 'iPhone Pro Max 430x932, 6-max, character-art hero',
    width: 430,
    height: 932,
    seats: 6,
    art: { hero: 'wolf', opponents: ['photo', 'aztec', 'initials'] },
  },
  {
    name: 'iPhone Pro Max 430x932, 9-max, initials hero',
    width: 430,
    height: 932,
    seats: 9,
    art: { hero: 'initials', opponents: ['wolf', 'photo', 'aztec'] },
  },
  {
    name: 'short Android 360x640, 6-max bomb pot',
    width: 360,
    height: 640,
    seats: 6,
    bombPot: true,
  },
  { name: 'short Android 360x640, 9-max', width: 360, height: 640, seats: 9 },
  { name: 'compact phone 320x568, 6-max', width: 320, height: 568, seats: 6 },
];

for (const s of SCENARIOS) {
  test.describe(s.name, () => {
    test.use({
      viewport: { width: s.width, height: s.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: SHOT_DPR,
    });

    test('bottom row, hero seat and top inset', async ({ page }) => {
      const engine = await openTable(page, s);
      try {
        const m = await measure(page);
        if (process.env.PHONE_LAYOUT_SHOTS) {
          mkdirSync(process.env.PHONE_LAYOUT_SHOTS, { recursive: true });
          const file = s.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
          await page.screenshot({ path: `${process.env.PHONE_LAYOUT_SHOTS}/${file}.png` });
          console.log(s.name, JSON.stringify(m));
        }
        // The phone lays the table out at the desktop width (2026-10-25).
        expect(m.layoutWidth).toBe(600);

        // 3a. The buttons are double what they were.
        expect(m.buttons.length).toBeGreaterThanOrEqual(2);
        for (const b of m.buttons)
          expect(b.height, 'every action button is double its old height').toBeGreaterThanOrEqual(
            2 * PREVIOUS_BUTTON_PX
          );
        // 3b. They reach up to just under the bottom-center seat box.
        expect(m.bottomCenterIsHero, 'the hero sits bottom-center').toBe(true);
        const rowTop = Math.min(...m.buttons.map((b) => b.top));
        expect(rowTop, 'the row never covers the bottom-center seat box').toBeGreaterThanOrEqual(
          m.seatBottom
        );
        expect(
          (s.seats === 6 ? m.panel.top : rowTop) - m.seatBottom,
          'the action frame comes up to just under the seat box'
        ).toBeLessThanOrEqual(MAX_SEAT_GAP_PX);
        expect(m.heroCardsBottom, "the hero's cards are drawn").toBeGreaterThan(0);
        expect(rowTop, "the row never covers the hero's cards").toBeGreaterThanOrEqual(
          m.heroCardsBottom
        );
        if (s.seats === 6) {
          const top = Math.min(...m.buttons.map((b) => b.top));
          const bottom = Math.max(...m.buttons.map((b) => b.bottom));
          const left = Math.min(...m.buttons.map((b) => b.left));
          const right = Math.max(...m.buttons.map((b) => b.right));
          expect(
            Math.abs(left - m.panel.left - (m.panel.right - right)),
            'equal horizontal button margins'
          ).toBeLessThan(1);
          expect(
            Math.abs(top - m.panel.top - (m.panel.bottom - bottom)),
            'equal visual padding above and below the button faces within the painted frame'
          ).toBeLessThan(1);
          expect(
            Math.abs(m.frame.bottom - m.panel.bottom),
            'the painted panel fills the fixed frame to the bottom of the screen'
          ).toBeLessThan(1);
          expect(
            (m.frame.bottom - bottom) * m.scale,
            'actions clear the home indicator'
          ).toBeGreaterThanOrEqual((m.safeInset * m.scale) / 2);
          if (s.plo4) {
            expect(m.toolPaintBottoms).toHaveLength(2);
            for (const paintedBottom of m.toolPaintBottoms) {
              expect(paintedBottom).not.toBeNull();
              expect(
                Math.abs(paintedBottom! - m.heroCardsBottom) * m.scale,
                'the opaque tool frames align with the private cards'
              ).toBeLessThan(1.5);
            }
          }
          const bottomOfHero = Math.max(
            m.seatBottom,
            m.heroCardsBottom,
            m.heroToolsBottom,
            m.prev!.bottom
          );
          expect(
            (Math.min(m.frame.top, m.panel.top) - bottomOfHero) * m.scale,
            'two phone pixels of clearance to frame border'
          ).toBeGreaterThanOrEqual(2);
        }
        if (s.plo4) {
          await expect(
            page.locator('.seat-wrapper--hero .seat__cards--hero .seat__card')
          ).toHaveCount(4);
          expect(
            (m.panel.top - Math.max(m.seatBottom, m.heroCardsBottom)) * m.scale,
            'private cards and strength remain within ten phone pixels of the frame'
          ).toBeLessThanOrEqual(10);
        }
        // 3c. Previous Hand moved up with them: wholly above the row.
        expect(m.prev, 'the Previous Hand button is shown').not.toBeNull();
        expect(m.prev!.bottom).toBeLessThanOrEqual(rowTop);
        // 3d. The hero's circle is never the smaller one. His portrait takes the
        // table's one size, except on six-max, where the approved reference
        // draws the bottom chair at three quarters of the side chairs. (A portrait with transparent margins in a full circle reads
        // small, so like art is also compared by its painted height.)
        const hero = m.avatars.find((a) => a.hero)!;
        const others = m.avatars.filter((a) => !a.hero);
        expect(hero, 'the hero avatar is drawn').toBeTruthy();
        expect(others.length).toBeGreaterThan(0);
        const sixMax = (await page.locator(".table-page[data-seats='6']").count()) > 0;
        const heroShare = sixMax ? SIX_SEAT_PHONE_HERO_RATIO : 1;
        // A full ring draws equal portrait boxes, but a side chair's window shows
        // up to 5% more of the same art (seatPortrait.ts lanes), so its painted
        // height reads that much taller at one and the same size.
        const laneSlack = sixMax ? 0.02 : 0.05;
        for (const o of others) {
          expect(hero.width, 'hero circle vs an opponent circle').toBeGreaterThanOrEqual(
            o.width - 1
          );
          // Dan 2026-11-13: every portrait on the table, the hero's included,
          // is the same size.
          // Character art all takes one size; a photo or initials disc is its
          // circle and never grows, and a photo hero caps the art's height.
          // At one size two artworks' painted heights differ only by their own
          // drawing (a few px of transparent margin), never by a smaller size.
          if (!hero.photo && !o.photo)
            expect(hero.scale, 'hero portrait size vs an opponent portrait size').toBe(o.scale);
          const share = heroShare * o.paint.height;
          expect(hero.paint.height, 'hero portrait vs an opponent portrait').toBeGreaterThanOrEqual(
            share - Math.max(2, share * laneSlack)
          );
        }
        // Dan 2026-12-30: "the hero avatar is too large and too high".
        // Measured against the side chairs only: the top chair is drawn smaller too.
        const sides = others.filter((o) => !o.cap);
        if ((heroShare < 1 || (s.seats === 9 && !hero.photo)) && sides.length > 0) {
          const side = heroShare * Math.max(...sides.map((o) => o.paint.height));
          expect(hero.paint.height, 'the bottom chair is never drawn larger').toBeLessThanOrEqual(
            side + Math.max(2, side * 0.02)
          );
        }
        // 6. The notch band is cleared in DEVICE px, at the table's scale.
        expect(m.topControls.length).toBeGreaterThan(0);
        for (const c of m.topControls)
          expect(c.top * m.scale, 'top control clears the notch').toBeGreaterThanOrEqual(NOTCH_PX);
      } finally {
        engine.dispose();
      }
    });
  });
}

/* The bottom-left tools (tag last hand, previous hand, and the time bank or
   Rabbit Hunt beside them) never sit on the hero's own readouts: the VPIP
   plaque, the name and stack plate or the hole cards. Measured on the built
   app at every phone in SCENARIOS, on the hero's turn, when the time bank and
   its count are up. */
test.describe('the bottom-left tools', () => {
  test.setTimeout(240_000);
  for (const s of SCENARIOS.filter((x) => !x.lightning)) {
    test(`never cover the hero's readouts - ${s.name}`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: s.width, height: s.height },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      });
      const page = await context.newPage();
      const engine = await openTable(page, s);
      try {
        engine.giveHeroTurn();
        await expect(page.locator('.action-btn--fold')).toBeVisible();
        await page.waitForTimeout(400);
        const hits = await page.evaluate(() => {
          const shown = (el: Element) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return (
              r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
            );
          };
          const tools = [
            ...document.querySelectorAll(
              '.hud-bl-row .tbc-widget, .hud-bl-row .tbc-count-overlay, .hud-bl-row .rabbit-hunt__button, .hud-bl-row .prev-hand-card, .hud-bl-row .lth__btn--hud'
            ),
          ].filter(shown);
          const readouts = [
            ...document.querySelectorAll(
              '.hero-vpip [class*="vpipBadge__"], .seat-wrapper--hero .seat__info, .seat-wrapper--hero .seat__cards'
            ),
          ].filter((el) => shown(el) && (el as HTMLElement).innerText?.trim() !== '');
          const out: string[] = [];
          for (const t of tools) {
            const a = t.getBoundingClientRect();
            for (const r of readouts) {
              const b = r.getBoundingClientRect();
              const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (x > 0.5 && y > 0.5)
                out.push(
                  `${t.className.toString().split(' ')[0]} covers ${r.className.toString().split(' ')[0]} by ${x.toFixed(1)}x${y.toFixed(1)}`
                );
            }
          }
          return {
            tools: tools.map((t) => t.className.toString().split(' ')[0]),
            readouts: readouts.map((r) => r.className.toString().split(' ')[0]),
            out,
          };
        });
        expect(hits.tools.length, 'the corner tools rendered').toBeGreaterThan(1);
        expect(hits.out).toEqual([]);
      } finally {
        engine.dispose();
        await context.close();
      }
    });
  }
});

test.describe('a player who just sat down', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });
  test.setTimeout(150_000);
  /* Dan 2026-12-13: "WHEN YOU SIT DOWN TO A GAME, IT SHOULD NEVER EVER EVER
     MAKE YOU CLICK, 'IM BACK' OR MAKE YOUR STATUS 'SITTING OUT' WHEN YOU FIRST
     JOIN A GAME." The roster marks a seat with no cards `is_sitting_out`; only
     the engine's own sit-out record makes it a sit-out (lib/heroSitOutTruth). */
  test('is never shown Sitting Out or I Am Back, and a real sit-out still is', async ({ page }) => {
    const engine = await openTable(page, SCENARIOS[2], true);
    try {
      engine.seatHeroNotDealtIn('CONNECTED');
      const hero = page.locator('.seat-wrapper--hero');
      await expect(hero).toBeVisible();
      await expect(hero.getByTestId('seat-joining-badge')).toBeVisible();
      await expect(page.getByText("Seat Reserved, You'll Be Dealt In Next Hand")).toBeVisible();
      // Past any grace timer: the answer is a fact, not a countdown.
      await page.waitForTimeout(17_000);
      engine.seatHeroNotDealtIn('CONNECTED');
      await expect(page.locator('[data-state="sitting-out"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: "I'm Back" })).toHaveCount(0);
      await expect(hero.getByText(/Sitting Out/i)).toHaveCount(0);
      await expect(hero.getByTestId('seat-joining-badge')).toBeVisible();

      engine.seatHeroNotDealtIn('SAT_OUT');
      await expect(page.locator('[data-state="sitting-out"]')).toBeVisible();
      await expect(page.getByRole('button', { name: "I'm Back" })).toBeVisible();
    } finally {
      engine.dispose();
    }
  });
});

test.describe('another player who just sat down', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });
  test.setTimeout(150_000);
  test('reads Joining to the table, and Sitting Out only when they sat out', async ({ page }) => {
    const engine = await openTable(page, SCENARIOS[2]);
    try {
      engine.seatVillainNotDealtIn('CONNECTED');
      const villains = page.locator('.seat-wrapper:not(.seat-wrapper--hero)');
      await expect(villains.getByTestId('seat-joining-badge')).toHaveCount(1);
      await expect(villains.getByText(/Sitting Out/i)).toHaveCount(0);

      engine.seatVillainNotDealtIn('SAT_OUT');
      await expect(villains.getByTestId('seat-joining-badge')).toHaveCount(0);
      await expect(villains.getByText(/Sitting Out/i)).toHaveCount(1);
    } finally {
      engine.dispose();
    }
  });
});

test.describe('the action pill', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });

  test('pre-choices require this deal and match the live action buttons', async ({ page }) => {
    const engine = await openTable(
      page,
      { ...SCENARIOS[0], plo5: true, pricedOffTurn: true },
      true
    );
    const pre = page.locator('.pre-action-bar');
    try {
      engine.publicHandOnly();
      await expect(page.locator('.seat-wrapper--hero')).toBeVisible();
      await expect(page.locator('.table-page')).toHaveAttribute('data-hero-action', 'none');
      await expect(pre).toHaveCount(0);
      engine.deliverDealtHand();
      await expect(pre).toBeVisible();
      const paint = (selector: string) =>
        page.locator(selector).evaluate((button) => {
          const label = button.querySelector('[class$="__label"]')!;
          const face = getComputedStyle(button, '::before');
          const box = label.getBoundingClientRect();
          const target = button.getBoundingClientRect();
          if (
            box.left < target.left ||
            box.right > target.right ||
            box.bottom > target.bottom ||
            box.top < target.top
          )
            throw new Error('The action label extends beyond its button');
          return {
            size: getComputedStyle(label).fontSize,
            weight: getComputedStyle(label).fontWeight,
            art: face.backgroundImage,
            filter: face.filter,
          };
        });
      const fold = await paint('.pre-action-btn.fold');
      const call = await paint('.pre-action-btn.call');
      /* Dan 2026-12-13: Fold is red, Call is green and Call Any is blue (the
         chassis art's own colour). Same art, size and weight on all three. */
      expect(await paint('.pre-action-btn.call-any')).toEqual({ ...call, filter: 'none' });
      expect(call.filter).toBe('hue-rotate(265deg)');
      expect(fold.filter).toBe('hue-rotate(130deg)');
      expect(fold.art).toContain('chassis-opt-v1.webp');
      expect(Number.parseFloat(fold.size)).toBeGreaterThanOrEqual(24);
      engine.giveHeroTurn();
      await expect(pre).toHaveCount(0);
      await expect(page.locator('.action-btn--fold')).toBeVisible();
      expect(await paint('.action-btn--fold')).toEqual(fold);
      expect(await paint('.action-btn--call')).toEqual(call);
    } finally {
      engine.dispose();
    }
  });

  test("shows the hero's cards only; the hero's action shows on the seat", async ({ page }) => {
    const s = SCENARIOS[2];
    const engine = await openTable(page, s);
    try {
      const pill = page.locator('.table-tab-bar__tab--active');
      await expect(pill.locator('.table-tab-bar__mini-cards')).toBeVisible();
      engine.heroChecks();
      // The action lands where every other player's does: on the seat.
      await expect(page.locator('.seat-wrapper--hero .seat__action')).toHaveText(/check/i);
      // And never in the pill, for the whole of the old 2.5s chip window.
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const text = await pill.innerText();
        expect(text, 'the pill carries no action word').not.toMatch(
          /\b(fold|check|call|bet|raise|all[\s-]?in)\b/i
        );
        await expect(pill.locator('.table-tab-bar__action-chip')).toHaveCount(0);
        await page.waitForTimeout(150);
      }
      await expect(pill.locator('.table-tab-bar__mini-cards')).toBeVisible();
    } finally {
      engine.dispose();
    }
  });
});

/* Dan, 2026-11-11: below the Lightning start count the table says how many
   more players are needed, and never that Lightning cannot start. */
test.describe('the Lightning start ticker', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });

  test('a feeder game below its start count counts down and shows no start error', async ({
    page,
  }) => {
    const s: Scenario = { ...SCENARIOS[2], feeder: { live: 2, on: 5 } };
    const engine = await openTable(page, s);
    try {
      await expect(page.getByTestId('lightning-start-ticker')).toHaveText(
        '3 More Players Until Lightning Games Start',
        { timeout: 15_000 }
      );
      // The table's loading cover intentionally receives taps until its artwork is ready.
      await expect(page.locator('.table-art-cover')).toBeHidden({ timeout: 15_000 });
      const leave = page.getByRole('button', { name: 'Leave Next Hand', exact: true });
      const chat = page.getByRole('button', { name: 'Open Table Chat', exact: true });
      for (const button of [leave, chat]) {
        await expect(button).toBeVisible();
        expect(
          await button.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            );
          }),
          'the control receives taps at its centre'
        ).toBe(true);
      }
      expect(
        Math.abs((await leave.boundingBox())!.y - (await chat.boundingBox())!.y)
      ).toBeLessThanOrEqual(1);
      const body = await page.locator('body').innerText();
      expect(body, 'no Lightning start error is shown').not.toMatch(
        /(can.?t|cannot|unable to|could not|won.?t)\s+start|not enough players/i
      );
    } finally {
      engine.dispose();
    }
  });
});

/* A WEAK PHONE KEEPS UP WITH AN ORDINARY TABLE (2026-12-18, hand 62825620).
   A new player on a low-end Android phone was timed out or folded in all eight
   of his hands while he was tapping: one page-level `:has()` rule restyled the
   whole page for every change on the felt. At a throttled CPU that build ran
   one frame a second, with a median 3.6 s before the page could run a tap.
   What is counted is the browser's own restyle passes that took in most of the
   page, over eight ordinary turns: about 360 on that build, 2 after the fix.
   A count, not a time, so the runner's speed has no part in it. */
test('an ordinary turn does not restyle the whole page', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 780 });
  const engine = await openTable(page, {
    name: 'weak phone',
    width: 393,
    height: 780,
    seats: 9,
    art: { hero: 'photo', opponents: ['wolf', 'aztec', 'photo'] },
  });
  try {
    const cdp = await page.context().newCDPSession(page);
    const restyled: number[] = [];
    cdp.on('Tracing.dataCollected', ({ value }) => {
      for (const entry of value as Array<{ name?: string; args?: { elementCount?: number } }>)
        if (entry.name === 'UpdateLayoutTree' && entry.args?.elementCount)
          restyled.push(entry.args.elementCount);
    });
    const traced = new Promise<void>((done) => cdp.once('Tracing.tracingComplete', () => done()));
    await cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['blink', 'devtools.timeline'] },
    });
    for (let step = 0; step < 8; step++) {
      engine.opponentActs(step);
      await page.waitForTimeout(1_500);
    }
    await cdp.send('Tracing.end');
    await traced;
    // The trace really saw the table play.
    expect(restyled.length, 'restyle passes recorded').toBeGreaterThan(20);
    expect(
      restyled.filter((elements) => elements > 300).length,
      'restyle passes that took in most of the page'
    ).toBeLessThan(30);
  } finally {
    engine.dispose();
  }
});

test('Lightning leave requested before the dealt snapshot waits for the hand', async ({ page }) => {
  const scenario = SCENARIOS.find((s) => s.lightning && !s.feeder)!;
  const engine = await openTable(page, scenario, true);
  try {
    let stops = 0;
    await page.route('**/rpc/fn_lightning_stop_room_playing', (route) => {
      stops++;
      return route.fulfill({ json: { ok: true, in_hand: true, exited: false } });
    });
    await page.getByRole('button', { name: 'Leave Next Hand', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Playing One More Hand', exact: true })
    ).toBeVisible();
    expect(stops).toBe(0);
    engine.deliverDealtHand();
    const check = page.locator('.action-panel .action-btn').filter({ hasText: /check/i }).first();
    await expect(check).toBeEnabled();
    await expect.poll(() => stops).toBe(1);
    const [action] = await Promise.all([
      page.waitForRequest(
        (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/action'
      ),
      check.click(),
    ]);
    expect(action.postDataJSON()).toMatchObject({ tableId: ROOM, action: 'check' });
    engine.heroChecks();
    await expect(
      page.getByRole('button', { name: 'Leaving After This Hand', exact: true })
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp('/table/' + ROOM));
    engine.releaseSettledRoom();
    await expect(page).not.toHaveURL(new RegExp('/table/' + ROOM));
  } finally {
    engine.dispose();
  }
});

test('Lightning allows an explicit fast fold after a late same-hand reconnect', async ({
  page,
}) => {
  const scenario = { ...SCENARIOS[0], lightning: true, plo5: true, pricedOffTurn: true };
  const engine = await openTable(page, scenario, true);
  const actions: unknown[] = [];
  try {
    await page.route('**/action', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      actions.push(route.request().postDataJSON());
      return route.fulfill({
        json:
          actions.length === 1
            ? { success: false, code: 'ACTION_STATE_PENDING' }
            : { success: true },
      });
    });
    engine.deliverDealtHand();
    const fold = page.locator('.pre-action-btn.fold');
    await expect(fold).toBeEnabled();
    engine.holdFirstDeal();
    await fold.click();
    await expect(page.getByText(/Your Action Could Not Be Confirmed/i)).toBeVisible();
    await engine.disconnect();
    await expect.poll(() => engine.connected).toBe(true);
    // The original one-shot resync gave up after 2.5s.
    await page.waitForTimeout(2700);
    expect(actions).toHaveLength(1);
    engine.deliverDealtHand();
    await expect(fold).toBeEnabled();
    await fold.click();
    await expect.poll(() => actions.length).toBe(2);
    for (const action of actions)
      expect(action).toMatchObject({
        action: 'fast_fold',
        actionContext: 'lightning-hand:4a4d0000-0000-4000-8000-000000000101',
      });
  } finally {
    engine.dispose();
  }
});

test('Lightning answers a check on press and ignores its old reply after the next deal', async ({
  page,
}) => {
  const scenario = SCENARIOS.find((s) => s.lightning && !s.feeder && !s.plo4)!;
  const engine = await openTable(page, scenario);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const submissions: string[] = [];
  try {
    await page.route('**/action', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      submissions.push(route.request().postDataJSON().actionContext);
      if (submissions.length === 1) {
        await held;
        return route.fulfill({
          status: 400,
          json: { success: false, code: 'STALE_ACTION', error: 'Old decision' },
        });
      }
      return route.fulfill({ json: { success: true } });
    });
    const check = page.locator('.action-panel .action-btn').filter({ hasText: /check/i }).first();
    await expect(check).toBeEnabled();
    await check.evaluate((button) => {
      (button as HTMLElement).click();
      (button as HTMLElement).click();
    });
    await expect(page.locator('.seat-wrapper--hero .seat__action')).toHaveText(/check/i);
    await expect.poll(() => submissions.length).toBe(1);
    engine.nextLightningDeal();
    await expect(page.locator('.table-brand__hand')).toContainText('102');
    await expect(check).toBeEnabled();
    release();
    await check.click();
    await expect.poll(() => submissions.length).toBe(2);
    expect(submissions[0]).toContain('000101:flop');
    expect(submissions[1]).toContain('000102:flop');
    await expect(page.getByText('Old decision', { exact: true })).toHaveCount(0);
  } finally {
    release();
    engine.dispose();
  }
});

test.describe('375px Lightning PLO5', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  test('long alias and deep stack fit, and the raise slider receives taps after reconnect', async ({
    page,
  }) => {
    const alias = 'MountainRiverCaptain';
    const scenario: Scenario = {
      name: '375px Lightning PLO5',
      width: 375,
      height: 667,
      seats: 6,
      lightning: true,
      plo5: true,
      heroAlias: alias,
      heroStack: 1234567,
    };
    const engine = await openTable(page, scenario);
    try {
      const hero = page.locator('.seat-wrapper--hero');
      const cards = hero.locator('.seat__cards--hero .seat__card');
      const name = hero.locator('.seat__name-text');
      const stack = hero.locator('.seat__stack');
      await expect(cards).toHaveCount(5);
      await expect(name).toHaveText(alias);
      await expect(stack).toHaveText('1,234,567');
      const plate = hero.locator('.seat__info');
      for (const text of [name, stack]) {
        const bounds = await text.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().toJSON();
        });
        const plateBounds = await plate.evaluate((el) => el.getBoundingClientRect().toJSON());
        expect(bounds.left).toBeGreaterThanOrEqual(plateBounds.left - 1);
        expect(bounds.right).toBeLessThanOrEqual(plateBounds.right + 1);
      }
      await engine.disconnect();
      await expect.poll(() => engine.connected, { timeout: 30000 }).toBe(true);
      await expect(cards).toHaveCount(5);
      await expect(name).toHaveText(alias);
      await expect(stack).toHaveText('1,234,567');
      const raise = page.locator('.action-panel .action-btn').filter({ hasText: /raise/i });
      await raise.tap();
      const slider = page.getByRole('slider');
      await expect(slider).toBeVisible();
      const before = await slider.inputValue();
      await slider.tap();
      await expect.poll(() => slider.inputValue()).not.toBe(before);
    } finally {
      engine.dispose();
    }
  });
});

test('Lightning previous hand stays pinned and recovers a missed archive receipt on reconnect', async ({
  page,
}) => {
  const engine = await openTable(page, SCENARIOS.find((s) => s.lightning)!);
  try {
    engine.nextLightningDeal();
    await verifyLightningPreviousHandReview(page, {
      room: ROOM,
      viewer: PLAYER,
      number: 101,
      dealId: '4a4d0000-0000-4000-8000-000000000101',
      advance: () => engine.nextLightningDeal(),
      disconnect: () => engine.disconnect(),
    });
  } finally {
    engine.dispose();
  }
});

test('Lightning confirms a leave only against the original pool session when its occupancy is reused', async ({
  page,
}) => {
  const scenario = SCENARIOS.find((s) => s.lightning && !s.feeder)!;
  const engine = await openTable(page, scenario);
  try {
    await verifyLightningStaleCashout(page, {
      tableId: TABLE,
      seatNumber: 1,
      occupancyId: '66666666-1111-4444-8888-555555555555',
      poolSessionId: ROOM,
    });
  } finally {
    engine.dispose();
  }
});

test('Lightning restores an unanswered Keep Playing request after a reload', async ({ page }) => {
  const scenario = SCENARIOS.find((s) => s.lightning && !s.feeder)!;
  const engine = await openTable(page, scenario, true);
  let stops = 0;
  let resumes = 0;
  const queueKey = 'ca:lightning-leave-after-hand:v1:' + PLAYER + ':' + ROOM;
  try {
    await page.route('**/rpc/fn_lightning_stop_room_playing', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        p_cluster_id: CLUSTER,
        p_pool_session_id: ROOM,
      });
      stops++;
      return route.fulfill({ json: { ok: true, in_hand: true, exited: false } });
    });
    await page.route('**/rpc/fn_lightning_resume_room_playing', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        p_cluster_id: CLUSTER,
        p_pool_session_id: ROOM,
      });
      resumes++;
      return resumes === 1
        ? route.fulfill({ status: 400, json: { code: 'PGRST202', message: 'No receipt' } })
        : route.fulfill({ json: { ok: true, withdrawn: true } });
    });
    await page.getByRole('button', { name: 'Leave Next Hand', exact: true }).click();
    engine.deliverDealtHand();
    await page.getByRole('button', { name: 'Leaving After This Hand', exact: true }).click();
    await expect.poll(() => resumes).toBe(1);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), queueKey))
      .toBe('resuming');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => resumes).toBe(2);
    await expect(page.getByRole('button', { name: 'Leave Next Hand', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), queueKey)).toBeNull();
    expect(stops).toBe(1);
  } finally {
    engine.dispose();
  }
});

test('Lightning restores the newly owed final-hand choice after reload and Stay keeps the seat', async ({
  page,
}) => {
  const scenario = SCENARIOS.find((s) => s.lightning && !s.feeder)!;
  const engine = await openTable(page, scenario, true);
  let remaining = 0;
  let resumes = 0;
  let cashouts = 0;
  try {
    await page.route('**/rpc/fn_my_hit_run_status', (route) =>
      route.fulfill({
        json: [
          {
            table_id: TABLE,
            hands_remaining: remaining,
            hands_required: 10,
            hands_played: 10 - remaining,
          },
        ],
      })
    );
    await page.route('**/rpc/fn_lightning_stop_room_playing', (route) =>
      route.fulfill({ json: { ok: true, in_hand: true, exited: false } })
    );
    await page.route('**/rpc/fn_lightning_resume_room_playing', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        p_cluster_id: CLUSTER,
        p_pool_session_id: ROOM,
      });
      resumes++;
      return route.fulfill({ json: { ok: true, withdrawn: false } });
    });
    await page.route('**/leave*-occupancy', (route) => {
      cashouts++;
      return route.abort();
    });
    await page.getByRole('button', { name: 'Leave Next Hand', exact: true }).click();
    engine.deliverDealtHand();
    await expect(
      page.getByRole('button', { name: 'Leaving After This Hand', exact: true })
    ).toBeVisible();
    remaining = 3;
    engine.releaseSettledRoom();
    const stay = page.getByRole('button', { name: 'Stay And Play', exact: true });
    await expect(stay).toBeVisible();
    await expect(page.getByTestId('hit-run-confirm-count')).toContainText('3');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('hit-run-confirm-count')).toContainText('3');
    await stay.click();
    await expect.poll(() => resumes).toBe(1);
    await expect(stay).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp('/table/' + ROOM));
    expect(cashouts).toBe(0);
  } finally {
    engine.dispose();
  }
});

test.describe('six seated phone chairs', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  test('lower opponents share a row with the hero dealer left and wager above', async ({
    page,
  }) => {
    const engine = await openTable(page, {
      name: 'six seated geometry',
      width: 390,
      height: 844,
      seats: 6,
      heroDealerWithBet: true,
      art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
    });
    try {
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const chairs = [...document.querySelectorAll<HTMLElement>('.seat-wrapper')];
            const lower = chairs.filter(
              (w) => parseFloat(w.style.top) > 50 && parseFloat(w.style.left) !== 50
            );
            const rect = (el: Element | null) => el?.getBoundingClientRect();
            const hero = rect(document.querySelector('.seat--hero .seat__avatar-img'));
            const chip = rect(document.querySelector('.seat--hero .seat__bet-chips'));
            const dealer = rect(document.querySelector('.dealer-button'));
            if (
              !hero ||
              !chip ||
              !dealer ||
              lower.length !== 2 ||
              !hero.height ||
              !chip.height ||
              !dealer.height
            )
              return false;
            const plates = lower.map((w) => rect(w.querySelector('.seat__info')));
            return (
              plates.every(Boolean) &&
              Math.abs(plates[0]!.top - plates[1]!.top) < 1 &&
              dealer.right <= hero.left &&
              chip.bottom <= hero.top
            );
          })
        )
        .toBe(true);

      // Measure the rendered 600px phone layout, before device scaling.
      const sizes = await page.evaluate(() => {
        const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
        const font = (selector: string) =>
          parseFloat(style(selector).fontSize) * Number(style(selector).zoom);
        const table = parseFloat(style('.table-scaler').getPropertyValue('--table-w'));
        const rem = parseFloat(style('html').fontSize);
        return {
          table,
          rem,
          chip: parseFloat(style('.seat--hero .cp-chip').width),
          pile: parseFloat(style('.pot-display__pile-chip').width),
          wager: font('.seat--hero .cp-amount'),
          pot: font('.pot-display__amount') * Number(style('.pot-display__main').zoom),
          stack: font('.seat--hero .seat__stack-text'),
        };
      });
      const { table, rem } = sizes;
      expect(sizes.chip).toBeCloseTo(1.5 * Math.max(10, table * 0.036), 1);
      expect(sizes.pile).toBe(sizes.chip);
      expect(sizes.wager).toBeCloseTo(1.5 * 0.8 * rem, 1);
      expect(sizes.pot).toBeCloseTo(1.5 * 0.85 * rem, 1);
      expect(sizes.stack).toBeCloseTo(
        1.5 * Math.min(1.1875 * rem, Math.max(rem, table * 0.046)),
        1
      );
    } finally {
      await engine.dispose();
    }
  });
});

// Owner, 2026-12-30: six-max is a clone of the approved reference. One name
// box size, a bottom player three quarters of the side portraits whose head
// stays under the whole print, and a position pill that can be read.
for (const height of [700, 851] as const)
  test.describe(`approved six-max reference at 390x${height}`, () => {
    test.use({ viewport: { width: 390, height }, isMobile: true, hasTouch: true });
    test('the bottom player clears the print and the side portraits stay large', async ({
      page,
    }) => {
      const engine = await openTable(page, {
        name: 'reference',
        width: 390,
        height,
        seats: 6,
        bombPot: true,
        game: { cards: 5 },
        art: { hero: 'wolf', opponents: ['wolf'] },
      });
      try {
        engine.state.players.forEach((player, i) => {
          player.position = ['SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ'][i];
        });
        engine.street({ 2: { bet: 20 }, 3: { bet: 80 } }, 3, 'flop');
        await expect(page.locator('.seat__position-badge')).toHaveCount(6);
        await expect
          .poll(() =>
            page.evaluate(() => {
              const all = (query: string) => [...document.querySelectorAll<HTMLElement>(query)];
              const boxes = all('.seat__info').map((box) =>
                Math.round(
                  parseFloat(box.style.getPropertyValue('--sp-frame-w')) || box.offsetWidth
                )
              );
              const head = document
                .querySelector('.seat-wrapper--hero .seat__avatar-img')!
                .getBoundingClientRect();
              const sides = all(
                '.seat-wrapper:not(.seat-wrapper--hero,.seat-wrapper--cap) .seat__avatar-img'
              ).map((image) => image.getBoundingClientRect().height);
              const print = document.querySelector('.table-brand__meta')!.getBoundingClientRect();
              return {
                boxes: new Set(boxes).size,
                // The crop leaves 1.2% of air above the crown.
                headOnPrint: print.bottom > head.top + head.height * 0.05,
                ratios: sides.map((side) => Math.round((20 * head.height) / side) / 20),
                pills: all('.seat__position-badge').every(
                  (pill) => parseFloat(getComputedStyle(pill).fontSize) >= 13
                ),
              };
            })
          )
          .toEqual({ boxes: 1, headOnPrint: false, ratios: Array(4).fill(0.75), pills: true });
      } finally {
        await engine.dispose();
      }
    });
  });

// Owner, 2026-12-30, a 593x1222 window on a desktop monitor: "the top avatar
// is appearing at the top of the screen, and the table shrunk". The phone rail
// cap applied by width alone while the chair was placed by the desktop rules.
// 700px is the band where the rail mask had hidden that player completely.
for (const [width, height] of [
  [593, 1222],
  [700, 1222],
  [1440, 900],
] as const)
  test.describe(`desktop six-max window ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    test('the top player sits on the rail of a full-size table', async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(screen, 'width', { get: () => 2560 });
      });
      const engine = await openTable(page, {
        name: 'desktop window',
        width,
        height,
        seats: 6,
        desktopWagers: true,
        game: { cards: 5 },
        art: { hero: 'wolf', opponents: ['wolf'] },
      });
      try {
        await expect(page.locator('.table-page')).toHaveClass(/table-page--desktop-ui/);
        await expect
          .poll(() =>
            page.evaluate(() => {
              const rect = (query: string) =>
                document.querySelector(query)!.getBoundingClientRect();
              const rail = rect('.table-art');
              const plate = rect('.seat-wrapper--cap .seat__info');
              const head = rect('.seat-wrapper--cap .seat__avatar-img');
              return {
                offTheRail: Math.max(0, Math.round(rail.top - plate.bottom)),
                squat: rail.height / rail.width < 1.4,
                hidden: head.top > rail.top,
              };
            })
          )
          .toEqual({ offTheRail: 0, squat: false, hidden: false });
      } finally {
        await engine.dispose();
      }
    });
  });

// Dan 2026-12-30, a live nine-max tournament in a desktop window: "the avatars
// in the middle of the table seem to be cut off on both sides".
for (const [width, height] of [
  [593, 1222],
  [1440, 900],
] as const)
  test.describe(`desktop nine-max window ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    test('no side player is sliced down his sides', async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(screen, 'width', { get: () => 2560 });
      });
      const engine = await openTable(page, {
        name: 'desktop window',
        width,
        height,
        seats: 9,
        desktopWagers: true,
        art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
      });
      try {
        await expect(page.locator('.table-page')).toHaveClass(/table-page--desktop-ui/);
        await expect
          .poll(() =>
            page.evaluate(() => {
              const board = document.querySelector('.community-area')!.getBoundingClientRect();
              const view = document.querySelector('.table-page')!.getBoundingClientRect();
              const art = document.querySelectorAll<HTMLElement>(
                '.seat-wrapper:not(.seat-wrapper--cap,.seat-wrapper--hero) .seat__avatar-img[data-portrait]'
              );
              const sliced = Array.from(art).flatMap((image) => {
                const style = getComputedStyle(image);
                const box = image.getBoundingClientRect();
                // The untrimmed strip, in portrait heights either side of him.
                const half = parseFloat(style.getPropertyValue('--portrait-half'));
                const free = Math.max(0, 0.5 - (half * box.height) / box.width);
                const cut = (side: string) =>
                  parseFloat(image.style.getPropertyValue(`--board-${side}`)) / 100 || 0;
                const left = box.left + cut('left') * box.width;
                const right = box.right - cut('right') * box.width;
                const near = (a: number, b: number) => Math.abs(a - b) <= 3;
                const measured =
                  (cut('left') <= free + 0.001 ||
                    near(left, board.right) ||
                    near(left, view.left)) &&
                  (cut('right') <= free + 0.001 ||
                    near(right, board.left) ||
                    near(right, view.right));
                return half >= 0.5 && measured ? [] : [{ half, left, right }];
              });
              return { players: art.length, sliced };
            })
          )
          .toEqual({ players: 6, sliced: [] });
      } finally {
        await engine.dispose();
      }
    });
  });

// Dan 2026-12-30: "avatars displays and sizes were not changed or altered for
// the spins or sit n go's. They are both still using the old style".
for (const [format, seats] of [
  ['spin', 3],
  ['sng', 2],
] as const)
  for (const [width, height, desktop] of [
    [393, 851, false],
    [390, 700, false],
    [320, 568, false],
    [593, 1222, true],
  ] as const)
    test.describe(`${format} portraits ${width}x${height}`, () => {
      test.use({
        viewport: { width, height },
        ...(desktop ? {} : { isMobile: true, hasTouch: true }),
      });
      test('every player is a head-and-shoulders portrait clear of the board', async ({ page }) => {
        if (desktop)
          await page.addInitScript(() => {
            Object.defineProperty(screen, 'width', { get: () => 2560 });
          });
        const engine = await openTable(page, {
          name: `${format} portraits`,
          width,
          height,
          seats,
          tournament: format,
          desktopWagers: desktop,
          art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
        });
        try {
          await expect(page.locator('.table-page--short-match')).toHaveCount(1);
          engine.street({ 2: { bet: 60 } }, 1, 'river');
          await expect(page.locator('.community-cards__card')).toHaveCount(5);
          await expect
            .poll(() =>
              page.evaluate(() => {
                const cards = Array.from(
                  document.querySelectorAll('.community-cards__card'),
                  (card) => card.getBoundingClientRect()
                );
                const players = Array.from(
                  document.querySelectorAll<HTMLElement>('.seat__avatar-img[data-portrait]')
                );
                return {
                  players: players.length,
                  oldStyle: players.filter((i) => getComputedStyle(i).objectFit !== 'cover').length,
                  onTheBoard: players.filter((image) => {
                    const box = image.getBoundingClientRect();
                    return cards.some(
                      (card) =>
                        box.left < card.right &&
                        box.right > card.left &&
                        box.top < card.bottom - 2 &&
                        box.bottom > card.top + 2
                    );
                  }).length,
                };
              })
            )
            .toEqual({ players: seats, oldStyle: 0, onTheBoard: 0 });
        } finally {
          await engine.dispose();
        }
      });
    });

test('two all-in markers stay put through collection and clear on the next hand', async ({
  page,
}) => {
  const size = { width: 1280, height: 800 };
  await page.setViewportSize(size);
  const engine = await openTable(page, {
    name: 'all-in collection',
    ...size,
    seats: 6,
    art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
  });
  try {
    const pucks = page.locator('.seat__allin-puck');
    const chips = page.locator('[data-wager-kind="chips"]');
    const shoves = (bet: number) => ({ 2: { bet, allIn: true }, 4: { bet, allIn: true } });
    engine.street(shoves(1000), 3);
    await expect(chips).toHaveCount(2);
    await expect(pucks).toHaveCount(2);
    // Allow both stacks to land before sampling the street change.
    await page.waitForTimeout(1800);
    const drift = await page.evaluateHandle(() => {
      const markers = Array.from(document.querySelectorAll('.seat__allin-puck'));
      const start = markers.map((el) => el.getBoundingClientRect());
      const sample = { max: 0, collectedFrames: 0 };
      function frame() {
        markers.forEach((el, i) => {
          const r = el.getBoundingClientRect();
          sample.max = Math.max(sample.max, Math.hypot(r.x - start[i].x, r.y - start[i].y));
        });
        if (!document.querySelector('[data-wager-kind="chips"]')) sample.collectedFrames++;
        if (sample.collectedFrames < 30) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
      return sample;
    });
    engine.street(shoves(0), 3, 'flop');
    await expect(chips).toHaveCount(0);
    await page.waitForFunction((sample) => sample.collectedFrames === 30, drift);
    await expect(pucks).toHaveCount(2);
    expect((await drift.jsonValue()).max).toBeLessThan(0.5);
    engine.freshHand(3);
    await expect(pucks).toHaveCount(0);
  } finally {
    engine.dispose();
  }
});

// Every seat at once includes the hero, the dealer and both edges of a full ring.
// Check the transition itself: a marker can jump out and back between screenshots.
for (const mobile of [false, true]) {
  test.describe(`all-in anchors on ${mobile ? 'mobile' : 'desktop'}`, () => {
    const size = mobile ? { width: 393, height: 852 } : { width: 1280, height: 800 };
    test.use({ viewport: size, isMobile: mobile, hasTouch: mobile });
    for (const format of ['cash', 'sng', 'spin', 'mtt'] as const) {
      for (const seats of Object.keys(DRAWABLE_SEAT_RINGS).map(Number)) {
        if (format === 'spin' && seats !== 3) continue;
        test(`${format} ${seats} seats stay fixed through collection`, async ({ page }) => {
          const tournament = format === 'cash' ? undefined : format;
          const engine = await openTable(page, {
            name: 'all-in ring',
            ...size,
            seats,
            tournament,
            art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
          });
          try {
            await expect(page.locator('.table-page')).toHaveAttribute('data-seats', String(seats));
            await expect(page.locator('.table-page--tournament')).toHaveCount(tournament ? 1 : 0);
            if (tournament)
              await expect(page.locator('.table-brand__game')).toContainText(`Fixture ${format}`, {
                ignoreCase: true,
              });
            const chairs = Array.from({ length: seats }, (_, i) => i + 1);
            const chips = page.locator('[data-wager-kind="chips"]');
            const markers = page.locator('.seat__allin-puck');
            engine.allInStreet(false);
            await expect(chips).toHaveCount(seats);
            await expect(markers).toHaveCount(seats);
            await page.waitForTimeout(1800);
            // A loaded runner can still be placing the last marker then. The
            // drift below must start from rest: wait for half a second in
            // which no marker moves.
            await markers.evaluateAll(
              (pucks) =>
                new Promise<void>((resolve) => {
                  const read = () =>
                    pucks.map((puck) => {
                      const { x, y } = puck.getBoundingClientRect();
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    });
                  let last = '';
                  let since = performance.now();
                  const look = () => {
                    const now = read().join(' ');
                    if (now !== last) {
                      last = now;
                      since = performance.now();
                    }
                    if (performance.now() - since >= 500) resolve();
                    else requestAnimationFrame(look);
                  };
                  look();
                })
            );
            expect(await page.evaluate(misreadWagers)).toEqual([]);
            const sample = await page.evaluateHandle((numbers) => {
              const seats = numbers.map((n) => {
                const seat = document.querySelector(`[data-seat-num="${n}"][data-player-id]`);
                const marker = seat?.querySelector('.seat__allin-puck');
                if (!seat || !marker) throw new Error(`Missing marker at seat ${n}`);
                return {
                  seat,
                  marker,
                  owner: seat.getAttribute('data-player-id'),
                  start: marker.getBoundingClientRect(),
                };
              });
              const result = { frames: 0, drift: numbers.map(() => 0), lost: 0 };
              function frame() {
                seats.forEach(({ seat, marker, owner, start }, i) => {
                  const r = marker.getBoundingClientRect();
                  if (
                    !marker.isConnected ||
                    !seat.contains(marker) ||
                    !owner ||
                    seat.getAttribute('data-player-id') !== owner ||
                    !r.width ||
                    !r.height ||
                    getComputedStyle(marker).visibility !== 'visible'
                  )
                    result.lost = i + 1;
                  result.drift[i] = Math.max(
                    result.drift[i],
                    Math.hypot(r.x - start.x, r.y - start.y)
                  );
                });
                if (!document.querySelector('[data-wager-kind="chips"]')) result.frames++;
                if (result.frames < 30) requestAnimationFrame(frame);
              }
              frame();
              return result;
            }, chairs);
            engine.allInStreet(true);
            await expect(chips).toHaveCount(0);
            await page.waitForFunction((s) => s.frames === 30, sample);
            await expect(markers).toHaveCount(seats);
            const { lost, drift } = await sample.jsonValue();
            expect(lost, 'seat lost its marker').toBe(0);
            expect(Math.max(...drift), `drift by seat ${drift.join(', ')}`).toBeLessThan(0.5);
            expect(await page.evaluate(misreadWagers)).toEqual([]);
            engine.freshHand(seats);
            await expect(markers).toHaveCount(0);
          } finally {
            engine.dispose();
          }
        });
      }
    }
  });
}

// The live spectator cannot measure capacities that are not dealing.
// Replay a full flop with short wagers and the same desktop checks in CI.
for (const seats of [3, 4, 5, 7, 8] as const) {
  test(`desktop ${seats}-seat wagers clear the pot rim through resize`, async ({ page }) => {
    const first = DESKTOP_LIVE_TABLE_SIZES[0];
    await page.setViewportSize(first);
    const engine = await openTable(page, {
      name: 'desktop ring',
      ...first,
      seats,
      desktopWagers: true,
      art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
    });
    try {
      for (const size of DESKTOP_LIVE_TABLE_SIZES) {
        await page.setViewportSize(size);
        await expect(page.locator('.seat__bet-chips .cp-amount')).toHaveCount(seats);
        await expect(page.locator('.pot-display')).toBeVisible();
        await expect
          .poll(
            async () => {
              const layout = await readDesktopTableLayout(page);
              return {
                seats: layout.seats,
                occupied: layout.occupied,
                violations: [
                  ...desktopLayoutViolations(layout),
                  ...(await page.evaluate(misreadWagers)),
                ],
              };
            },
            { message: `${seats} seats at ${size.width}x${size.height}`, timeout: 12000 }
          )
          .toEqual({ seats, occupied: seats, violations: [] });
      }
    } finally {
      engine.dispose();
    }
  });
}

/* ChrisMorgan21, 2026-12-25, Nightly 35K Table 63: ZoeA was all in for 6.8 BB
 * and her chips were drawn beside bluffsh4rk's name plate, on top of his blind.
 * "I folded here bc I thought he bet 6.8bb and had 54bb behind." Every phone
 * height matters: the chairs of one column close up as the table gets shorter
 * (an open tournament panel, a browser's bars), and that is what broke it. */
test.describe('a bet reads as the player who made it', () => {
  for (const [label, width, height, seats] of [
    ['nine players, table squeezed as by the tournament panel', 390, 640, 9],
    ['nine players, a phone browser with its bars showing', 390, 700, 9],
    ['nine players, a tall installed app', 430, 932, 9],
    ['six players, a small phone', 375, 667, 6],
    // 2026-12-26: a D over the figure. Every desktop table did it, and a phone
    // squeezed as far as the tournament panel squeezes one.
    ['nine players, the shortest phone felt', 390, 560, 9],
    ['nine players, a desktop', 1440, 900, 9],
    ['six players, a laptop', 1280, 800, 6],
    ['nine players, a tablet on its side', 1024, 768, 9],
    ['nine players, a tablet upright', 820, 1180, 9],
    // Dan 2027-01-02: the lower chairs stand lower on a table being watched.
    ['watching nine players, a desktop', 1440, 900, 9],
    ['watching nine players, a tablet upright', 820, 1180, 9],
  ] as const)
    test.describe(label, () => {
      test.use({
        viewport: { width, height },
        isMobile: width < 600,
        hasTouch: width < 600,
        deviceScaleFactor: width < 600 ? SHOT_DPR : 1,
      });
      test('the dealer button never hides a bet, and never hops when one lands', async ({
        page,
      }) => {
        test.setTimeout(240_000);
        const engine = await openTable(page, {
          name: label,
          width,
          height,
          seats,
          watching: label.startsWith('watching'),
          art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
        });
        const clear = (what: string) =>
          expect
            .poll(async () => (await page.evaluate(misreadWagers)).join('; '), {
              message: `${label}: ${what}`,
              timeout: 12_000,
              intervals: [500],
            })
            .toBe('');
        // Where it comes to rest: its glide between seats takes 0.6s, and longer on a busy runner.
        const button = async () => {
          let last = (await page.locator('.dealer-button').boundingBox())!;
          for (let still = 0, looks = 0; still < 3 && looks < 60; looks++) {
            await page.waitForTimeout(150);
            const next = (await page.locator('.dealer-button').boundingBox())!;
            still = Math.hypot(next.x - last.x, next.y - last.y) < 0.1 ? still + 1 : 0;
            last = next;
          }
          return last;
        };
        try {
          for (let dealer = 1; dealer <= seats; dealer++) {
            engine.freshHand(dealer);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
            // Let the glide begin before asking where it ends.
            await page.waitForTimeout(1_000);
            const before = await button();
            engine.street({ [dealer]: { bet: 25 } }, dealer);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(1);
            await page.waitForTimeout(700);
            await clear(`seat ${dealer} bets on the button`);
            const after = await button();
            if (width >= 600)
              expect(
                Math.hypot(after.x - before.x, after.y - before.y),
                `${label}: the button hopped when seat ${dealer} bet`
              ).toBeLessThan(2);
            engine.street({ [dealer]: { bet: 1_000, allIn: true } }, dealer);
            await expect(page.locator('.seat__allin-puck')).toHaveCount(1);
            await page.waitForTimeout(700);
            await clear(`seat ${dealer} raises all in on the button`);
            engine.freshHand(dealer);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
            engine.street({ [dealer]: { bet: 1_000, allIn: true } }, dealer);
            await expect(page.locator('.seat__allin-puck')).toHaveCount(1);
            await page.waitForTimeout(700);
            await clear(`seat ${dealer} open shoves on the button`);
          }
        } finally {
          engine.dispose();
        }
      });
      test('blinds, then each player in turn all in', async ({ page }) => {
        test.setTimeout(240_000);
        const engine = await openTable(page, {
          name: label,
          width,
          height,
          seats,
          watching: label.startsWith('watching'),
          art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
        });
        const settled = async (what: string) => {
          await expect
            .poll(async () => (await page.evaluate(misreadWagers)).join('; '), {
              message: `${label}: ${what}`,
              timeout: 12_000,
              intervals: [500],
            })
            .toBe('');
        };
        const heights = () =>
          page
            .locator('.seat > .seat__info')
            .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
        try {
          for (let seat = 1; seat <= seats; seat++) {
            const before = seat === 1 ? seats : seat - 1;
            engine.freshHand(before);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
            const rest = await heights();
            engine.street({ [before]: { bet: 5 } }, before);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(1);
            engine.street({ [before]: { bet: 5 }, [seat]: { bet: 34, allIn: true } }, before);
            await expect(page.locator('.seat__allin-puck')).toHaveCount(1);
            // No call or runout has arrived. The stack is already replaced.
            const plate = page.locator('.seat__info:has(.seat__stack-allin)');
            await expect(plate).toHaveCount(1);
            expect(await plate.locator('.seat__stack').textContent()).toBe('ALL IN');
            await page.waitForTimeout(700);
            await settled(`seat ${seat} all in over seat ${before}'s blind`);
            const grown = await heights();
            expect(
              Math.max(...grown.map((height, i) => Math.abs(height - rest[i]))),
              `the tag never makes a plate taller (seat ${seat}, before ${rest}, after ${grown})`
            ).toBeLessThanOrEqual(0.5);
            if (process.env.PHONE_LAYOUT_SHOTS)
              await page.screenshot({
                path: resolve(
                  process.env.PHONE_LAYOUT_SHOTS,
                  `bets-${width}x${height}-${seat}.png`
                ),
              });
          }
          engine.freshHand(2);
          await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
          const everyone = Object.fromEntries(
            Array.from({ length: seats }, (_, i) => [i + 1, { bet: 25 }])
          );
          engine.street(everyone, 2, 'flop');
          await expect(page.locator('.seat__bet-chips')).toHaveCount(seats);
          await page.waitForTimeout(700);
          await settled('every player in for the same bet');
        } finally {
          engine.dispose();
        }
      });
    });
});

/* 2026-12-26: every bet test above deals Hold'em. Four, five and six cards, a
 * second board and a note on every opponent leave the least room at a seat. */
test.describe('a bet reads as the player who made it, whatever the game', () => {
  const GAMES = [
    ['PLO4 with notes', { cards: 4, notes: true }],
    ['a double-board PLO5 bomb pot', { cards: 5, boards: 2 }],
    ['PLO6 with notes', { cards: 6, notes: true }],
  ] as const;
  for (const [width, height, seats] of [
    [390, 700, 9],
    [1280, 800, 6],
  ] as const)
    test.describe(`${width}x${height}`, () => {
      test.use({
        viewport: { width, height },
        isMobile: width < 600,
        hasTouch: width < 600,
        deviceScaleFactor: 1,
      });
      for (const [name, game] of GAMES)
        test(`${name}, ${seats} players`, async ({ page }) => {
          test.setTimeout(240_000);
          const engine = await openTable(page, {
            name,
            width,
            height,
            seats,
            art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
            game,
          });
          const clear = async (what: string) => {
            await page.waitForTimeout(700);
            await expect
              .poll(async () => (await page.evaluate(misreadWagers)).join('; '), {
                message: `${name} at ${width}x${height}: ${what}`,
                timeout: 12_000,
                intervals: [500],
              })
              .toBe('');
          };
          const everyone = Object.fromEntries(
            Array.from({ length: seats }, (_, i) => [i + 1, { bet: 25 }])
          );
          try {
            // The scene is the game it says it is, or this proves nothing.
            await expect(page.locator('.seat:not(.seat--hero) .seat__card')).toHaveCount(
              (seats - 1) * game.cards
            );
            if ('notes' in game)
              await expect(page.locator('.seat__note-marker')).toHaveCount(seats - 1);
            if ('boards' in game)
              await expect(page.locator('.community-cards__card')).toHaveCount(6);
            for (let dealer = 1; dealer <= seats; dealer++) {
              const next = (dealer % seats) + 1;
              engine.freshHand(dealer);
              await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
              engine.street({ [dealer]: { bet: 25 }, [next]: { bet: 1_000, allIn: true } }, dealer);
              await expect(page.locator('.seat__allin-puck')).toHaveCount(1);
              await clear(`seat ${next} all in over the button's bet`);
            }
            for (const dealer of [1, 4, 5]) {
              engine.freshHand(dealer);
              await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
              engine.street({ ...everyone, [dealer]: { bet: 1_000, allIn: true } }, dealer, 'flop');
              await expect(page.locator('.seat__allin-puck')).toHaveCount(1);
              await clear(`everyone in on the flop, seat ${dealer} all in on the button`);
            }
          } finally {
            engine.dispose();
          }
        });
    });
});

/* The Rake, 2027-01-02, on a desktop: "player directly to my right was allin and
 * while the runout was being played, the round white dealer button was covering
 * his hole cards". Every seat holds the button once, and the hands on both sides
 * of it turn over with the chips still down, then the board runs out. */
test.describe('the dealer button never covers a shown hand', () => {
  for (const [label, width, height, seats, cards, bounty] of [
    // His own game: a nine-seat hold'em Free Buy, where a bounty tag takes more of the rail.
    ["nine players, a hold'em bounty tournament on a desktop", 1440, 900, 9, 2, true],
    ['nine players, PLO5 on a desktop', 1440, 900, 9, 5, false],
    ['six players, PLO6 on a laptop', 1280, 800, 6, 6, false],
    ['nine players, PLO5 on a phone', 390, 700, 9, 5, false],
  ] as const)
    test.describe(label, () => {
      test.use({
        viewport: { width, height },
        isMobile: width < 600,
        hasTouch: width < 600,
        deviceScaleFactor: width < 600 ? SHOT_DPR : 1,
      });
      test('through a called all-in and its runout', async ({ page }) => {
        test.setTimeout(240_000);
        const engine = await openTable(page, {
          name: label,
          width,
          height,
          seats,
          art: { hero: 'wolf', opponents: ['aztec', 'wolf'] },
          ...(bounty ? { tournament: 'mtt' as const, bounties: true } : { game: { cards } }),
        });
        const clear = (what: string) =>
          expect
            .poll(async () => (await page.evaluate(buttonOverShownCards)).join('; '), {
              message: `${label}: ${what}`,
              timeout: 6_000,
              intervals: [500],
            })
            .toBe('');
        try {
          for (let dealer = 1; dealer <= seats; dealer++) {
            const showing = [((dealer + seats - 2) % seats) + 1, dealer, (dealer % seats) + 1];
            engine.freshHand(dealer);
            await expect(page.locator('.seat__bet-chips')).toHaveCount(0);
            await page.waitForTimeout(900);
            engine.street(
              Object.fromEntries(showing.map((seat) => [seat, { bet: 1_000, allIn: true }])),
              dealer
            );
            await expect(page.locator('.seat__allin-puck')).toHaveCount(3, { timeout: 15_000 });
            await page.waitForTimeout(700);
            engine.runout(showing, dealer, 'preflop', 1_000);
            await expect(page.locator('.seat__cards--opponent.seat__cards--revealed')).toHaveCount(
              showing.filter((seat) => seat !== 1).length
            );
            await page.waitForTimeout(900);
            await clear(`seat ${dealer} deals, the hands turn over`);
            for (const stage of ['flop', 'river'] as const) {
              engine.runout(showing, dealer, stage);
              await page.waitForTimeout(1_000);
              await clear(`seat ${dealer} deals, the ${stage}`);
            }
          }
        } finally {
          engine.dispose();
        }
      });
    });
});

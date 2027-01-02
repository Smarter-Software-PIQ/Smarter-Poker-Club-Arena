import { TERMS_REVISION } from '../../../../src/components/legal/legalDates';
/* Kings Club figures for the render harness (Dan's screenshot: rake 403.3814552027556). */
export const CLUB_UUID = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
export const SLUG = 'kings-club';
export const UNION_UUID = '7d0c2f4e-1b3a-4c5d-9e8f-0a1b2c3d4e5f';
const ownerId = 'owner-0001';
const now = new Date().toISOString();
const table = (i: number, status: string, seated: number) => ({
  id: `table-${status}-${i}`,
  name: `Kings ${['Main', 'High Roller', 'Turbo', 'Late Night'][i % 4]} ${i}`,
  game_type: 'cash',
  game_variant: 'nlh',
  stakes: '1/2',
  small_blind: 1,
  big_blind: 2,
  status,
  current_players: seated,
  max_players: 9,
  created_at: now,
  is_deleted: false,
});
function tournamentRow(id: string, status: string, extra: Record<string, unknown>) {
  return {
    id,
    club_id: CLUB_UUID,
    name: 'Kings Sunday Major',
    status,
    format_contract: 'mtt-v1',
    game_type: 'nlh',
    variant: 'nlh',
    starting_chips: 20000,
    buy_in_amount: 100,
    buy_in_fee: 10,
    guaranteed_prize: 5000,
    prize_pool: 1320,
    current_level: 1,
    current_players: 12,
    max_players: 180,
    min_players: 2,
    late_reg_levels: 6,
    start_time: new Date(Date.now() + 45 * 60_000).toISOString(),
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 0, duration: 10 },
      { level: 2, small_blind: 150, big_blind: 300, ante: 0, duration: 10 },
      { level: 3, small_blind: 200, big_blind: 400, ante: 50, duration: 10 },
    ],
    payout_structure: [],
    short_description: 'Deep Stack Sunday Event',
    created_at: now,
    ...extra,
  };
}
const overview = {
  generated_at: now,
  club: { id: CLUB_UUID, name: 'Kings Club', slug: SLUG },
  viewer: {
    role: 'owner',
    is_platform_staff: false,
    can_view_finance: true,
    can_control_club: true,
  },
  kpis: {
    members: 174,
    members_pending: 3,
    members_new_7d: 12,
    online_now: 61,
    seated_now: 48,
    live_tables: 14,
    running_tables: 9,
    waiting_tables: 5,
    tournaments_registering: 4,
    tournaments_running: 1,
    hands_today: 18842,
    rake_today: 403.3814552027556,
    club_bank: '6389669.96',
    member_chips: '33442.45',
  },
  counts: {
    members: 174,
    members_pending: 3,
    reports_open: 2,
    disputes_open: 1,
    disputes_aged: 0,
    blacklist_active: 6,
    blacklist_expired: 0,
    chip_requests_pending: 4,
    cashouts_pending: 3,
    credit_requests_pending: 2,
    invoices_open: 32,
    invoices_overdue: 32,
    tickets_outstanding: 9,
    anti_cheat_flags_open: 28,
  },
  alerts: [
    {
      id: 'invoices-overdue',
      severity: 'critical',
      tool: 'settlement',
      title: 'Invoices Past Due',
      count: 32,
    },
    {
      id: 'integrity-flags',
      severity: 'warning',
      tool: 'anti-cheat',
      title: 'Integrity Flags Open',
      count: 28,
    },
    {
      id: 'chip-requests',
      severity: 'warning',
      tool: 'cashier',
      title: 'Chip Requests Waiting',
      count: 4,
    },
    {
      id: 'join-requests',
      severity: 'warning',
      tool: 'players',
      title: 'Membership Requests Waiting',
      count: 3,
    },
  ],
  settlement_locked: false,
};
const player = (i: number) => ({
  user_id: `user-${i}`,
  display_name: ['AceHigh', 'RiverRat', 'NutFlush', 'SetMiner', 'Bluffer'][i % 5],
  avatar_url: null,
  is_horse: i % 2 === 0,
  hands_played: 1200 - i * 90,
  hands_attributed: 1100 - i * 90,
  hands_won: 210 - i * 9,
  total_won: 5120.4567 - i * 300,
  profit: 840.129 - i * 133.3333,
  biggest_pot_won: 612.888,
  win_rate: 17.456,
});
const daily = Array.from({ length: 7 }, (_, i) => ({
  d: new Date(Date.now() - (6 - i) * 864e5).toISOString().slice(0, 10),
  hands: 14000 + i * 731,
  rake: 280.12345 + i * 31.3333,
}));
/* Union Data (batch U1): the union rake snapshot over a week. */
const snapRow = (club: string, name: string, fee: number, hands: number) => ({
  club_id: club,
  name,
  code: null,
  avatar_url: null,
  fee,
  cash_fee: Math.round(fee * 0.7 * 100) / 100,
  mtt_fee: Math.round(fee * 0.3 * 100) / 100,
  winnings: -fee,
  hands,
  games: Math.round(hands / 60),
  can_drill: true,
});
const rakeSnapshot = {
  day_basis: 'America/Los_Angeles 00:00',
  scope: 'union',
  scope_label: 'midway union',
  club_id: null,
  union_id: UNION_UUID,
  club_count: 3,
  range: { start: '2026-11-21', end: '2026-11-27', days: 7 },
  previous_range: { start: '2026-11-14', end: '2026-11-20', days: 7 },
  summary: {
    fee: 4572.0,
    cash_fee: 3200.4,
    mtt_fee: 1371.6,
    games: 312,
    hands: 18842,
    total_winnings: -4572.0,
    mtt_winnings: 0,
    members: 585,
    active: 214,
  },
  previous: { fee: 4012.5, games: 290 },
  delta: { fee_pct: 13.9, games_pct: 7.6, fee_abs: 559.5, winnings_abs: -559.5 },
  series: [
    '2026-11-21',
    '2026-11-22',
    '2026-11-23',
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
  ].map((bucket, i) => ({
    bucket,
    fee: [512.4, 701.2, 640.0, 588.3, 690.9, 711.1, 728.1][i],
    winnings: 0,
  })),
  series_bucket: 'day',
  breakdown: [
    snapRow(CLUB_UUID, 'Kings Club', 3361.5, 13210),
    snapRow('club-aces-0002', 'Aces Club', 1210.5, 5632),
  ],
  breakdown_kind: 'club',
  breakdown_count: 2,
  breakdown_offset: 0,
  breakdown_total: 4572.0,
  commission_total: null,
  breakdown_live: true,
  applied_search: null,
  applied_sort: 'rake',
  generated_at: now,
};
/* Daily Member Rewards: the Club Arena check-in and Daily Missions lanes. */
const memberRewards = (lane: 'arena' | 'missions') => ({
  program: 'daily_v1',
  lane,
  ok: true,
  date: '2026-12-24',
  resetAt: '2099-01-01T06:00:00Z',
  day: 5,
  chapter: 1,
  slot: 5,
  eligible: true,
  claimed: false,
  receipt: null,
  choices: lane === 'arena' ? ['arena-rabbit', 'arena-react'] : [],
  owned: ['arena-bank', 'arena-cobalt', 'arena-react2'],
  history: [
    { date: '2026-12-23', day: 4, items: ['arena-react2'], diamonds: 10 },
    { date: '2026-12-22', day: 3, items: ['arena-cobalt'], diamonds: 5 },
  ],
  recognition: [],
  funded: true,
  diamonds: 0,
  remaining7: null,
  remaining30: 555,
  tasks:
    lane === 'missions'
      ? [
          {
            index: 0,
            title: 'Review A Hand',
            prompt: 'Review A Hand',
            options: [],
            kind: 'note',
            completed: true,
            source: 'daily_v1',
          },
          {
            index: 1,
            title: 'Name The Position',
            prompt: 'Who Acts First Before The Flop',
            options: ['Under The Gun', 'Button'],
            kind: 'choice',
            completed: false,
          },
          {
            index: 2,
            title: 'Count The Outs',
            prompt: 'How Many Outs Has A Flush Draw',
            options: ['Nine', 'Eight'],
            kind: 'choice',
            completed: false,
          },
        ]
      : [],
  terms: {
    version: 2,
    vip: false,
    streakDay: 5,
    ladder: [5, 5, 10, 10, 15, 15, 40],
    mission: 5,
    dailyLimit: 60,
    window7Limit: null,
    window30Limit: 600,
    remainingToday: 60,
    offer: lane === 'arena' ? 15 : 5,
    checkIn: null,
  },
  protection: {
    price: 50,
    canBuy: true,
    reason: null,
    covers: null,
    availableOn: null,
    automatic: false,
    held: false,
    willProtect: null,
    dates: [{ date: '2026-12-20', source: 'shield' }],
  },
});
/** Table Management: one table that can be closed, and opened again. */
let managedTable = { closed: false, name: 'friday night game' };
const managedGame = (id: string, more: Record<string, unknown>) => ({
  id,
  club_id: CLUB_UUID,
  sort_at: '2027-01-02T02:00:00Z',
  start_time: null,
  small_blind: 1,
  big_blind: 2,
  min_buy_in: 100,
  max_buy_in: 400,
  buy_in: 0,
  players: 0,
  max_players: 6,
  variant: 'nlh',
  contract: {
    game_id: id,
    version: 1,
    contract_hash: '5f3a91c2e0',
    published_at: '2027-01-02T02:00:00Z',
    published_by: null,
    change_reason: 'created',
    contract_locked: false,
    readiness: { state: 'ready', can_start: true },
  },
  ...more,
});

export const rpcFixtures: Record<string, unknown> = {
  fn_list_managed_games: (args: unknown) => {
    const bucket = (args as { p_bucket?: number | null })?.p_bucket ?? null;
    const items = [
      managedGame('10000000-0000-4000-8000-000000000001', {
        kind: 'table',
        name: managedTable.name,
        status: managedTable.closed ? 'closed' : 'waiting',
        bucket: managedTable.closed ? 2 : 0,
      }),
      managedGame('10000000-0000-4000-8000-000000000002', {
        kind: 'tournament',
        name: 'sunday freezeout',
        status: 'CANCELLED',
        bucket: 2,
        buy_in: 10,
        max_players: null,
        start_time: '2027-01-03T20:00:00Z',
      }),
    ].filter((game) => bucket === null || game.bucket === bucket);
    return {
      ok: true,
      items,
      counts: {
        ...{ total: 2, live: managedTable.closed ? 0 : 1, scheduled: 0 },
        ...{
          closed: managedTable.closed ? 2 : 1,
          closed_within_horizon: managedTable.closed ? 2 : 1,
        },
        closed_horizon_days: 7,
      },
      next_cursor: null,
    };
  },
  fn_execute_managed_game_command: (args: unknown) => {
    managedTable = { ...managedTable, closed: true };
    return {
      ok: true,
      command_id: (args as { p_command_id: string }).p_command_id,
      command_status: 'succeeded',
      ...{ expected_version: 1, current_version: 1, version_before: 1, version_after: 1 },
    };
  },
  fn_open_game_again: () => {
    managedTable = { ...managedTable, closed: false };
    return { ok: true, already_open: false, kind: 'table', id: 'again', name: managedTable.name };
  },
  fn_ca_new_club_progress: {
    ok: true,
    weeks_shown: 12,
    weeks: [
      {
        week: '2026-12-28',
        kind: 'standalone',
        created: 3,
        joined: 1,
        played: 1,
        second_week: 0,
        second_week_waiting: 3,
      },
      {
        week: '2026-12-21',
        kind: 'standalone',
        created: 6,
        joined: 2,
        played: 1,
        second_week: 1,
        second_week_waiting: 1,
      },
      {
        week: '2026-12-07',
        kind: 'standalone',
        created: 2,
        joined: 0,
        played: 0,
        second_week: 0,
        second_week_waiting: 0,
      },
      {
        week: '2026-10-19',
        kind: 'union',
        created: 1,
        joined: 1,
        played: 0,
        second_week: 0,
        second_week_waiting: 0,
      },
    ],
    clubs: [
      {
        id: 'new-1',
        name: 'Poker Club 5e9f70c0',
        kind: 'standalone',
        created_at: '2027-01-01T18:00:00Z',
        open: true,
        step: 1,
        waiting: true,
      },
      {
        id: 'new-2',
        name: 'River Rats',
        kind: 'standalone',
        created_at: '2026-12-30T18:00:00Z',
        open: true,
        step: 3,
        waiting: true,
      },
      {
        id: 'new-3',
        name: 'Poker Club 41aabfe0',
        kind: 'standalone',
        created_at: '2026-12-29T18:00:00Z',
        open: true,
        step: 1,
        waiting: true,
      },
      {
        id: 'new-4',
        name: 'The Thursday Night Deep Stack Society Of Lake Geneva',
        kind: 'standalone',
        created_at: '2026-12-22T18:00:00Z',
        open: true,
        step: 2,
        waiting: true,
      },
      {
        id: 'new-5',
        name: 'Poker Club 473ad000',
        kind: 'standalone',
        created_at: '2026-12-21T18:00:00Z',
        open: false,
        step: 1,
        waiting: false,
      },
      {
        id: 'new-6',
        name: 'Savage Players',
        kind: 'union',
        created_at: '2026-10-20T18:00:00Z',
        open: true,
        step: 2,
        waiting: false,
      },
    ],
  },
  /* The routed tournament page's "Not Today" control (FavoriteReminderToday):
     the REGISTERING event is starred. localStorage `harness_reminder_skipped`
     = '1' (HARNESS_STORAGE) renders today's edition as already skipped. */
  fn_my_lobby_favorites: [
    {
      kind: 'tournament',
      game_id: '7d000000-0000-4000-8000-000000000001',
      active: true,
      revision: 1,
    },
  ],
  fn_my_favorite_reminder_options: () => {
    let skipped = false;
    try {
      skipped = localStorage.getItem('harness_reminder_skipped') === '1';
    } catch {
      /* storage unavailable */
    }
    return {
      lead_minutes: 3,
      satellites: false,
      skipped: skipped ? ['7d000000-0000-4000-8000-000000000001'] : [],
    };
  },
  fn_set_my_favorite_reminder_skip: (args: unknown) => ({
    ok: true,
    skipped: (args as { p_skip?: boolean } | undefined)?.p_skip === true,
    already_reminded: false,
  }),
  /* Agent Management: who is ready to be an agent (AgentReferralCases). */
  fn_club_referral_owner_overview: {
    success: true,
    club_id: CLUB_UUID,
    club_treasury: 6396006.56,
    upcoming_monday_liability: 214.6,
    treasury_shortfall: 0,
    unverified_held_total: 38.2,
    total_paid_to_date: 0,
    pending_requests: [
      {
        id: 'request-1',
        user_id: 'referrer-1',
        username: 'ButtonClicker',
        referral_count_at_request: 9,
        requested_commission_rate: 0.4,
        status: 'pending',
        created_at: '2026-12-23T19:19:36Z',
      },
    ],
    four_plus_players: [
      {
        user_id: 'referrer-1',
        username: 'ButtonClicker',
        total: 46,
        verified: 33,
        played: 27,
        shared_device: 0,
        shared_ip: 0,
        has_pending_request: true,
      },
      {
        user_id: 'referrer-2',
        username: 'RiverRat',
        total: 10,
        verified: 6,
        played: 2,
        shared_device: 3,
        shared_ip: 4,
        has_pending_request: false,
      },
    ],
    promo_summary: {
      december_signups: 89,
      phone_verified: 67,
      free_chips_paid: 55,
      free_chips_owed: 12,
      vip_dollar_signups: 10,
    },
    upcoming_payouts: [],
  },
  /* Agent Management: signups, owed chips and new agents (AgentGrowthCases). */
  fn_club_growth_overview: {
    success: true,
    unverified_count: 22,
    unverified: ['LuckyLou', 'TurnQueen', 'BigBlindBen', 'SetMiner', 'FoldedAces', 'RiverQ'].map(
      (username, i) => ({
        user_id: `unverified-${i}`,
        username,
        joined_at: now,
        phone_verified: i % 3 === 1,
        email_verified: i % 3 === 2,
        invited_by: i % 2 === 0 ? 'ButtonClicker' : null,
      })
    ),
    owed: ['PocketRockets', 'CheckRaise'].map((username, i) => ({
      user_id: `owed-${i}`,
      username,
      owed_since: '2026-12-23T18:00:00Z',
    })),
    funnel: { signed_up: 89, verified: 67, paid: 55, played: 41, came_back: 19 },
    new_agents: [
      {
        user_id: 'agent-new-1',
        username: 'StackBuilder',
        approved_at: '2026-12-24T12:00:00Z',
        commission_rate: 0.35,
        can_undo: true,
        players: 24,
        active_players: 11,
        rake: 182.4,
        new_signups: 3,
      },
    ],
  },
  /* Promotions: the owner's view of the first deposit bonus and its tools. */
  fn_club_promo_deposit_requests: {
    allowed: true,
    scope: 'club',
    waiting: 2,
    requests: [
      {
        id: 'q1',
        player: 'RiverRat',
        player_number: 1042,
        title: 'First Deposit Bonus',
        kind: 'deposit_match',
        asked_at: '2026-12-24T18:00:00Z',
        last_asked_at: '2026-12-24T20:00:00Z',
        times: 2,
        status: 'waiting',
      },
      {
        id: 'q2',
        player: 'AceHigh',
        player_number: 877,
        title: 'First Deposit Bonus',
        kind: 'deposit_match',
        asked_at: '2026-12-23T18:00:00Z',
        last_asked_at: '2026-12-23T18:00:00Z',
        times: 1,
        status: 'waiting',
      },
      {
        id: 'q3',
        player: 'NutFlush',
        player_number: 512,
        title: 'First Deposit Bonus',
        kind: 'deposit_match',
        asked_at: '2026-12-22T18:00:00Z',
        last_asked_at: '2026-12-22T18:00:00Z',
        times: 1,
        status: 'claimed',
      },
    ],
  },
  fn_club_promo_results: {
    allowed: true,
    campaigns: [
      {
        id: 'dep',
        title: 'First Deposit Bonus',
        kind: 'deposit_match',
        status: 'live',
        audience: 'all',
        holdout_percent: 10,
        shown: 172,
        opened: 64,
        started: 21,
        claimed: 9,
        claims: 9,
        chips_paid: 212.5,
        depositors: 14,
        first_deposits: 14,
        chips_deposited: 1480,
        held_out: { players: 19, depositors: 1, first_deposits: 1, chips_deposited: 20 },
      },
    ],
  },
  fn_club_promo_recent_payouts: {
    payouts: [
      { amount: 25, title: 'First Deposit Bonus', paid_at: '2026-12-24T19:00:00Z' },
      { amount: 5, title: 'Midnight Drop', paid_at: '2026-12-24T06:10:00Z' },
      { amount: 12.5, title: 'First Deposit Bonus', paid_at: '2026-12-23T21:00:00Z' },
    ],
  },
  fn_club_promo_ready: {
    verify_phone: false,
    verify_email: false,
    welcome_spin: true,
    bonus_spin: false,
    bankroll_challenge: true,
    referral: {
      offered: true,
      amount: 10,
      play_through: 4,
      monthly_limit: 20,
      paid_this_month: 2,
      claim: null,
      friends: [],
    },
    campaigns: [
      {
        id: 'dep',
        kind: 'deposit_match',
        title: 'First Deposit Bonus',
        blurb: '25% More Chips On Your First Deposit',
        banner: 'first-deposit',
        icon: 'first-deposit',
        cadence: 'once',
        match_percent: 25,
        max_bonus: 250,
        play_through: 4,
        state: 'blocked',
        reason: 'staff',
      },
    ],
    failed: [],
  },
  fn_club_promo_deposit_host: {
    allowed: true,
    scope: 'club',
    title: 'First Deposit Bonus',
    match_percent: 25,
    ceiling: 250,
    enabled: true,
    phone: '+13125550199',
    max_bonus: 250,
    club_on: true,
  },
  fn_club_promo_engine: {
    allowed: true,
    funds: { union: 101498, club: 0 },
    campaigns: [],
    reviews: [],
    saved: [],
  },
  fn_ca_promo_referral_owner: {
    allowed: true,
    enabled: true,
    amount: 10,
    weekly_budget: 1000,
    inviter_monthly_limit: 20,
    wallet: 101498,
    paid_this_week: 370,
    referrals_paid: 37,
    chips_paid: 370,
    offers: [
      { offer: 'page', players: 163, taps: 538 },
      { offer: 'welcome_spin', players: 47, taps: 47 },
    ],
  },
  fn_bankroll_challenge_my_status: {
    signed_in: true,
    enrolled: true,
    status: 'active',
    wallet_balance: 184.5,
    on_table: 40,
    target_amount: 1000,
  },
  fn_bbj_pool_for_club: [{ pool_id: 'pool-1', main_balance: 12755.25 }],
  fn_user_rank_period: [{ found: true, rank: 12, total: 1840, value: 52.4 }],
  sp_daily_rewards_v1: (args: { p_lane: 'arena' | 'missions' }) => memberRewards(args.p_lane),
  /* The player's own profile (Profile page, batch P5). */
  get_my_full_profile: [
    {
      id: ownerId,
      club_arena_tos_accepted_at: '2026-11-20T00:00:00Z',
      club_arena_tos_revision: TERMS_REVISION,
      username: 'KingDan',
      alias: 'KingDan',
      display_name: 'Dan',
      display_name_preference: 'alias',
      use_real_name: false,
      player_number: 1001,
      avatar_url: '',
      arena_avatar_url: '/avatars/table/free_samurai@2x.webp',
      use_avatar_as_profile_pic: false,
      created_at: '2025-10-01T00:00:00Z',
      diamonds: 1234,
      is_vip: true,
      vip_tier: 'lifetime',
      vip_expires_at: null,
      login_streak: 6,
      bio: 'River Rat Since 2019',
      player_tags: ['Grinder', 'Bluffer'],
      club_arena_tos_accepted_at: '2026-12-24T00:00:00Z',
      club_arena_tos_revision: TERMS_REVISION,
    },
  ],
  ca_club_operations_overview: overview,
  ca_club_dashboard_stats: {
    total_members: 174,
    online_now: 61,
    active_tables: 14,
    total_tables: 220,
    hands_today: 18842,
    rake_today: 403.3814552027556,
    new_this_week: 12,
    hands_week: 112402,
    rake_week: 2711.0987654,
    seated_now: 48,
    daily_series: daily,
  },
  ca_club_tables: {
    live: [table(1, 'running', 9), table(2, 'running', 6), table(3, 'waiting', 0)],
    recent: [table(4, 'closed', 0)],
    live_count: 14,
    live_truncated: false,
    total_count: 220,
    seated_people: 48,
    seat_rows: 96,
  },
  ca_club_top_players: [1, 2, 3, 4].map(player),
  ca_club_revenue: {
    range_days: 7,
    totals: {
      hands: 112402,
      rake: 2711.0987654,
      bbj: 0,
      pot_total: 1,
      avg_pot: 41.56789,
      rake_per_hand: 0.024119,
    },
    insurance: { contracts: 0, premiums: 0, payouts: 0, net: 0, bank: 'club' },
    daily,
    by_table: [],
  },
  ca_club_tournaments: { live: [], recent: [] },
  ca_club_members: [],
  /* Player Management, every live card state at once (2026-12-31): a
     tournament seat; cash seats up, stuck, just sat and sitting out; a member
     on two cash tables; members watching a table, on a page with a detail,
     idle and at the Cashier with an empty wallet; and two who left, one with
     a last page stored. The summary makes the viewer the owner. */
  ca_club_members_summary: {
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: true,
      can_export: true,
      can_manage_members: true,
      can_view_notes: true,
    },
    counts: { total: 174, online: 9, seated: 5, agents: 12, admins: 2 },
    data_version: 'harness',
    page_size: 80,
  },
  ca_club_members_page: {
    items: (
      [
        ['m-1', 'bigJohnM', 'player', 'ChrisMorgan21', '1041996', '109.14', true, true, 0],
        ['m-2', 'Brian358', 'player', 'KingFish', '1037617', '0.40', true, true, 0],
        ['m-7', 'RiverRita', 'player', 'ChrisMorgan21', '1040112', '12.00', true, true, 0],
        ['m-8', 'TiltProof', 'player', 'KingFish', '1042207', '250.00', true, true, 0],
        ['m-9', 'ChrisMorgan21', 'agent', 'KingFish', '1030045', '1840.75', true, true, 0],
        ['m-4', 'KingFish', 'owner', null, '1', '4846.18', false, true, 0],
        ['m-3', 'JoeMama', 'player', 'KingFish', '1038669', '30.50', false, true, 0],
        ['m-5', 'jddev81', 'player', 'ChrisMorgan21', '1041980', '27.06', false, true, 0],
        ['m-10', 'AcesAnna', 'player', 'ChrisMorgan21', '1043310', '0.00', false, true, 0],
        ['m-12', 'OldTabOtto', 'player', 'KingFish', '1036120', '18.75', false, true, 0],
        ['m-6', 'iwishudcall', 'player', 'KingFish', '1044834', '0.00', false, false, 5],
        ['m-11', 'NitNate', 'player', 'KingFish', '1039004', '64.20', false, false, 190],
      ] as const
    ).map(
      ([user_id, alias, role, upline_name, player_number, wallet, is_seated, is_online, ago]) => ({
        user_id,
        alias,
        username: String(alias).toLowerCase(),
        role,
        upline_name,
        player_number,
        player_wallet: Number(wallet),
        player_wallet_text: wallet,
        can_view_financials: true,
        can_view_notes: false,
        downline_total: role === 'agent' ? 14 : role === 'owner' ? 173 : 0,
        total_fees: null,
        is_seated,
        is_online,
        last_login: new Date(Date.now() - (ago || 1) * 60_000).toISOString(),
        joined_at: '2026-11-01T00:00:00Z',
      })
    ),
    next_cursor: null,
    has_more: false,
    filtered_total: 12,
  },
  /* The Agent Desk's player list: the same members as Player Management, so
     its cards show the same table and location strips. */
  fn_club_cashier_members_page_v3: (
    [
      ['m-2', 'Brian358', 'player', 1037617, 0.4],
      ['m-7', 'RiverRita', 'player', 1040112, 12],
      ['m-8', 'TiltProof', 'player', 1042207, 250],
      ['m-9', 'ChrisMorgan21', 'agent', 1030045, 1840.75],
      ['m-4', 'KingFish', 'owner', 1, 4846.18],
      ['m-3', 'JoeMama', 'player', 1038669, 30.5],
      ['m-5', 'jddev81', 'player', 1041980, 27.06],
      ['m-10', 'AcesAnna', 'player', 1043310, 0],
      ['m-12', 'OldTabOtto', 'player', 1036120, 18.75],
      ['m-6', 'iwishudcall', 'player', 1044834, 0],
    ] as const
  ).map(([user_id, name, role, player_number, chip_balance], index) => ({
    user_id,
    name,
    username: name.toLowerCase(),
    avatar_url: null,
    role,
    role_rank: role === 'owner' ? 0 : 6,
    depth: role === 'owner' ? 0 : 1,
    player_number,
    chip_balance,
    chip_balance_text: chip_balance.toFixed(2),
    agent_balance: 0,
    sort_index: index,
  })),
  /* Club Settings, Show Where Members Are (owner switch). */
  fn_ca_club_show_locations: true,
  fn_club_private_details: (args: unknown) =>
    ((args as { p_club_ids?: string[] }).p_club_ids ?? []).map((club_id) => ({
      club_id,
      lobby_message: 'Welcome To Kings Club.',
      settings: {},
      updated_at: '2027-01-01T18:00:00Z',
    })),
  fn_club_horses_state: {
    success: true,
    available: true,
    refusal: null,
    enabled: true,
    max_horses: 3,
    max_chips: 1000,
    stopped_reason: null,
    playing: 2,
    chips_out: 400,
    at_risk: 460,
    result: -60,
    bank: 124940,
    waiting_for: null,
    lost_7_days: 60,
    limit_days: 7,
    owner_max_chips: 1000,
    may_raise: true,
  },
  fn_ca_set_club_show_locations: (args: unknown) => ({
    ok: true,
    show_locations: (args as { p_on?: boolean } | undefined)?.p_on === true,
  }),
  /* Club Settings, Member Attention Alerts (owner switch, off by default). */
  fn_ca_club_attention_alerts: { ok: true, enabled: false, stuck_threshold: 100 },
  fn_ca_set_club_attention_alerts: (args: unknown) => {
    const sent = (args ?? {}) as { p_enabled?: boolean; p_threshold?: number };
    return { ok: true, enabled: sent.p_enabled === true, stuck_threshold: sent.p_threshold ?? 100 };
  },
  /* The roster cards' period figures (Today and This Week W/L, Fees). */
  ca_club_members_period_summary: (args: unknown) => {
    const { p_user_ids = [], p_period = 'week' } = (args ?? {}) as {
      p_user_ids?: string[];
      p_period?: string;
    };
    const week: Record<string, [number, number]> = {
      'm-1': [-42.5, 6.1],
      'm-2': [88.25, 11.4],
      'm-7': [-611.9, 24.75],
      'm-8': [0, 0],
      'm-9': [240.6, 31.05],
      'm-4': [12, 1.2],
      'm-3': [-18.4, 2.35],
      'm-5': [64.1, 4.8],
      'm-10': [-250, 9.6],
      'm-6': [-75.5, 3.3],
      'm-11': [31.2, 2.1],
    };
    const scale =
      p_period === 'today' ? 0.4 : p_period === 'month' ? 3 : p_period === 'overall' ? 9 : 1;
    return p_user_ids.map((user_id) => {
      const [net, fees] = (week[user_id] ?? [0, 0]).map((v) => Math.round(v * scale * 100) / 100);
      return {
        user_id,
        net,
        net_text: net.toFixed(2),
        hands: 120,
        fees,
        fees_text: fees.toFixed(2),
        downline_fees: 0,
        downline_fees_text: '0.00',
        as_of: new Date().toISOString(),
      };
    });
  },
  /* Player Management's one live answer (migration 20261231232220): seats
     with a cash seat's own figures, and where the members are. The page reads
     this and nothing else for its cards; the three older doors below stay for
     a build that still calls them. */
  ca_club_roster_live: {
    seats: [
      {
        user_id: 'm-1',
        table_id: 't-1',
        tournament_id: 'ev-1',
        name: 'Midday Free Buy (NLH) - Table 1',
        stakes: '200/400',
        is_tournament: true,
        alias: 'bigJohnM',
        username: 'bigjohnm',
        avatar_url: null,
        joined_at: '2026-12-31T18:00:00Z',
        stack: null,
        buy_in_total: null,
        seated_at: null,
        big_blind: null,
        is_sitting_out: null,
        hands_played: null,
      },
      ...(
        [
          // user, table, name, stakes, stack, in for, minutes seated, big blind, sitting out, hands
          ['m-2', 't-2', 'PLO Madness', '0.50/1', 434.5, 400, 72, 1, false, 118],
          ['m-7', 't-3', 'NLH Classic', '1/2', 126.4, 400, 141, 2, false, 203],
          ['m-8', 't-2', 'PLO Madness', '0.50/1', 100, 100, 1, 1, true, 0],
          ['m-9', 't-3', 'NLH Classic', '1/2', 512.25, 400, 95, 2, false, 164],
          ['m-9', 't-4', 'PLO5 Action', '2/5', 918.5, 1000, 38, 5, false, 57],
        ] as const
      ).map(([user_id, table_id, name, stakes, stack, buyIn, minutes, bigBlind, out, hands]) => ({
        user_id,
        table_id,
        tournament_id: null,
        name,
        stakes,
        is_tournament: false,
        alias: user_id,
        username: user_id,
        avatar_url: null,
        joined_at: new Date(Date.now() - minutes * 60_000).toISOString(),
        stack,
        buy_in_total: buyIn,
        seated_at: new Date(Date.now() - minutes * 60_000).toISOString(),
        big_blind: bigBlind,
        is_sitting_out: out,
        hands_played: hands,
      })),
    ],
    locations: (
      [
        // user, area, page, detail, table, table name, stakes, idle seconds, online, seconds ago
        [
          'm-4',
          'Club Arena',
          'Watching A Table',
          null,
          't-2',
          'PLO Madness',
          '0.50/1',
          0,
          true,
          45,
        ],
        ['m-3', 'World Hub', 'Trivia', '1v1 Match', null, null, null, 0, true, 20],
        ['m-5', 'Club Arena', 'Tournament Lobby', null, null, null, null, 260, true, 30],
        ['m-10', 'Club Arena', 'Cashier', null, null, null, null, 0, true, 15],
        ['m-6', 'Club Arena', 'Cashier', null, null, null, null, 0, false, 300],
      ] as const
    ).map(
      ([user_id, area, page, detail, table_id, table_name, table_stakes, idle, online, ago]) => ({
        user_id,
        area,
        page,
        detail,
        table_id,
        table_name,
        table_stakes,
        idle_seconds: idle,
        online,
        seen_at: new Date(Date.now() - ago * 1000).toISOString(),
      })
    ),
    show_locations: true,
  },
  /* Activity Trail (ca_member_location_trail): where one member has been in
     the last 24 hours, newest first; `seconds` is null on the newest row.
     m-6 left before any page was kept, so their dialog shows the empty state. */
  ca_member_location_trail: (args: unknown) => {
    const { p_user_id } = (args ?? {}) as { p_user_id?: string };
    if (p_user_id === 'm-6') return { show_locations: true, rows: [] };
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    return {
      show_locations: true,
      rows: (
        [
          // area, page, detail, table, table name, minutes ago, seconds stayed
          ['World Hub', 'Trivia', '1v1 Match', null, null, 1, null],
          ['Club Arena', 'Lobby', null, null, null, 6, 300],
          ['Club Arena', 'Watching A Table', null, 't-2', 'PLO Madness', 19, 780],
          ['Club Arena', 'Cashier', null, null, null, 21, 95],
          ['Club Arena', 'Tournament Lobby', 'Nightly 35K', null, null, 64, 2580],
          ['Club Arena', 'Player Stats', null, null, null, 69, 40],
          ['World Hub', 'Video Library', null, null, null, 171, 6120],
          ['Club Arena', 'Promotions', null, null, null, 1310, 410],
        ] as const
      ).map(([area, page, detail, table_id, table_name, ago, seconds]) => ({
        area,
        page,
        detail,
        table_id,
        table_name,
        at: minutesAgo(ago),
        seconds,
      })),
    };
  },
  /* Club Data (route data): the viewer reads the whole club, with three
     games in the window. */
  fn_ca_club_data_scope: 'club',
  ca_club_data_screen: (args: unknown) => {
    const { p_start = '2026-12-31', p_end = '2026-12-31' } = (args ?? {}) as {
      p_start?: string;
      p_end?: string;
    };
    return {
      range: { start: p_start, end: p_end, days: 1 },
      scope: 'club',
      club_name: 'Kings Club',
      reporting_scope: 'club',
      summary: { games: 3, total_winnings: -412.35, mtt_winnings: 180, fee: 96.4, players: 41 },
      rows: (
        [
          ['CASH', 't-2', 'PLO Madness', 'PLO', '0.50/1', 41.2, -188.1, 14],
          ['CASH', 't-3', 'NLH Classic', 'NLH', '1/2', 33.7, -404.25, 11],
          ['MTT', 'ev-1', 'Midday Free Buy', 'NLH', null, 21.5, 180, 180],
        ] as const
      ).map(([kind, id, name, variant, blinds, fee, winnings, players]) => ({
        kind,
        id,
        name,
        variant,
        blinds,
        started_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        activity_at: new Date(Date.now() - 600_000).toISOString(),
        status: 'running',
        fee,
        winnings,
        players,
        live: kind === 'CASH',
      })),
      generated_at: new Date().toISOString(),
    };
  },
  /* Where Sessions End (ca_club_dropoff_report): the pages members were on
     when their session ended; `share` is ended_here / sessions. */
  ca_club_dropoff_report: (args: unknown) => {
    const pages = (
      [
        ['Club Arena', 'Lobby', 412, 66],
        ['Club Arena', 'Cashier', 118, 41],
        ['Club Arena', 'Tournament Lobby', 302, 28],
        ['World Hub', 'Trivia', 141, 24],
        ['Club Arena', 'Promotions', 96, 21],
        ['Club Arena', 'Player Stats', 87, 13],
        ['World Hub', 'Video Library', 63, 9],
        ['Club Arena', 'Leaderboard', 71, 7],
        ['Club Arena', 'Rewards', 34, 4],
        ['Club Arena', 'Hand History', 27, 3],
      ] as const
    ).map(([area, page, visits, ended_here]) => ({ area, page, visits, ended_here }));
    const sessions = pages.reduce((sum, page) => sum + page.ended_here, 0);
    return {
      show_locations: true,
      days: (args as { p_days?: number } | undefined)?.p_days ?? 1,
      history_hours: 720,
      since: '2027-01-01T16:00:00+00:00',
      sessions,
      pages: pages.map((page) => ({
        ...page,
        share: Math.round((page.ended_here / sessions) * 1000) / 1000,
      })),
    };
  },
  /* The field of the one tournament seat above (Avg Stack, Players Left). */
  fn_tournament_hud_summary: (args: unknown) =>
    (args as { p_tournament_id?: string } | undefined)?.p_tournament_id === 'ev-1'
      ? {
          active_count: 64,
          total_count: 180,
          avg_stack: 56250,
          largest_stack: 212400,
          smallest_stack: 8100,
          add_ons_taken: 0,
          top_players: [],
          hero: null,
        }
      : null,
  ca_club_live_seats: [
    {
      user_id: 'm-1',
      table_id: 't-1',
      tournament_id: 'ev-1',
      name: 'Midday Free Buy (NLH) - Table 1',
      stakes: '200/400',
      is_tournament: true,
      alias: 'bigJohnM',
      username: 'bigjohnm',
      avatar_url: null,
      joined_at: '2026-12-31T18:00:00Z',
    },
    {
      user_id: 'm-2',
      table_id: 't-2',
      tournament_id: null,
      name: 'PLO Madness',
      stakes: '0.50/1',
      is_tournament: false,
      alias: 'Brian358',
      username: 'brian358',
      avatar_url: null,
      joined_at: '2026-12-31T18:02:56Z',
    },
  ],
  ca_club_live_cash_seats: [
    {
      user_id: 'm-2',
      table_id: 't-2',
      stack: 263.19,
      buy_in_total: 400,
      seated_at: new Date(Date.now() - 72 * 60_000).toISOString(),
    },
  ],
  ca_club_online_locations: [
    { user_id: 'm-3', area: 'World Hub', page: 'Trivia' },
    { user_id: 'm-4', area: 'Club Arena', page: 'Player Management' },
    { user_id: 'm-5', area: 'Club Arena', page: 'Tournament Lobby' },
  ],
  fn_profile_presence: [
    // m-12 is online from a tab that has never said a page (Page Not Reported Yet).
    ...['m-3', 'm-4', 'm-5', 'm-10', 'm-12'].map((user_id) => ({ user_id, is_online: true })),
    ...['m-6', 'm-11'].map((user_id) => ({ user_id, is_online: false })),
  ],
  /* The Settlement Center's retained ledger (contract ca_club_chip_ledger.v2). */
  ca_club_chip_ledger: {
    contract: 'ca_club_chip_ledger.v2',
    contract_version: 2,
    club_id: CLUB_UUID,
    requested_limit: 25,
    requested_before: null,
    requested_include_hand_rows: false,
    hand_rows_included: false,
    rows: [
      ['transfer', 'club_treasury', 'player_wallet', 'Lucky Seven', 1250.75, 'Weekly Top Up'],
      ['rake', 'table_stack', 'club_bank', null, 403.3814552027556, null],
      ['cash_out', 'player_wallet', 'club_treasury', null, 88.5, 'Cash Out To Agent'],
      ['rakeback', 'club_bank', 'player_wallet', 'Queen Of Hearts Long Name Player', 12.25, null],
    ].map(([category, from, to, toLabel, amount, description], i) => ({
      id: `ledger-${i + 1}`,
      performed_by: 'a1000000-0000-4000-8000-000000000001',
      from_type: from,
      from_entity_id: null,
      from_label: null,
      to_type: to,
      to_entity_id: null,
      to_label: toLabel,
      amount,
      category,
      description,
      created_at: new Date(Date.now() - (i + 1) * 3600e3).toISOString(),
      club_id: CLUB_UUID,
      union_id: null,
    })),
  },
  fn_game_creation_access: { allowed: true, reason: 'ok', union_id: null },
  /* Cashier Statements (route cashier/statements): one receipt and one movement. */
  fn_cashier_statement_page: {
    authorized: true,
    scope: 'downline',
    viewer: ownerId,
    range: { from: '2026-11-21T08:00:00Z', to: '2026-11-28T08:00:00Z' },
    filters: {},
    rows: [
      {
        source: 'receipt',
        id: 'bbbbbbbb-0001-4000-8000-000000000001',
        at: '2026-11-27T11:56:00Z',
        kind: 'agent_wallet_send',
        wallet: 'agent',
        direction: 'out',
        amount: '2500.00',
        from: { type: 'agent_wallet', id: ownerId, label: 'kingdan' },
        to: { type: 'player_wallet', id: 'member-02', label: 'river rat' },
        counterparty: 'river rat',
        notes: 'cashier send out',
        state: 'reversible',
        reference: { id: 'bbbbbbbb-0001-4000-8000-000000000001', source: 'receipt' },
        balance_after: null,
      },
      {
        source: 'movement',
        id: 'cccccccc-0002-4000-8000-000000000002',
        at: '2026-11-27T09:00:00Z',
        kind: 'tournament_prize',
        wallet: 'player',
        direction: 'in',
        amount: '1234567.89',
        from: { type: 'prize_liability', id: null, label: null },
        to: { type: 'player_wallet', id: ownerId, label: 'kingdan' },
        counterparty: null,
        notes: null,
        state: 'posted',
        reference: { id: 'cccccccc-0002-4000-8000-000000000002', source: 'movement' },
        balance_after: '510000.58',
      },
    ],
    next_cursor: null,
    generated_at: now,
  },
  fn_cashier_statement_totals: {
    authorized: true,
    scope: 'downline',
    range: { from: '2026-11-21T08:00:00Z', to: '2026-11-28T08:00:00Z' },
    filters: {},
    totals: { in: '1234567.89', out: '2500.00', managed: '0.00', count: 1432 },
    generated_at: now,
  },
  /* The Union pages (batch U1): Midway Union and its statement board. */
  // Staff two-factor readiness for the owner (2026-12-11, counts only).
  fn_ca_club_staff_second_factor_readiness: {
    staff_total: 3,
    staff_enrolled: 2,
    ready: false,
    enforce: false,
  },
  fn_is_union_operator: true,
  /* The dashboard's member panel (2027-01-02): staff remove a player and bring him back. */
  fn_remove_settled_club_member: (a: { p_user_id: string }) => standing(a.p_user_id, 'departed'),
  fn_bring_back_club_member: (a: { p_user_id: string }) => standing(a.p_user_id, 'active'),
  ca_can_oversee_union: true,
  fn_union_online_count: 87,
  fn_can_i_create_a_union: true,
  fn_can_i_operate_the_union_network: true,
  fn_union_eco_settings: { eco_terms_effective_from: '2026-11-16' },
  fn_batch_club_member_counts: [
    { club_id: CLUB_UUID, member_count: 174 },
    { club_id: 'club-aces-0002', member_count: 410 },
    { club_id: 'club-river-003', member_count: 1 },
  ],
  ca_rake_snapshot_v2: rakeSnapshot,
  ca_rake_snapshot_pacific_v2: rakeSnapshot,
  ca_union_statement_board: {
    union_id: UNION_UUID,
    period_start: '2026-11-16',
    period_end: '2026-11-22',
    clubs: [
      {
        club_id: CLUB_UUID,
        club_name: 'Kings Club',
        invoice_id: 'inv-kings-0001',
        status: 'paid',
        snapshot_complete: true,
        amount: '403.38',
        paid_total: '403.38',
        rake_generated: '3361.50',
        union_fee_kept: '403.38',
        rakeback_due: '2958.12',
        due_at: null,
        outstanding: '0.00',
      },
      {
        club_id: 'club-aces-0002',
        club_name: 'Aces Club',
        invoice_id: 'inv-aces-0002',
        status: 'pending',
        snapshot_complete: true,
        amount: '145.26',
        paid_total: '0.00',
        rake_generated: '1210.50',
        union_fee_kept: '145.26',
        rakeback_due: '1065.24',
        due_at: '2026-11-30T00:00:00Z',
        outstanding: '145.26',
      },
      { club_id: 'club-river-003', club_name: 'River Club', status: 'missing' },
    ],
  },
  fn_poker_arena_context: {
    arena: { id: CLUB_UUID, asset: 'chips', is_platform: false, union_id: null },
    member: true,
    role: 'owner',
  },
};
export const fixtures = {
  ownerId,
  tables: {
    clubs: [
      {
        id: CLUB_UUID,
        slug: SLUG,
        name: 'Kings Club',
        owner_id: ownerId,
        level: 3,
        lobby_message: 'Welcome To Kings Club',
        is_public: true,
        requires_approval: true,
        avatar_url: null,
        description: 'Home Of The Nightly Kings Turbo',
        invite_code: 'KINGS1',
        created_at: '2026-01-04T00:00:00Z',
      },
    ],
    club_members: [
      {
        role: 'owner',
        status: 'active',
        user_id: ownerId,
        club_id: CLUB_UUID,
        chip_balance: 33442.45,
        clubs: { name: 'Kings Club' },
      },
      {
        role: 'member',
        status: 'active',
        user_id: 'member-05',
        club_id: CLUB_UUID,
        chip_balance: 1850,
        clubs: { name: 'Kings Club' },
      },
      {
        role: 'member',
        status: 'active',
        user_id: 'member-06',
        club_id: CLUB_UUID,
        chip_balance: 0,
        clubs: { name: 'Kings Club' },
      },
    ],
    ca_listed_profiles: [
      { id: 'member-05', username: 'RiverRat', avatar_url: null },
      { id: 'member-06', username: 'ButtonClicker', avatar_url: null },
    ],
    /* Club Settings, Last Changes (2027-01-02): a name and a rake saved a while ago. */
    audit_trail: [
      {
        id: 'audit-save-2',
        created_at: now,
        before_state: { name: 'Kings Club Texas', requires_approval: false },
        after_state: { name: 'Kings Club', requires_approval: true },
      },
      {
        id: 'audit-save-1',
        created_at: '2026-12-30T18:05:00Z',
        before_state: { description: 'The Home Of Every Nightly Turbo In Texas' },
        after_state: { description: 'Home Of The Nightly Kings Turbo' },
      },
    ],
    /* The Union pages (batch U1): one union of three clubs. */
    unions: [
      {
        id: UNION_UUID,
        slug: 'midway-union',
        name: 'Midway Union',
        description: 'Every Midway Club Under One Network.',
        owner_id: ownerId,
        avatar_url: null,
        is_public: true,
        member_count: 585,
        club_count: 3,
        total_rake: 0,
        level: 7,
        player_level: 7,
        hierarchy_level: 3,
        total_players: 585,
        hierarchy_units: 3,
        hierarchy_units_rounded_up: 3,
        player_threshold_current: 500,
        player_threshold_next: 1000,
        hierarchy_threshold_current: 3,
        hierarchy_threshold_next: 4,
        settings: {
          revenue_share_percent: 12,
          shared_player_pool: true,
          cross_club_tournaments: true,
          eco_cash_enabled: true,
          eco_cash_rate: 0.1,
        },
        created_at: '2026-01-04T00:00:00Z',
        updated_at: '2026-11-20T00:00:00Z',
      },
    ],
    union_clubs: [
      ['uc-1', CLUB_UUID, 'Kings Club', ownerId],
      ['uc-2', 'club-aces-0002', 'Aces Club', 'owner-0002'],
      ['uc-3', 'club-river-003', 'River Club', 'owner-0003'],
    ].map(([id, club, name, owner]) => ({
      id,
      union_id: UNION_UUID,
      club_id: club,
      joined_at: '2026-02-01T00:00:00Z',
      clubs: { id: club, name, owner_id: owner },
    })),
    /* The routed tournament page (/tournaments/:id), one row per state it
       shows. The stub honours .eq() on these tables so each id reads its own
       row and t-none reads nothing (Tournament Not Found). */
    tournaments: [
      /* The event the seated roster card (m-1) is playing: its format and
         paid places, so the card's Players Paid cell renders offline. */
      tournamentRow('ev-1', 'RUNNING', {
        name: 'Midday Free Buy (NLH)',
        current_players: 64,
        prize_pool: 1800,
        prize_pool_finalized: true,
        payout_structure: Array.from({ length: 27 }, (_, i) => ({
          place: i + 1,
          percent: 1,
          percentage: 1,
        })),
      }),
      tournamentRow('7d000000-0000-4000-8000-000000000001', 'REGISTERING', {}),
      tournamentRow('7d000000-0000-4000-8000-000000000002', 'LATE_REG', {
        late_reg_levels: null,
        late_reg_mins: 30,
        started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        current_players: 48,
        prize_pool: 5280,
      }),
      tournamentRow('7d000000-0000-4000-8000-000000000003', 'COMPLETED', {
        started_at: new Date(Date.now() - 300 * 60_000).toISOString(),
        ended_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        current_players: 64,
        prize_pool: 7040,
      }),
      {
        id: 'mtt-union-1',
        name: 'Midway Sunday Major',
        status: 'REGISTERING',
        buy_in_amount: 100,
        buy_in_fee: 10,
        current_players: 42,
        max_players: 200,
        start_time: '2026-11-30T19:00:00Z',
        union_id: UNION_UUID,
        clubs: { name: 'Kings Club' },
      },
    ],
    tournament_players_public: [
      {
        id: 'entry-m-1',
        tournament_id: 'ev-1',
        user_id: 'm-1',
        username: 'bigjohnm',
        status: 'playing',
        chips: 48200,
        table_id: 't-1',
      },
      {
        id: 'entry-owner-1',
        tournament_id: '7d000000-0000-4000-8000-000000000001',
        user_id: ownerId,
        username: 'KingDan',
        status: 'registered',
        chips: 20000,
        table_id: null,
      },
    ],
    /* Settings: the jackpot Announcements (BBJThresholdPanel). */
    bbj_notify_thresholds: [
      { id: 'bbjt-1', amount: 10000, label: 'weekend push', enabled: true },
      { id: 'bbjt-2', amount: 25000.5, label: null, enabled: false },
    ],
    /* Table Bomb Settings (route tables/<id>/bomb-settings) reads one row. */
    tables: [
      {
        id: 'table-kings-main-1',
        name: 'Kings Main 1',
        club_id: CLUB_UUID,
        small_blind: 1,
        big_blind: 2,
        current_players: 6,
        max_players: 9,
        status: 'running',
        game_variant: 'NLH',
        bomb_pot_enabled: true,
        bomb_pot_trigger_mode: 'every_n_hands',
        bomb_pot_frequency: 10,
        bomb_pot_interval_seconds: 1800,
        bomb_pot_board_count: 2,
        bomb_pot_min_players: 3,
        bomb_pot_ante_multiplier: 2,
        bomb_pot_ante_fixed: 0,
        bomb_pot_variant: null,
        bomb_pot_button_policy: 'regular',
        bomb_pot_announce_seconds: 0,
      },
    ],
    /* Player Offers: one leaderboard promotion and its standings. */
    promotions: [
      {
        id: 'promo-1',
        club_id: CLUB_UUID,
        title: 'Weekly Grind Leaderboard',
        description: 'Most Hands Played This Week',
        type: 'leaderboard',
        start_date: '2026-11-01T00:00:00Z',
        end_date: '2027-01-01T00:00:00Z',
        prize_pool: 500,
        status: 'active',
        created_at: '2026-11-01T00:00:00Z',
      },
    ],
    promotion_leaderboards: [1, 2, 3].map((rank) => ({
      rank,
      score: [19255.12, 9000, 50.5][rank - 1],
      prize: [250, 100, 0][rank - 1],
      profiles: {
        id: `member-0${rank}`,
        display_name: ['AceHigh', 'RiverRat', 'NutFlush'][rank - 1],
        username: ['AceHigh', 'RiverRat', 'NutFlush'][rank - 1],
        avatar_url: null,
      },
    })),
    /* Agent Dashboard: the Performance Score (AgentScoreCard) reads. */
    agents: [
      {
        id: 'agent-1',
        user_id: ownerId,
        club_id: CLUB_UUID,
        /* Credit Admin (route /credit-admin): the credit columns it reads. */
        agent_wallet_balance: '1250.75',
        credit_limit: '5000.00',
        status: 'active',
        /* The Agent Portal (route /agent-portal, batch A2) reads these too. */
        promo_wallet_balance: '40.00',
        is_prepaid: false,
      },
      {
        id: 'agent-2',
        user_id: 'member-02',
        club_id: CLUB_UUID,
        agent_wallet_balance: '-0.50',
        credit_limit: '1234567.89',
        status: 'suspended',
      },
      {
        id: 'agent-3',
        user_id: 'member-03',
        club_id: CLUB_UUID,
        agent_wallet_balance: '403.38',
        credit_limit: '500.00',
        status: 'active',
      },
    ],
    /* The Agent Portal (batch A2): a week of commissions inside its seven
       day window (the stub ignores the date filters, so they are relative),
       five weekly credit invoices and two of the agent's own ledger rows. */
    agent_commissions: [1, 1, 2, 4].map((daysAgo, i) => ({
      amount: [12.5, 1250.25, 403.38, 400000][i],
      created_at: new Date(Date.now() - daysAgo * 86400000 - i * 60000).toISOString(),
    })),
    credit_invoices: [
      ['partial', 1299.99, 300, 1599.99, '2026-11-16'],
      ['overdue', 1599.99, 0, 1599.99, '2026-11-09'],
      ['disputed', 25.5, 0, 25.5, '2026-11-02'],
      ['paid', 0, 3749.25, 3749.25, '2026-10-26'],
      ['void', 0, 0, 120, '2026-10-19'],
    ].map(([status, remaining, paid, owed, week], i) => {
      const day = (offset: number) =>
        new Date(Date.parse(`${week}T17:00:00Z`) + offset * 86400000).toISOString();
      return {
        id: `c4ed1700-0000-4000-8000-00000000000${i + 1}`,
        agent_id: 'agent-1',
        period_start: day(0),
        period_end: day(6),
        debt_owed: owed,
        amount_paid: paid,
        amount_remaining: remaining,
        status,
        due_date: day(9),
        created_at: day(7),
        paid_at: null,
      };
    }),
    chip_ledger: [
      {
        id: 'ledger-a2-1',
        performed_by: ownerId,
        from_type: 'agent_wallet',
        from_entity_id: ownerId,
        from_label: null,
        to_type: 'player_wallet',
        to_entity_id: ownerId,
        to_label: null,
        amount: 75.25,
        category: 'transfer',
        description: 'Agent Self Transfer',
        created_at: '2026-11-26T18:00:00Z',
        club_id: CLUB_UUID,
        union_id: null,
      },
      {
        id: 'ledger-a2-2',
        performed_by: ownerId,
        from_type: 'club_treasury',
        from_entity_id: null,
        from_label: null,
        to_type: 'agent_wallet',
        to_entity_id: ownerId,
        to_label: null,
        amount: 2500,
        category: 'settlement',
        description: 'Weekly Settlement',
        created_at: '2026-11-23T18:00:00Z',
        club_id: CLUB_UUID,
        union_id: null,
      },
    ],
    credit_assignments: [
      {
        id: 'credit-change-1',
        agent_id: 'agent-1',
        old_limit: '2500.00',
        new_limit: '5000.00',
        created_at: '2026-11-25T18:00:00Z',
      },
      {
        id: 'credit-change-2',
        agent_id: 'agent-3',
        old_limit: '750.00',
        new_limit: '500.00',
        created_at: '2026-11-20T18:00:00Z',
      },
    ],
    /* Credit Admin's Credit Requests inbox: one pending request. The stub
       ignores .eq(), so it is also read back as the viewer's own request. */
    credit_requests: [
      {
        id: 'credit-request-1',
        requester_id: ownerId,
        approver_id: ownerId,
        club_id: CLUB_UUID,
        requested_amount: '2500.00',
        approved_amount: null,
        reason: 'friday night game',
        status: 'pending',
        created_at: '2026-11-27T18:00:00Z',
        reviewed_at: null,
        reviewed_by: null,
        reviewer_notes: null,
        decision_authority_version: 1,
      },
    ],
    /* Settlement History (route /settlement-history): four union rake-hold cycles. */
    settlement_invoices: [
      ['paid', '2026-11-23T12:00:00Z', 47, '12840.55', '1284.06', '11556.49'],
      ['paid', '2026-11-16T12:00:00Z', 46, '9310.20', '931.02', '8379.18'],
      ['pending', '2026-11-09T12:00:00Z', 45, '403.38', '0', '403.38'],
      ['generated', '2026-11-02T12:00:00Z', null, '7022.00', '702.20', '6319.80'],
    ].map(([status, created, period, gross, hold, kept], i) => ({
      id: `5e7f1a00-0000-4000-8000-00000000000${i + 1}`,
      club_id: CLUB_UUID,
      period_id: `5e7f1b00-0000-4000-8000-00000000000${i + 1}`,
      invoice_type: 'union_to_club',
      gross_amount: gross,
      net_amount: hold,
      breakdown: {
        union_hold_amount: hold,
        club_retained: kept,
        ...(period === null ? {} : { period_number: period }),
      },
      status,
      created_at: created,
    })),
    chip_transactions: [
      { id: 'x1', amount: 100.5, clawed_back: false, to_user_id: 'member-01' },
      { id: 'x2', amount: 2500, clawed_back: true, to_user_id: 'member-02' },
      { id: 'x3', amount: 40, clawed_back: false, to_user_id: 'member-03' },
    ],
    player_stats: [{ user_id: 'member-01' }, { user_id: 'member-03' }],
    /* Connections (Friends page, batch P5 & P5b): friends, activity feed,
       discovery suggestions, and head-to-head friend challenges. */
    friendships: [
      { id: 'fr-1', user_id: 'member-02', friend_id: 'member-01', status: 'accepted' },
      { id: 'fr-2', user_id: 'member-03', friend_id: 'member-04', status: 'accepted' },
    ],
    user_daily_challenges: [
      {
        id: 'udc-1',
        user_id: 'member-03',
        challenge_id: 'play_fifty_hands',
        completed: true,
        assigned_date: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      },
    ],
    friend_challenges: [
      {
        id: 'fc-in',
        challenger_id: 'member-01',
        challengee_id: ownerId,
        challenge_type: 'streak_battle',
        challenger_progress: 0,
        challengee_progress: 0,
        status: 'pending',
        expires_at: new Date(Date.now() + 5 * 3_600_000 + 20 * 60_000).toISOString(),
        winner_id: null,
      },
      {
        id: 'fc-act',
        challenger_id: ownerId,
        challengee_id: 'member-02',
        challenge_type: 'hand_grinder',
        challenger_progress: 42,
        challengee_progress: 31,
        status: 'active',
        expires_at: new Date(Date.now() + 2 * 86_400_000 + 3 * 3_600_000).toISOString(),
        winner_id: null,
      },
      {
        id: 'fc-out',
        challenger_id: ownerId,
        challengee_id: 'member-03',
        challenge_type: 'mission_race',
        challenger_progress: 0,
        challengee_progress: 0,
        status: 'pending',
        expires_at: new Date(Date.now() + 45 * 60_000).toISOString(),
        winner_id: null,
      },
      {
        id: 'fc-hist',
        challenger_id: ownerId,
        challengee_id: 'member-04',
        challenge_type: 'spin_master',
        challenger_progress: 12,
        challengee_progress: 8,
        status: 'completed',
        expires_at: new Date(Date.now() - 3_600_000).toISOString(),
        winner_id: ownerId,
      },
    ],
    training_user_achievements: [
      {
        id: 'ach-1',
        user_id: 'member-01',
        achievement_id: 'royal_flush_master',
        unlocked_at: new Date(Date.now() - 12 * 60_000).toISOString(),
      },
      {
        id: 'ach-2',
        user_id: 'member-02',
        achievement_id: 'sunday_major_finalist',
        unlocked_at: new Date(Date.now() - 48 * 60_000).toISOString(),
      },
      {
        id: 'a1',
        user_id: ownerId,
        achievement_id: 'royal_flush',
        progress: 1,
        unlocked_at: '2026-12-20T00:00:00Z',
      },
      {
        id: 'a2',
        user_id: ownerId,
        achievement_id: 'hands_1000',
        progress: 640,
        unlocked_at: null,
      },
      {
        id: 'a3',
        user_id: ownerId,
        achievement_id: 'hands_100000',
        progress: 640,
        unlocked_at: null,
      },
    ],
    profiles: [
      {
        id: ownerId,
        role: 'user',
        display_name: 'Dan',
        username: 'KingDan',
        arena_avatar_url: '/avatars/table/free_samurai@2x.webp',
        club_arena_tos_accepted_at: '2026-11-20T00:00:00Z',
        // Dated ahead, so new terms never cover the page being photographed.
        /* Read from the app, so a new revision never puts the terms over every shot. */
        club_arena_tos_revision: TERMS_REVISION,
      },
      {
        id: 'referrer-1',
        username: 'ButtonClicker',
        avatar_url:
          'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/custom-avatars/generated/6bcbc505-1add-4f2b-b206-0cc254aff8e6_1798052526052.png',
      },
      { id: 'referrer-2', username: 'RiverRat', avatar_url: null },
      /* Connections' players (Friends page, batch P5) and Credit Admin agent
         names (batch O2), after the owner: a single-row read takes the first row. */
      {
        id: 'member-01',
        username: 'AceHigh',
        alias: 'AceHigh',
        display_name: 'AceHigh',
        display_name_preference: 'alias',
        avatar_url: null,
      },
      {
        id: 'member-02',
        username: 'RiverRat',
        alias: 'RiverRat',
        display_name: 'RiverRat',
        display_name_preference: 'alias',
        avatar_url: null,
      },
      {
        id: 'member-03',
        username: 'NutFlush',
        alias: 'NutFlush',
        display_name: 'Queen Of Hearts Long Name Player',
        display_name_preference: 'alias',
        avatar_url: null,
      },
      {
        id: 'member-04',
        username: 'SetMiner',
        alias: 'SetMiner',
        display_name: 'SetMiner',
        display_name_preference: 'alias',
        avatar_url: null,
      },
      {
        id: 'member-05',
        username: 'PocketAces',
        alias: 'PocketAces',
        display_name: 'PocketAces',
        display_name_preference: 'alias',
        avatar_url: null,
      },
      {
        id: 'member-06',
        username: 'RiverQueen',
        alias: 'RiverQueen',
        display_name: 'RiverQueen',
        display_name_preference: 'alias',
        avatar_url: null,
      },
    ],
  } as Record<string, unknown>,
};

function standing(userId: string, lifecycle: string) {
  const rows = fixtures.tables.club_members as Record<string, unknown>[];
  Object.assign(rows.find((m) => m.user_id === userId)!, {
    membership_lifecycle_status: lifecycle,
  });
  return { success: true };
}

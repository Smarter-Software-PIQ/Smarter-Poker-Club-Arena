// ONE CLUB CANNOT SEE INTO ANOTHER (2026-12-31), a part of
// scripts/ci/standalone-club-case.mjs.
//
// A reserved account that is signed in and belongs to no club in the run asks the
// standalone club's private questions, as any stranger's browser could: its
// members, its money, its games, and the doors into them. Every read must come
// back empty or refused and every door must refuse.
//
// An empty answer also comes back from a question that is broken, so each read is
// asked with the service key first, and one that finds nothing there proves
// nothing and is not counted. Nobody outside the run is read or touched.
import { randomUUID } from 'node:crypto';

/** Reads as a browser does: the public key and the account's own token. */
export const clientReads =
  ({ SUPA, ANON, fetchImpl = fetch }) =>
  async (token, path) => {
    const response = await fetchImpl(`${SUPA}/rest/v1/${path}`, {
      headers: { apikey: ANON, Authorization: `Bearer ${token}` },
    });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.status, body: text };
    }
  };

/** What a stranger must not read about a club, and the games it is asked about. */
export function privateReads({ clubId, tableIds, eventIds }) {
  const inList = (ids) => `in.(${ids.join(',')})`;
  const about = `club_id=eq.${clubId}&limit=5`;
  const reads = [
    ['its members', `club_members?${about}&select=user_id`],
    ['its chip ledger', `chip_ledger?${about}&select=id`],
    ['its chip transfers', `chip_transactions?${about}&select=id`],
    ['its bank', `club_wallet_transactions?${about}&select=id`],
    ['its cash outs', `cashout_requests?${about}&select=id`],
    ['its rake', `rake_records?${about}&select=id`],
    ['its invoices', `settlement_invoices?${about}&select=id`],
    ['its agents', `agents?${about}&select=id`],
    ['its shop', `club_shop_items?${about}&select=id`],
    [
      'its leaderboard prizes',
      `leaderboard_reward_program_versions?${about}&status=eq.published&select=id`,
    ],
    ['its tables', `tables?${about}&select=id`],
    ['its tournaments', `tournaments?${about}&select=id`],
    ['its cash games', `cash_games?${about}&select=id`],
    ['its daily events', `tournament_schedules?${about}&select=id`],
  ];
  if (tableIds.length)
    reads.push(
      ['who sat down', `table_seats?table_id=${inList(tableIds)}&limit=5&select=id`],
      ['its hands', `hand_history?table_id=${inList(tableIds)}&limit=5&select=id`],
      ['its table chat', `table_chat?table_id=${inList(tableIds)}&limit=5&select=id`]
    );
  if (eventIds.length)
    reads.push(
      ['who entered', `tournament_players?tournament_id=${inList(eventIds)}&limit=5&select=id`],
      ['what it paid', `tournament_payouts?tournament_id=${inList(eventIds)}&limit=5&select=id`]
    );
  return reads;
}

/** Null when the answer shows nothing, or what it let out. */
export function readRefused({ status, body }) {
  if (status >= 400 && status < 500) return null;
  if (status >= 200 && status < 300 && Array.isArray(body) && !body.length) return null;
  return { status, rows: Array.isArray(body) ? body.length : (body ?? null) };
}

/**
 * Whether a door refused: an error for the caller, or an answer that says no. A
 * failure of the server's own (500 and up) is not a refusal, and neither is silence.
 */
export function doorRefused({ status, body }) {
  if (status >= 400 && status < 500) return true;
  if (status < 200 || status >= 300 || !body || typeof body !== 'object') return false;
  return [body.ok, body.success, body.allowed, body.authorized].includes(false);
}

/**
 * The owner's invitation to somebody outside the club, to a game that is open. A finished tournament is
 * refused for being finished, whoever is asked, so it says nothing about strangers (2027-01-01).
 */
export const strangerInvite = ({ outsiderId, table }) => ({
  p_recipient_id: outsiderId,
  p_kind: 'cash',
  p_table_id: table?.id ?? null,
});

const NOT_A_MEMBER = /PRIVATE_MEMBERSHIP_REQUIRED/;

/**
 * The doors into the club, each with what a stranger would send. 'empty' marks a
 * door that answers nobody with nothing. An expression marks one that could also
 * refuse for a reason of its own (a full table, a closed game), so it has to
 * refuse because of who is asking.
 */
export function privateDoors({ clubId, outsiderId, ownerId, table, gameId, eventId }) {
  const tableId = table?.id;
  return [
    ['its members', 'ca_club_members_summary', { p_club_id: clubId }, 'empty'],
    ['its activity', 'ca_club_activity', { p_club_id: clubId }],
    ['its figures', 'ca_club_dashboard_stats', { p_club_id: clubId }],
    ['its financials', 'ca_club_financials', { p_club_id: clubId }],
    ['its chip ledger', 'ca_club_chip_ledger', { p_club_id: clubId }],
    ['its Diamond Spins bank', 'fn_wheel_state', { p_club_id: clubId }],
    ['who won on its games', 'fn_diamond_game_floor', { p_club_id: clubId }],
    ['its Spins reserve', 'fn_spin_owner_state', { p_club_id: clubId }],
    ['its leaderboard', 'fn_club_leaderboard_period_v2', { p_club_id: clubId }, 'empty'],
    ['its rules, to change them', 'fn_set_club_rules', { p_club_id: clubId, p_rules: 'Cert RH' }],
    gameId && ['who is in its cash game', 'fn_cash_game_lobby', { p_game_id: gameId }],
    gameId && [
      'a place in its cash game',
      'fn_cash_game_join',
      { p_game_id: gameId },
      NOT_A_MEMBER,
    ],
    tableId && [
      'its waiting list',
      'fn_table_waitlist_join',
      { p_table_id: tableId },
      NOT_A_MEMBER,
    ],
    tableId && ['a bomb pot at its table', 'fn_request_manual_bomb_pot', { p_table_id: tableId }],
    tableId && [
      'a seat, with chips from anywhere',
      'atomic_table_buyin',
      {
        p_user_id: outsiderId,
        p_table_id: tableId,
        p_seat_number: 1,
        p_amount: Number(table.min_buy_in) || 100,
        p_auto_rebuy: false,
        p_idempotency_key: randomUUID(),
      },
      /No club wallet resolves/,
    ],
    eventId && [
      'an entry to its tournament',
      'fn_register_for_tournament_request',
      { p_tournament_id: eventId, p_request_id: randomUUID() },
    ],
    eventId && [
      'its prize money',
      'fn_ca_tournament_prize_funding',
      { p_tournament_id: eventId },
      'empty',
    ],
    eventId && [
      'an invitation sent to its owner',
      'fn_send_game_invite',
      { p_recipient_id: ownerId, p_kind: 'tournament', p_tournament_id: eventId },
    ],
  ].filter(Boolean);
}

/** An answer that says nothing at all: null, no rows, or only nulls. */
const saysNothing = ({ status, body }) =>
  status >= 200 &&
  status < 300 &&
  (body == null || (Array.isArray(body) && body.every((row) => row == null)));

/**
 * `outsider` is { token, userId } of a reserved account in no club of this run,
 * `owner` the club's, and `request` is clientReads(...).
 */
export async function runIsolationCase({ clubId, outsider, owner, svc, rpc, request, step }) {
  const rows = async (path, what) => {
    const found = await svc(path);
    if (!Array.isArray(found)) throw Error(`could not read ${what}`);
    return found;
  };
  const before = await rows(
    `club_members?club_id=eq.${clubId}&user_id=eq.${outsider.userId}&select=user_id`,
    'whether the outsider is in the club'
  );
  const reserved = await rpc(outsider.token, 'fn_poker_can_read_games', { p_club_id: clubId });
  step(
    'another club: the outsider is signed in and is not in this club',
    !before.length && reserved.status === 200 && reserved.body === false,
    { members: before.length, answer: reserved }
  );
  if (before.length || reserved.status !== 200) return;

  const ids = async (path, what) => (await rows(path, what)).map((row) => row.id);
  const tableIds = await ids(
    `tables?club_id=eq.${clubId}&select=id&order=created_at.desc&limit=20`,
    "the club's tables"
  );
  const eventIds = await ids(
    `tournaments?club_id=eq.${clubId}&select=id&order=created_at.desc&limit=20`,
    "the club's tournaments"
  );
  // Open ones: a closed game refuses everybody and would prove nothing.
  const [gameId = null] = await ids(
    `cash_games?club_id=eq.${clubId}&enabled=eq.true&closed_at=is.null&select=id&limit=1`,
    "the club's cash games"
  );
  const [table = null] = await rows(
    `tables?club_id=eq.${clubId}&tournament_id=is.null&is_deleted=is.false&status=in.(waiting,running)&select=id,min_buy_in&limit=1`,
    "the club's open tables"
  );

  const shown = [];
  const unproven = [];
  for (const [what, path] of privateReads({ clubId, tableIds, eventIds })) {
    if (!(await rows(path, what)).length) {
      unproven.push(what);
      continue;
    }
    const out = readRefused(await request(outsider.token, path));
    if (out) shown.push({ what, ...out });
  }
  step("another club: none of the club's private rows are shown to an outsider", !shown.length, {
    shown,
    ...(unproven.length && { nothingToHideYet: unproven }),
  });
  // Without these the part above would pass on an empty club.
  const needed = ['its members', 'its tables', 'its chip ledger'].filter((what) =>
    unproven.includes(what)
  );
  step('another club: the club had something to hide', !needed.length, needed);

  const open = [];
  for (const [what, fn, args, expected] of privateDoors({
    clubId,
    outsiderId: outsider.userId,
    ownerId: owner.userId,
    table,
    gameId,
    eventId: eventIds[0],
  })) {
    const answer = await rpc(outsider.token, fn, args);
    const refused =
      expected instanceof RegExp
        ? doorRefused(answer) && expected.test(JSON.stringify(answer.body))
        : doorRefused(answer) || (expected === 'empty' && saysNothing(answer));
    if (!refused)
      open.push({ what, status: answer.status, body: JSON.stringify(answer.body).slice(0, 200) });
  }
  step('another club: every door into the club refused an outsider', !open.length, open);
  step('another club: an open table and an open game were tried', !!(table && gameId), {
    table: table?.id ?? null,
    gameId,
  });

  // An invitation the other way: the owner asks somebody who is not in the club.
  const invited = await rpc(
    owner.token,
    'fn_send_game_invite',
    strangerInvite({ outsiderId: outsider.userId, table })
  );
  step(
    'another club: a game here cannot be brought to somebody who is not in the club',
    invited.body?.ok === false && invited.body?.reason === 'not_a_member',
    invited.body
  );

  const left = [
    ...(await rows(
      `club_members?club_id=eq.${clubId}&user_id=eq.${outsider.userId}&select=user_id`,
      'the members afterwards'
    )),
    ...(tableIds.length
      ? [
          ...(await rows(
            `table_seats?table_id=in.(${tableIds.join(',')})&user_id=eq.${outsider.userId}&left_at=is.null&select=id`,
            'the seats afterwards'
          )),
          ...(await rows(
            `table_waitlist?table_id=in.(${tableIds.join(',')})&user_id=eq.${outsider.userId}&status=in.(waiting,notified)&select=id`,
            'the waiting lists afterwards'
          )),
        ]
      : []),
    ...(await rows(
      `notifications?user_id=eq.${outsider.userId}&type=eq.table_invite&select=id`,
      "the outsider's notifications"
    )),
  ];
  step('another club: the outsider left no trace in the club', !left.length, left);
}

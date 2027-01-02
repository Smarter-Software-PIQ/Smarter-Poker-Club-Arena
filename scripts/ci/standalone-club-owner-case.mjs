// WHAT A STANDALONE CLUB'S OWNER CAN DO (2026-12-31), the second half of
// scripts/ci/standalone-club-case.mjs. Same reserved accounts, same private
// club outside every union, same rule: only the owner's and the player's own
// doors, and each part records its own verdict.
//
//   cash out     a player asks, the owner approves, the chips reach the owner's
//                wallet; another request is declined and its chips come back
//   high stakes  every stake a Midway host may open, up to 50/100, and a 0.50/1
//                Lightning game beside a 1/2 one (#15464)
//                and one of every kind of cash game Midway has on, and one of every
//                kind of tournament (standalone-club-midway-case.mjs)
//   recurring    the owner creates a recurring tournament with a guarantee; the
//                engine puts today's event on the board, three players play it,
//                the winner is paid the whole guarantee and the club's bank makes
//                up the difference; the owner turns it off, on and off again
//   images       the owner uploads a logo, the public address serves it, the
//                club carries it, and it is taken off again
import { randomUUID } from 'node:crypto';
import { readMidwayCashKinds, runMidwayTournaments } from './standalone-club-midway-case.mjs';
import { ENTRY_CENTS, FEE_CENTS, cents, standaloneTournament } from './standalone-club-case.mjs';

/** What a player cashes out, then asks for and is refused. Each player is funded 8. */
export const CASH_OUT = 2;
export const DECLINED = 1;
/** The one player who is never given a promo chip: see the cash out case. */
export const CASHES_OUT = 'C';

/** The stakes only a Midway host could open until #15464, and the two Lightning games. */
export const OWNER_STAKES = Object.freeze([
  { name: '5/10', template: 'classic', sb: 5, bb: 10, mustMove: false },
  { name: '50/100', template: 'classic', sb: 50, bb: 100, mustMove: false },
  { name: '1/2 Lightning', template: 'madness', sb: 1, bb: 2, mustMove: true },
  { name: '0.50/1 Lightning', template: 'madness', sb: 0.5, bb: 1, mustMove: true },
]);

/** Long enough for the cluster controller's next passes to open a table, if it were going to. */
export const REOPEN_WATCH_MS = 20_000;

/** A 1x1 PNG, so the public address can be checked byte for byte. */
export const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

/** What the recurring tournament guarantees. Three entries bring in 2.70. */
export const GUARANTEE = 5;
/** Time for the engine's scheduler, which looks once a minute, and for three registrations. */
export const SCHEDULE_LEAD_MS = 6 * 60_000;

/** A recurring tournament on today's weekday, a few minutes from now, on the club's own clock. */
export function standaloneSchedule(clubId, now = Date.now()) {
  const start = new Date(Math.ceil((now + SCHEDULE_LEAD_MS) / 60_000) * 60_000);
  const part = (options) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...options }).format(start);
  const { startTime: _start, ...config } = standaloneTournament(now);
  const name = 'Cert RH Guaranteed';
  return {
    start: start.toISOString(),
    schedule: {
      unionId: null,
      clubId,
      name,
      active: true,
      daysOfWeek: [
        ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part({ weekday: 'short' })),
      ],
      startTimesUtc: [part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })],
      timeZone: 'America/Chicago',
      intervalMinutes: null,
      config: { ...config, name, guaranteedPrize: GUARANTEE },
    },
  };
}

/** An approved cash out: exactly its amount left the player and reached the owner, and nothing is held. */
export function cashOutBooks({ before, after, amount, request, escrow, ownerWallet }) {
  return (
    cents(after) === cents(before) - cents(amount) &&
    cents(ownerWallet) === cents(amount) &&
    request?.status === 'approved' &&
    !!request.completed_at &&
    !!escrow?.released_at &&
    escrow.release_type === 'completed'
  );
}

export async function runStandaloneOwnerCases({
  clubId,
  players,
  svc,
  rpc,
  owner,
  part,
  step,
  one,
  wallets,
  publicBase,
  sleep,
  until,
  open,
  enter,
  playToTheEnd,
}) {
  const requestOf = (id) =>
    one(`cashout_requests?id=eq.${id}&select=status,completed_at,cancelled_at,amount`);
  const escrowOf = (id) =>
    one(`chip_escrow?cashout_request_id=eq.${id}&select=released_at,release_type,amount`);
  const ownerWallet = async () =>
    (
      await one(
        `agents?club_id=eq.${clubId}&user_id=eq.${players.owner.userId}&select=agent_wallet_balance`
      )
    )?.agent_wallet_balance ?? 0;
  const ask = async (role, amount) => {
    const answer = await rpc(players[role].token, 'fn_cashout_request_v2', {
      p_club_id: clubId,
      p_amount: amount,
      p_expected_actor_id: players[role].userId,
      p_op_id: randomUUID(),
      p_note: null,
    });
    const row = await one(
      `cashout_requests?club_id=eq.${clubId}&player_id=eq.${players[role].userId}&select=id,status&order=created_at.desc&limit=1`
    );
    return { id: answer.status < 300 && row?.status === 'pending' ? row.id : null, answer };
  };
  const decide = (door, id, amount) =>
    rpc(players.owner.token, door, {
      p_cashout_id: id,
      p_club_id: clubId,
      p_amount: amount,
      p_expected_actor_id: players.owner.userId,
      p_op_id: randomUUID(),
      p_note: null,
    });

  await part('cash out', async () => {
    const floor = await rpc(players.owner.token, 'fn_set_club_min_cashout', {
      p_club_id: clubId,
      p_min_cashout: 1,
    });
    step('cash out: the owner set the club minimum', floor.body?.ok === true, floor.body);
    if (floor.body?.ok !== true) return;

    // C never receives promo chips in any run, so the 14-day rule for an account
    // that plays on promos is never C's. A and B both do, and after the first
    // run the server refused their cash outs, as it should.
    const before = await wallets([CASHES_OUT]);
    const asked = await ask(CASHES_OUT, CASH_OUT);
    const held = await wallets([CASHES_OUT]);
    step(
      'cash out: a player asked, and the chips left the wallet at once',
      !!asked.id && cents(held[CASHES_OUT]) === cents(before[CASHES_OUT]) - cents(CASH_OUT),
      {
        answer: asked.id ? undefined : asked.answer.body,
        before: before[CASHES_OUT],
        held: held[CASHES_OUT],
      }
    );
    if (asked.id) {
      const answer = await decide('fn_cashout_approve_v2', asked.id, CASH_OUT);
      const books = {
        before: before[CASHES_OUT],
        after: (await wallets([CASHES_OUT]))[CASHES_OUT],
        amount: CASH_OUT,
        request: await requestOf(asked.id),
        escrow: await escrowOf(asked.id),
        ownerWallet: await ownerWallet(),
      };
      step(
        'cash out: the owner approved it and every chip is accounted for',
        answer.status < 300 && cashOutBooks(books),
        { answer: answer.status < 300 ? undefined : answer.body, ...books }
      );
    }

    const kept = await wallets([CASHES_OUT]);
    const second = await ask(CASHES_OUT, DECLINED);
    if (second.id) await decide('fn_cashout_release_v2', second.id, DECLINED);
    const back = await wallets([CASHES_OUT]);
    const declined = second.id ? await requestOf(second.id) : null;
    step(
      'cash out: the owner declined another and its chips came back',
      declined?.status === 'rejected' && cents(back[CASHES_OUT]) === cents(kept[CASHES_OUT]),
      {
        answer: second.id ? undefined : second.answer.body,
        declined,
        before: kept[CASHES_OUT],
        back: back[CASHES_OUT],
      }
    );
  });

  await part('high stakes', async () => {
    // The stakes an owner could once not open, then one of everything Midway has
    // on. One stake has Lightning or the ordinary games, never both, in every
    // club, so the first are closed before the second are opened.
    for (const stakes of [OWNER_STAKES, await readMidwayCashKinds(svc)]) await openAndClose(stakes);
  });
  async function openAndClose(stakes) {
    const opened = [];
    for (const stake of stakes) {
      const game = await rpc(players.owner.token, 'fn_cash_game_create', {
        p_club_id: clubId,
        p_template: stake.template,
        p_variant: stake.variant ?? 'NLH',
        p_sb: stake.sb,
        p_bb: stake.bb,
        p_handedness: stake.handedness ?? (stake.template === 'classic' ? 6 : null),
        p_overrides: {},
        p_name: 'Cert RH',
        p_must_move: stake.mustMove,
      });
      const id = game.body?.table_id;
      if (id) {
        opened.push({ id, stake, game: game.body.game_id });
      }
      const table = id
        ? await one(`tables?id=eq.${id}&select=club_id,small_blind,big_blind,status`)
        : null;
      step(
        `high stakes: the owner opened ${stake.name}`,
        !!table &&
          table.club_id === clubId &&
          cents(table.small_blind) === cents(stake.sb) &&
          cents(table.big_blind) === cents(stake.bb),
        id ? table : (game.body?.message ?? game.body)
      );
    }
    // Closed through the game manager, exactly as the owner closes any game.
    const failed = {};
    for (const { id, stake } of opened) {
      const answer = await owner.closeGame('table', id);
      if (answer.body?.ok !== true) failed[stake.name] = answer.body;
    }
    // And they stay closed. Both Lightning games answered ok on 2026-12-31 and
    // were back with a new table two seconds later.
    await sleep(REOPEN_WATCH_MS);
    for (const { stake, game } of opened) {
      const row = await one(`cash_games?id=eq.${game}&select=enabled,state`);
      const open = await svc(`tables?cluster_id=eq.${game}&status=neq.closed&select=id`);
      if (row?.enabled !== false || !Array.isArray(open) || open.length)
        failed[stake.name] ??= { game: row, open };
    }
    step(
      'high stakes: the owner closed every one of them, and they stayed closed',
      !Object.keys(failed).length,
      failed
    );
  }

  await part("Midway's tournaments", async () => {
    // A run after 9 PM used to leave these out without a word and call itself whole.
    if (!open('hourAhead', "Midway's tournaments")) return;
    await runMidwayTournaments({
      clubId,
      svc,
      rpc,
      owner: players.owner,
      closeGame: owner.closeGame,
      step,
    });
  });

  await part('recurring tournament', async () => {
    if (!open('timed', 'the recurring tournament')) return;
    const { schedule, start } = standaloneSchedule(clubId);
    const created = await rpc(players.owner.token, 'fn_create_tournament_schedule_request', {
      p_schedule: schedule,
      p_request_id: randomUUID(),
      p_user_id: players.owner.userId,
    });
    const id = created.body?.schedule_id;
    const read = () =>
      one(`tournament_schedules?id=eq.${id}&select=active,club_id,union_id,days_of_week`);
    const first = id ? await read() : null;
    step(
      'recurring tournament: the owner created it',
      created.body?.ok === true &&
        first?.active === true &&
        first.club_id === clubId &&
        first.union_id === null,
      id ? first : created.body
    );
    if (!id) return;
    const off = () =>
      rpc(players.owner.token, 'fn_delete_tournament_schedule', { p_schedule_id: id });
    const bank = async () =>
      (await one(`clubs?id=eq.${clubId}&select=chip_treasury`))?.chip_treasury;
    try {
      const event = await until(
        "the engine to put today's event on the board",
        () =>
          one(
            `tournaments?schedule_id=eq.${id}&select=id,status,club_id,union_id,start_time,guaranteed_prize`
          ),
        5 * 60_000,
        3000
      );
      const asked =
        event.club_id === clubId &&
        event.union_id === null &&
        Date.parse(event.start_time) === Date.parse(start) &&
        cents(event.guaranteed_prize) === cents(GUARANTEE);
      step(
        "recurring tournament: the engine put today's event on the board, at its time and guarantee",
        asked,
        { start, event }
      );
      if (asked) {
        const held = await bank();
        const before = await enter('recurring tournament', event.id);
        if (before) {
          await playToTheEnd(
            'recurring tournament',
            event.id,
            ['A', 'B', 'C'],
            FEE_CENTS,
            before,
            cents(GUARANTEE)
          );
          const short = cents(GUARANTEE) - 3 * (ENTRY_CENTS - FEE_CENTS);
          const left = await bank();
          step(
            "recurring tournament: the club's bank made up exactly what the entries left short",
            cents(left) === cents(held) - short,
            { held, left, short }
          );
        }
      }
      await off();
      const stopped = await read();
      step('recurring tournament: the owner turned it off', stopped?.active === false, stopped);
      const on = await rpc(players.owner.token, 'fn_upsert_tournament_schedule', {
        p_schedule: { id, active: true },
      });
      const running = await read();
      step(
        'recurring tournament: the owner turned it back on, unchanged',
        running?.active === true && String(running.days_of_week) === String(first.days_of_week),
        running?.active ? running : on.body
      );
    } finally {
      await off();
    }
    const last = await read();
    step('recurring tournament: it ended the run turned off', last?.active === false, last);
  });

  await part('opened again', async () => {
    const mine = (id) =>
      one(
        `tables?id=eq.${id}&select=club_id,cluster_id,status,name,game_variant,small_blind,big_blind,min_buy_in,max_buy_in,max_players,is_private,action_time_seconds`
      );
    const again = (kind, id) =>
      rpc(players.owner.token, 'fn_open_game_again', { p_kind: kind, p_game_id: id });
    const made = await rpc(players.owner.token, 'fn_cash_game_create', {
      p_club_id: clubId,
      p_template: 'classic',
      p_variant: 'NLH',
      p_sb: 2,
      p_bb: 5,
      p_handedness: 6,
      // Nothing here is what the form would fill in by itself.
      p_overrides: { max_buyin_bb: 150, options: { is_private: true, action_time_seconds: 20 } },
      p_name: 'Cert RH Again',
      p_must_move: false,
    });
    const first = made.body?.table_id;
    if (!first) throw Error(`the game was not made: ${JSON.stringify(made.body)}`);
    const was = await mine(first);
    await owner.closeGame('table', first);
    const opened = (await again('table', first)).body;
    const second = (await again('table', first)).body;
    const is = opened?.id ? await mine(opened.id) : null;
    const settings = ({ cluster_id: _game, status: _status, ...rest }) => JSON.stringify(rest);
    step(
      'opened again: a cash game closed by accident is back in one tap, with every setting, once',
      opened?.ok === true &&
        opened.id !== first &&
        second?.already_open === true &&
        second.id === opened.id &&
        !!is &&
        is.status !== 'closed' &&
        settings(is) === settings(was),
      { opened, second, was, is }
    );
    if (opened?.id) {
      const closed = await owner.closeGame('table', opened.id);
      step('opened again: it was closed for good', closed.body?.ok === true, closed.body);
    }
  });

  await part('images', async () => {
    const path = `club-logos/${clubId}-${Date.now()}.png`;
    const logo = `${publicBase}/storage/v1/object/public/club-assets/${path}`;
    const uploaded = await owner.upload('club-assets', path, LOGO_PNG, 'image/png');
    try {
      const saved =
        uploaded.status < 300
          ? await owner.patch(`clubs?id=eq.${clubId}`, { logo_url: logo, avatar_url: logo })
          : null;
      const club = await one(`clubs?id=eq.${clubId}&select=logo_url,avatar_url`);
      const served = uploaded.status < 300 ? await owner.fetchBytes(logo) : null;
      step(
        'images: the owner uploaded a logo, the club carries it and it is served',
        club?.logo_url === logo && club.avatar_url === logo && !!served?.equals(LOGO_PNG),
        { upload: uploaded.status, save: saved?.status, club, bytes: served?.length ?? null }
      );
    } finally {
      const cleared = await owner.patch(`clubs?id=eq.${clubId}`, {
        logo_url: null,
        avatar_url: null,
      });
      const removed = await owner.remove('club-assets', path);
      const club = await one(`clubs?id=eq.${clubId}&select=logo_url`);
      step('images: the owner took it off again', club?.logo_url === null, {
        save: cleared.status,
        remove: removed.status,
      });
    }
  });
}

/**
 * Before the club is settled: a request nobody answered is declined, and the
 * chips an approval left in the owner's wallet go back to a player, whose
 * wallet the club claims in full. Both through the owner's own doors.
 */
export async function settleStandaloneCashOuts({
  svc,
  rpc,
  clubId,
  ownerId,
  ownerToken,
  playerId,
  note,
}) {
  const pending = await svc(
    `cashout_requests?club_id=eq.${clubId}&status=eq.pending&select=id,amount`
  );
  if (!Array.isArray(pending)) return note('read the waiting cash outs', false, pending);
  for (const request of pending) {
    const answer = await rpc(ownerToken, 'fn_cashout_release_v2', {
      p_cashout_id: request.id,
      p_club_id: clubId,
      p_amount: Number(request.amount),
      p_expected_actor_id: ownerId,
      p_op_id: randomUUID(),
      p_note: null,
    });
    note('decline a waiting cash out', answer.status < 300, answer.body?.message);
  }
  const rows = await svc(
    `agents?club_id=eq.${clubId}&user_id=eq.${ownerId}&select=agent_wallet_balance`
  );
  if (!Array.isArray(rows)) return note("read the owner's wallet", false, rows);
  const held = Number(rows[0]?.agent_wallet_balance ?? 0);
  if (!(held > 0)) return;
  const sent = await rpc(ownerToken, 'fn_cashier_batch_transfer', {
    p_club_id: clubId,
    p_kind: 'send',
    p_batch_id: randomUUID(),
    p_items: [
      {
        user_id: playerId,
        amount: held,
        source: 'agent_wallet',
        destination: 'player_wallet',
        reason: 'Cashier Send Out',
        op_id: randomUUID(),
      },
    ],
  });
  const result = sent.body?.results?.[0];
  note(
    "empty the owner's cash out wallet",
    result?.success === true,
    result?.error ?? sent.body?.error
  );
}

// A CLUB OPENS, IS PLAYED IN, AND ITS OWNER CLOSES IT FOR GOOD (2026-12-31), the
// sixth part of scripts/ci/standalone-club-case.mjs.
//
// The certificate's own club is kept from run to run, so nothing proved that an
// owner could close one. When it was looked at, none ever had: one hand in a
// welcome game and the closing door refused for good (20270101040905). So each
// run opens one more club, owned by an account kept for it, plays a Heads Up in
// it, and closes it through the owner's own door while watching every chip.
import { randomUUID } from 'node:crypto';
import {
  cents,
  closeEvent,
  oneWaitingTable,
  play,
  standaloneSeatGame,
} from './standalone-club-case.mjs';

export const CLOSING_DESCRIPTION =
  'Closing certification club (reserved certification accounts only)';
export const CLOSING_FUNDS = 3;
const OPENING_GRANT = 100_000;
/** Boards come back within half a minute while a club is open; a closed one gets none. */
const REPOST_WATCH_MS = 45_000;

/**
 * Whether the closed club's whole opening grant is accounted for: the chips it
 * held went out of circulation with it, and everything else had already gone
 * that way as the fee of the one game played.
 */
export function closingBooks({ retired, club, tables, events, closed }) {
  const out = retired.reduce((sum, row) => sum + cents(row.amount), 0);
  const left = [
    ...(club?.lifecycle_status === 'retired' ? [] : [`the club reads ${club?.lifecycle_status}`]),
    ...(cents(club?.chip_treasury ?? 0) === 0 ? [] : [`${club.chip_treasury} chips in the bank`]),
    ...(tables.length ? [`${tables.length} open tables`] : []),
    ...(events.length ? [`${events.length} open events`] : []),
  ];
  return {
    granted: cents(OPENING_GRANT),
    retired: out,
    withTheClub: cents(closed),
    left,
    ok: out === cents(OPENING_GRANT) && cents(closed) < out && !left.length,
  };
}

export async function runClosingCase({
  closer,
  players,
  svc,
  rpc,
  engine,
  part,
  step,
  one,
  until,
  sleep,
  openClub,
}) {
  await part('closing a club', async () => {
    const owner = await closer();
    const mine = await svc(
      `clubs?owner_id=eq.${owner.userId}&lifecycle_status=eq.active&select=id,name,description`
    );
    if (!Array.isArray(mine)) throw Error("could not read the closing owner's clubs");
    if (mine.length > 1 || (mine[0] && mine[0].description !== CLOSING_DESCRIPTION))
      throw Error(`the closing owner has clubs that are not his: ${JSON.stringify(mine)}`);
    // A run that died left one open: it is played in and closed like a new one.
    const name = `Cert RH ${Date.now().toString().slice(-8)}`;
    let club = mine[0];
    if (!club) {
      // On the Create A Club screen, as an owner does. When the screen fails that
      // is its own failure, and the club it may have made is still closed below.
      const made = await openClub({ owner, name, description: CLOSING_DESCRIPTION }).then(
        ({ clubId }) => ({ clubId }),
        (error) => ({ clubId: error.clubId, error: String(error?.message ?? error) })
      );
      step(
        'screens: a new owner made his club with Create A Club, with its own picture',
        !made.error,
        made
      );
      club = made.clubId
        ? { id: made.clubId, name }
        : (
            await rpc(owner.token, 'fn_create_club_atomic', {
              p_request_id: randomUUID(),
              p_name: name,
              p_description: CLOSING_DESCRIPTION,
              p_color_theme: 'blue',
              p_is_public: false,
              p_requires_approval: false,
              p_logo_url: null,
            })
          ).body;
    }
    if (!club?.id) throw Error(`the club was not created: ${JSON.stringify(club)}`);
    for (const event of await svc(
      `tournaments?club_id=eq.${club.id}&status=not.in.(COMPLETED,CANCELLED)&name=like.Cert*&select=id`
    ))
      await closeEvent({ svc, rpc, ownerToken: owner.token, id: event.id });
    const people = [players.A, players.B];
    const chips = async (userId) =>
      (await one(`club_members?club_id=eq.${club.id}&user_id=eq.${userId}&select=chip_balance`))
        ?.chip_balance ?? 0;
    const close = () =>
      rpc(owner.token, 'fn_close_played_club', {
        p_club_id: club.id,
        p_confirm_name: club.name,
        p_reason: 'Standalone club certification: closed by its owner',
      });

    for (const who of people) {
      const member = await one(
        `club_members?club_id=eq.${club.id}&user_id=eq.${who.userId}&select=user_id`
      );
      if (!member) await rpc(who.token, 'fn_join_club', { p_club_id: club.id });
      await rpc(owner.token, 'fn_cashier_batch_transfer', {
        p_club_id: club.id,
        p_kind: 'send',
        p_batch_id: randomUUID(),
        p_items: [
          {
            user_id: who.userId,
            amount: CLOSING_FUNDS,
            source: 'club_bank',
            destination: 'player_wallet',
            reason: 'Cashier Send Out',
            op_id: randomUUID(),
          },
        ],
      });
    }
    const funded = await Promise.all(people.map(({ userId }) => chips(userId)));
    step(
      'closing a club: a new club opened and two players were sent chips',
      funded.every((held) => Number(held) >= CLOSING_FUNDS),
      { funded }
    );

    // One real game, so that this is a club that has played.
    const created = await rpc(owner.token, 'fn_create_tournament_request', {
      p_club_id: club.id,
      p_config: standaloneSeatGame('sng'),
      p_request_id: randomUUID(),
      p_actor_id: owner.userId,
    });
    const id = created.body?.tournament_id;
    const tables = id
      ? await svc(`tables?tournament_id=eq.${id}&select=id,status,max_players`)
      : [];
    if (!oneWaitingTable(tables, 2))
      throw Error(`the Heads Up did not open: ${JSON.stringify(created.body)}`);
    for (const [i, who] of people.entries())
      await rpc(who.token, 'fn_take_seat_and_buy_in', {
        p_table_id: tables[0].id,
        p_seat_number: i + 1,
      });
    const status = async () =>
      String((await one(`tournaments?id=eq.${id}&select=status`))?.status).toUpperCase();
    await until(
      'the Heads Up to start',
      async () => (await status()) === 'RUNNING',
      10 * 60_000,
      3000
    );
    const game = play({
      tableId: tables[0].id,
      players: people,
      engine,
      patch: (await import('fast-json-patch')).default,
      actions: ['all_in', 'call', 'check'],
    });
    try {
      await until(
        'the Heads Up to finish',
        async () => {
          game.check();
          return (await status()) === 'COMPLETED';
        },
        20 * 60_000,
        3000
      );
    } finally {
      game.stop();
    }
    await sleep(5000);

    // While a player holds a chip it stays open, and says why.
    const early = (await close()).body;
    step(
      'closing a club: it stays open while a player holds chips, and says so',
      early?.success === false && /Still Hold/.test(String(early?.error)),
      early
    );
    for (const { userId } of people) {
      const held = Number(await chips(userId));
      if (!(held > 0)) continue;
      const back = await rpc(owner.token, 'fn_club_wallet_claim_back', {
        p_club_id: club.id,
        p_from_user_id: userId,
        p_amount: held,
        p_source: 'player_wallet',
        p_destination: 'club_bank',
        p_reason: 'Certification: test chips returned to the club bank',
        p_op_id: randomUUID(),
        p_transaction_id: null,
      });
      if (back.body?.success !== true) throw Error(`chips did not come back: ${back.body?.error}`);
    }
    const check = (await rpc(owner.token, 'fn_played_club_closing_state', { p_club_id: club.id }))
      .body;
    step(
      'closing a club: nothing is in the way, and the owner is told what goes with it',
      check?.applies === true && check?.ready === true && Number(check?.club_chips) > 0,
      check
    );
    const answer = (await close()).body;
    step('closing a club: its owner closed it', answer?.success === true, answer);
    if (answer?.success !== true) return;

    await sleep(REPOST_WATCH_MS);
    const books = closingBooks({
      closed: answer.chips_retired,
      club: await one(`clubs?id=eq.${club.id}&select=lifecycle_status,chip_treasury`),
      retired: await svc(
        `chip_ledger?club_id=eq.${club.id}&category=eq.burn&to_type=eq.chip_retirement&status=eq.posted&select=amount`
      ),
      tables: await svc(
        `tables?club_id=eq.${club.id}&status=neq.closed&is_deleted=eq.false&select=id`
      ),
      events: await svc(
        `tournaments?club_id=eq.${club.id}&status=not.in.(COMPLETED,CANCELLED)&select=id`
      ),
    });
    step(
      'closing a club: every chip is accounted for and no game came back',
      books.ok && Number(check.club_chips) === Number(answer.chips_retired),
      books
    );
    const again = (await close()).body;
    step('closing a club: asked twice, it is closed once', again?.already_retired === true, again);
  });
}

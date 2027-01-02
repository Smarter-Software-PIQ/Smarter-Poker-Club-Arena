// AN OWNER TURNS ON HORSES (owner order, 2027-01-01), a part of
// scripts/ci/standalone-club-case.mjs that is run only when it is asked for.
//
// The standing test club's owner opens a small cash game and turns Horses on
// with a small limit. One player sits down alone. A Horse borrowed from the
// fleet joins with that club's own chips, hands are dealt, the owner turns
// Horses off, the Horse goes home, and every chip is back in the club's bank
// or retired as rake. It is the proof that must pass on production before the
// stage moves from the certificate's own clubs to every club
// (smarter_private.club_horse_stage, migration 20270101202711).
//
// The player checks when it owes nothing, calls one big blind at most and folds
// to more, so no run of cards can empty its chair before the hands are dealt.
import { randomUUID } from 'node:crypto';

export const HORSE_LIMITS = Object.freeze({ horses: 2, chips: 30 });
export const HORSE_GAME = Object.freeze({ sb: 0.05, bb: 0.1 });
export const HORSE_HANDS = 3;
/** The pace is 40 to 90 seconds after the player sits, then the floor's next look. */
const ARRIVAL_MS = 6 * 60_000;
const HANDS_MS = 6 * 60_000;
const HOME_MS = 4 * 60_000;

const cents = (value) => {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n))
    throw Error(`Unreadable amount ${value}`);
  return Math.round(n * 100);
};

/**
 * The limit this run turns Horses on with: what the run needs, plus what Horses already lost this club in the last seven
 * days. Those losses count against any limit (20270102062114), and this club is played many times a day, so without them
 * the certificate would one day be stopped by its own earlier runs. Nought before that migration is installed.
 */
export function runLimit(state) {
  return (cents(HORSE_LIMITS.chips) + cents(state?.lost_7_days ?? 0)) / 100;
}

/**
 * What the player does with a hand: check, call up to one big blind, fold to more. Until 2027-01-02 it was given
 * ['check', 'fold'], and the engine turns a check that owes chips into a call: on the night of January 2 it called a
 * Horse's aces down with three-deuce, lost its five chips in the first hand, and the run waited for hands nobody was left
 * to play. A hand it cannot read is folded.
 */
export function smallCaller(bb) {
  return (state, userId) => {
    const me = state?.players?.find((player) => player.user_id === userId);
    const owes = me ? cents(state.current_bet) - cents(me.bet ?? 0) : Infinity;
    if (owes <= 0) return ['check'];
    return owes <= cents(bb) ? ['call', 'fold'] : ['fold'];
  };
}

/** The most that player can lose in one hand against one other: two big blinds before the flop and one on each street. */
export const WORST_HAND_BB = 5;

/** Null, or why the case was not tried: the doors are not installed, or this club is not offered them. */
export function horsesRefusal(answer) {
  if (answer?.status === 404 || answer?.body?.code === 'PGRST202')
    return 'fn_club_horses_state is not installed yet, so Horses were not tried';
  return answer?.body?.success === true && answer.body.available === true
    ? null
    : `the club is not offered Horses: ${JSON.stringify(answer?.body ?? answer?.status)}`;
}

/**
 * What the bank had out at its worst, from the ledger: everything lent, less
 * everything that had come home, leg by leg. It can never pass the limit.
 */
export function worstLent(legs) {
  let out = 0;
  let worst = 0;
  for (const leg of legs) {
    out += leg.category === 'horse_funding' ? cents(leg.amount) : -cents(leg.amount);
    worst = Math.max(worst, out);
  }
  return worst;
}

/** The bank and the player together lost exactly the rake, and the owner's figure is the bank's own change. */
export function horseBooks({ bankBefore, walletBefore, state, walletAfter, hands, horseWallets }) {
  const rake = hands.reduce((sum, hand) => sum + cents(hand.rake_amount), 0);
  const jackpot = hands.reduce((sum, hand) => sum + cents(hand.bbj_amount), 0);
  const before = cents(bankBefore) + cents(walletBefore);
  const after = cents(state.bank) + cents(walletAfter);
  const left = horseWallets.reduce((sum, row) => sum + cents(row.chip_balance), 0);
  return {
    before,
    after,
    rake,
    jackpot,
    left,
    result: cents(state.result),
    ok:
      jackpot === 0 &&
      left === 0 &&
      after === before - rake &&
      cents(state.result) === cents(state.bank) - cents(bankBefore),
  };
}

/**
 * play is standalone-club-case.mjs's own; closeGame(kind, id) is the owner's
 * game manager. Returns null, or why the case was not tried.
 */
export async function runHorsesCase({
  clubId,
  players,
  svc,
  rpc,
  engine,
  patch,
  play,
  part,
  step,
  one,
  until,
  closeGame,
}) {
  const owner = players.owner;
  const alone = players.A;
  const ask = () => rpc(owner.token, 'fn_club_horses_state', { p_club_id: clubId });
  const unknown = horsesRefusal(await ask());
  if (unknown) return unknown;

  const since = new Date().toISOString();
  let worstRisk = 0;
  const state = async () => {
    const { body } = await ask();
    if (body?.success !== true)
      throw Error(`the owner's Horses could not be read: ${JSON.stringify(body)}`);
    worstRisk = Math.max(worstRisk, cents(body.at_risk));
    return body;
  };
  let limit = HORSE_LIMITS.chips;
  const set = (enabled) =>
    rpc(owner.token, 'fn_club_horses_set', {
      p_club_id: clubId,
      p_enabled: enabled,
      p_max_horses: HORSE_LIMITS.horses,
      p_max_chips: limit,
    });
  const wallet = async () =>
    (await one(`club_members?club_id=eq.${clubId}&user_id=eq.${alone.userId}&select=chip_balance`))
      ?.chip_balance;
  const seatsAt = async (tableId) => {
    const rows = await svc(
      `table_seats?table_id=eq.${tableId}&left_at=is.null&select=user_id,seat_number,occupancy_id,stack`
    );
    if (!Array.isArray(rows)) throw Error('could not read the seats');
    return rows;
  };

  // Whoever has a record in the test club and is not one of its own accounts was borrowed: a borrowed Horse's row
  // carries no flag that says so.
  const ours = Object.values(players).map((who) => who.userId);
  const borrowed = `club_members?club_id=eq.${clubId}&user_id=not.in.(${ours.join(',')})`;

  await part('horses', async () => {
    let tableId = null;
    let game = null;
    let dealt = false;
    const first = await state();
    limit = runLimit(first);
    const walletBefore = await wallet();
    // Whatever happens below, Horses end off, the player ends out of the chair and the game ends closed.
    const putAway = async () => {
      const off = await set(false);
      const home = await until(
        'the Horses to go home',
        async () => {
          const now = await state();
          return Number(now.playing) === 0 && cents(now.chips_out) === 0 ? now : null;
        },
        HOME_MS,
        3000
      ).catch(() => null);
      game?.stop();
      if (tableId) {
        await until(
          'the player to leave',
          async () => {
            const mine = (await seatsAt(tableId)).find((seat) => seat.user_id === alone.userId);
            if (!mine) return true;
            await engine(
              alone.token,
              '/leave-occupancy',
              { tableId, seatNumber: mine.seat_number, occupancyId: mine.occupancy_id },
              5000
            ).catch(() => {});
            return null;
          },
          HOME_MS,
          3000
        ).catch(() => {});
        await closeGame('table', tableId);
      }
      return { off: off.body, home };
    };

    let away;
    try {
      const made = await rpc(owner.token, 'fn_cash_game_create', {
        p_club_id: clubId,
        p_template: 'classic',
        p_variant: 'NLH',
        p_sb: HORSE_GAME.sb,
        p_bb: HORSE_GAME.bb,
        p_handedness: 6,
        p_overrides: {},
        p_name: 'Cert RH Horses',
        p_must_move: false,
      });
      tableId = made.body?.table_id ?? null;
      const table = tableId
        ? await one(`tables?id=eq.${tableId}&select=min_buy_in,max_buy_in`)
        : null;
      step('horses: the owner opened a small cash game', !!table, table ?? made.body);
      if (!table) return;

      const on = await set(true);
      step(
        'horses: the owner turned them on with a small limit',
        on.body?.success === true &&
          on.body.enabled === true &&
          cents(on.body.max_chips) === cents(limit),
        on.body
      );
      if (on.body?.enabled !== true) return;

      const seat = await rpc(alone.token, 'atomic_table_buyin', {
        p_user_id: alone.userId,
        p_table_id: tableId,
        p_seat_number: 1,
        p_amount: Number(table.min_buy_in),
        p_auto_rebuy: false,
        p_club_id: clubId,
        p_idempotency_key: randomUUID(),
      });
      step(
        'horses: one player sat down alone',
        seat.status < 300,
        seat.status < 300 ? null : seat.body
      );
      if (seat.status >= 300) return;
      game = play({
        tableId,
        players: [alone],
        engine,
        patch,
        actions: smallCaller(HORSE_GAME.bb),
      });

      const came = await until(
        'a Horse to join',
        async () => {
          game.check();
          const others = (await seatsAt(tableId)).filter((row) => row.user_id !== alone.userId);
          const now = await state(); // after the seats, so it has counted whoever is in them
          return others.length ? { others: others.length, now } : null;
        },
        ARRIVAL_MS,
        3000
      );
      step(
        "horses: one joined the player, with the club bank's own chips",
        Number(came.now.playing) >= 1 &&
          cents(came.now.chips_out) > 0 &&
          cents(came.now.bank) === cents(first.bank) - cents(came.now.chips_out),
        came
      );

      await until(
        `${HORSE_HANDS} hands to be dealt and settled`,
        async () => {
          game.check();
          await state();
          const rows = await svc(
            `hand_history?table_id=eq.${tableId}&ended_at=not.is.null&select=hand_number`
          );
          return Array.isArray(rows) && rows.length >= HORSE_HANDS;
        },
        HANDS_MS,
        3000
      );
      dealt = true;
      step(`horses: ${HORSE_HANDS} hands were dealt`, true);
    } finally {
      away = await putAway();
    }

    step(
      'horses: the owner turned them off and every one went home',
      away.off?.success === true && away.off.enabled === false && !!away.home,
      away
    );
    if (!tableId || !away.home) return;

    let books;
    let legs = [];
    await until(
      'every chip to be back',
      async () => {
        const horseWallets = await svc(
          `${borrowed}&select=user_id,chip_balance,membership_lifecycle_status`
        );
        const hands = await svc(
          `hand_history?table_id=eq.${tableId}&select=rake_amount,bbj_amount`
        );
        if (!Array.isArray(horseWallets) || !Array.isArray(hands))
          throw Error('could not read the books');
        const staying = horseWallets.filter((row) => row.membership_lifecycle_status === 'active');
        books = {
          ...horseBooks({
            bankBefore: first.bank,
            walletBefore,
            state: await state(),
            walletAfter: await wallet(),
            hands,
            horseWallets,
          }),
          staying: staying.length,
        };
        return books.ok && !staying.length;
      },
      90_000,
      3000
    ).catch((error) => (books ??= { ok: false, error: String(error?.message || error) }));
    step(
      'horses: every chip is back in the club bank or retired as rake, and no Horse is still a member',
      books.ok && books.staying === 0,
      books
    );

    const ids = (await svc(`${borrowed}&select=user_id`)).map((row) => row.user_id);
    if (ids.length) {
      const read = (filter) =>
        svc(
          `chip_ledger?club_id=eq.${clubId}&created_at=gte.${encodeURIComponent(since)}&${filter}` +
            '&select=category,amount,created_at'
        );
      legs = [
        ...(await read(`category=eq.horse_funding&to_entity_id=in.(${ids.join(',')})`)),
        ...(await read(`category=eq.club_bank_claim&from_entity_id=in.(${ids.join(',')})`)),
      ].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    }
    // Two promises: this run never had more out than it asked for, and what counts never passed the limit as set.
    const needed = cents(HORSE_LIMITS.chips);
    step(
      'horses: the limit was never passed',
      dealt && legs.length > 0 && worstLent(legs) <= needed && worstRisk <= cents(limit),
      { needed, limit: cents(limit), worstLent: worstLent(legs), worstRisk, legs: legs.length }
    );
  });
  return null;
}

/**
 * For the emptying of the standing club, before and after every run: whatever a
 * run that died left on is turned off, and the club is not emptied until the
 * last Horse has brought its chips back. Nothing to do is a pass.
 */
export async function putHorsesAway({ rpc, ownerToken, clubId, note, sleep, tries = 80 }) {
  const ask = () => rpc(ownerToken, 'fn_club_horses_state', { p_club_id: clubId });
  let answer = await ask();
  if (horsesRefusal(answer) && !Number(answer?.body?.playing)) return true;
  if (answer.body.enabled)
    await rpc(ownerToken, 'fn_club_horses_set', {
      p_club_id: clubId,
      p_enabled: false,
      p_max_horses: null,
      p_max_chips: null,
    });
  for (let i = 0; i < tries; i += 1) {
    answer = await ask();
    if (answer.body?.enabled === false && Number(answer.body.playing) === 0) break;
    await sleep(3000);
  }
  const ok = answer.body?.enabled === false && Number(answer.body.playing) === 0;
  note('Horses are off and every one went home', ok, answer.body);
  return ok;
}

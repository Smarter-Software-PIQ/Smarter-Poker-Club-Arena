// AN OWNER TURNS ON HORSES (owner order, 2027-01-01), a part of
// scripts/ci/standalone-club-case.mjs that is run only when it is asked for.
//
// The standing test club's owner opens a small four-handed cash game and turns
// Horses on with a limit that covers one. One player sits down alone. A Horse
// borrowed from the fleet joins with that club's own chips and hands are dealt.
// A second one is refused, and the owner is told it is his limit. He raises it,
// and the second sits down. Another player takes the last chair, and one Horse
// gives its own up. The owner turns Horses off, they go home, and every chip is
// back in the club's bank or retired as rake. It is the proof that had to pass
// on production before the stage moved from the certificate's own clubs to
// every club (smarter_private.club_horse_stage, migration 20270101202711).
//
// Four chairs, because a chair is always kept open where there are three or
// more: two Horses and a player fill a four-handed table but for one. Hold'em is
// offered with six and nine only, so the game is short deck, which Horses play.
//
// NOT PLAYED HERE: a Horse that goes broke. Nobody can make that happen in a
// few hands without taking a Horse's whole stack, so it is run on PostgreSQL:
// tests/unit/anOwnerBorrowsHorses.pg.test.ts (a rebuy inside the limit and one
// past it) and aBorrowedHorseSurvivesAnEngineUpdate.pg.test.ts.
//
// The players check when they owe nothing. Until the hands this case needs are
// dealt the first one also calls one big blind at most, which costs at worst
// half a chip a hand. After that, through the long waits, both fold to any bet,
// so only their blinds are spent. Each sits down with all it holds.
import { randomUUID } from 'node:crypto';

/** Two at once, and how many of the table's largest buy-ins each limit covers: one Horse, then both. */
export const HORSE_LIMITS = Object.freeze({ horses: 2, one: 1.25, both: 2.5 });
export const HORSE_GAME = Object.freeze({ variant: 'SHORT_DECK', seats: 4, sb: 0.05, bb: 0.1 });
export const HORSE_HANDS = 3;
/** The pace is 40 to 90 seconds after the player sits, then the floor's next look. */
const ARRIVAL_MS = 6 * 60_000;
/** The next one may come 2 to 4 minutes after the last, so its refusal can take as long. */
const NEXT_MS = 7 * 60_000;
const GIVES_WAY_MS = 4 * 60_000;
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
export function runLimit(state, needed) {
  return (cents(needed) + cents(state?.lost_7_days ?? 0)) / 100;
}

/**
 * What the player does with a hand: check, call up to one big blind, fold to more. Until 2027-01-02 it was given
 * ['check', 'fold'], and the engine turns a check that owes chips into a call: on the night of January 2 it called a
 * Horse's aces down with three-deuce, lost its five chips in the first hand, and the run waited for hands nobody was left
 * to play. A hand it cannot read is folded, and so is every bet once calls()
 * says no.
 */
export function smallCaller(bb, calls = () => true) {
  return (state, userId) => {
    const me = state?.players?.find((player) => player.user_id === userId);
    const owes = me ? cents(state.current_bet) - cents(me.bet ?? 0) : Infinity;
    if (owes <= 0) return ['check'];
    return owes <= cents(bb) && calls() ? ['call', 'fold'] : ['fold'];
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

/** The bank and the players together lost exactly the rake, and the owner's figure is the bank's own change. */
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
  const second = players.B;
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
  let limit = null;
  const set = (enabled) =>
    rpc(owner.token, 'fn_club_horses_set', {
      p_club_id: clubId,
      p_enabled: enabled,
      p_max_horses: HORSE_LIMITS.horses,
      p_max_chips: limit,
    });
  const people = [alone, second];
  const held = async (who) =>
    cents(
      (await one(`club_members?club_id=eq.${clubId}&user_id=eq.${who.userId}&select=chip_balance`))
        ?.chip_balance
    ) / 100;
  /** What both players hold between them. */
  const wallet = async () => {
    let total = 0;
    for (const who of people) total += cents(await held(who));
    return total / 100;
  };
  const seatsAt = async (tableId) => {
    const rows = await svc(
      `table_seats?table_id=eq.${tableId}&left_at=is.null&select=user_id,seat_number,occupancy_id,stack`
    );
    if (!Array.isArray(rows)) throw Error('could not read the seats');
    return rows;
  };
  const horsesAt = async (tableId) =>
    (await seatsAt(tableId)).filter((row) => !people.some((who) => who.userId === row.user_id));

  // Whoever has a record in the test club and is not one of its own accounts was borrowed: a borrowed Horse's row
  // carries no flag that says so.
  const ours = Object.values(players).map((who) => who.userId);
  const borrowed = `club_members?club_id=eq.${clubId}&user_id=not.in.(${ours.join(',')})`;

  await part('horses', async () => {
    let tableId = null;
    const games = [];
    const check = () => games.forEach((game) => game.check());
    let needed = 0;
    let dealt = false;
    const first = await state();
    const walletBefore = await wallet();
    // Whatever happens below, Horses end off, the players end out of their chairs and the game ends closed.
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
      games.forEach((game) => game.stop());
      if (tableId) {
        await until(
          'the players to leave',
          async () => {
            const seats = await seatsAt(tableId);
            const still = people.filter((who) => seats.some((seat) => seat.user_id === who.userId));
            for (const who of still) {
              const mine = seats.find((seat) => seat.user_id === who.userId);
              await engine(
                who.token,
                '/leave-occupancy',
                { tableId, seatNumber: mine.seat_number, occupancyId: mine.occupancy_id },
                5000
              ).catch(() => {});
            }
            return still.length ? null : true;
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
        p_variant: HORSE_GAME.variant,
        p_sb: HORSE_GAME.sb,
        p_bb: HORSE_GAME.bb,
        p_handedness: HORSE_GAME.seats,
        p_overrides: {},
        p_name: 'Cert RH Horses',
        p_must_move: false,
      });
      tableId = made.body?.table_id ?? null;
      const table = tableId
        ? await one(`tables?id=eq.${tableId}&select=min_buy_in,max_buy_in,max_players`)
        : null;
      const small = Number(table?.max_players) === HORSE_GAME.seats && Number(table.max_buy_in) > 0;
      step('horses: the owner opened a small four-handed cash game', small, table ?? made.body);
      if (!small) return;
      const allow = async (buyIns) => {
        needed = Number(table.max_buy_in) * buyIns;
        limit = runLimit(first, needed);
        const answer = await set(true);
        return {
          body: answer.body,
          ok:
            answer.body?.success === true &&
            answer.body.enabled === true &&
            cents(answer.body.max_chips) === cents(limit),
        };
      };
      const sit = async (who, seatNumber) =>
        rpc(who.token, 'atomic_table_buyin', {
          p_user_id: who.userId,
          p_table_id: tableId,
          p_seat_number: seatNumber,
          p_amount: Math.min(Number(table.max_buy_in), await held(who)),
          p_auto_rebuy: false,
          p_club_id: clubId,
          p_idempotency_key: randomUUID(),
        });
      const plays = (who) =>
        games.push(
          play({
            tableId,
            players: [who],
            engine,
            patch,
            actions: smallCaller(HORSE_GAME.bb, () => !dealt),
          })
        );

      const on = await allow(HORSE_LIMITS.one);
      step('horses: the owner turned them on with a limit that covers one', on.ok, on.body);
      if (on.body?.enabled !== true) return;

      const seat = await sit(alone, 1);
      step(
        'horses: one player sat down alone',
        seat.status < 300,
        seat.status < 300 ? null : seat.body
      );
      if (seat.status >= 300) return;
      plays(alone);

      const came = await until(
        'a Horse to join',
        async () => {
          check();
          const others = await horsesAt(tableId);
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
          check();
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

      const full = await until(
        'the next Horse to be refused by the limit',
        async () => {
          check();
          const now = await state();
          return now.waiting_for === 'limit' ? now : null;
        },
        NEXT_MS,
        3000
      );
      step(
        'horses: the limit kept the next one away, and the owner is told it is his limit',
        Number(full.playing) === 1 && (await horsesAt(tableId)).length === 1,
        full
      );

      const more = await allow(HORSE_LIMITS.both);
      step('horses: the owner raised the limit to cover both', more.ok, more.body);
      const both = await until(
        'the second Horse to join',
        async () => {
          check();
          const others = await horsesAt(tableId);
          const now = await state();
          return others.length === 2 && Number(now.playing) === 2 ? now : null;
        },
        NEXT_MS,
        3000
      );
      step(
        "horses: two played at once, with the club bank's own chips",
        cents(both.bank) === cents(first.bank) - cents(both.chips_out),
        both
      );

      // One chair is left. A person takes it, and the table has none open until a Horse gives its own up.
      const taken = (await seatsAt(tableId)).map((row) => Number(row.seat_number));
      const open = Array.from({ length: HORSE_GAME.seats }, (_, i) => i + 1).find(
        (number) => !taken.includes(number)
      );
      const last = await sit(second, open);
      step(
        'horses: another player took the last chair',
        last.status < 300,
        last.status < 300 ? { seat: open } : last.body
      );
      if (last.status >= 300) return;
      plays(second);
      const room = await until(
        'a Horse to give its chair up',
        async () => {
          check();
          const others = await horsesAt(tableId);
          const now = await state();
          return others.length === 1 && Number(now.playing) === 1 ? now : null;
        },
        GIVES_WAY_MS,
        3000
      );
      const seated = (await seatsAt(tableId)).map((row) => row.user_id);
      step(
        'horses: one gave its chair up, and both players are still in theirs',
        people.every((who) => seated.includes(who.userId)),
        { seated: seated.length, playing: room.playing }
      );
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
    const most = cents(needed);
    step(
      'horses: the limit was never passed',
      dealt && legs.length > 0 && worstLent(legs) <= most && worstRisk <= cents(limit),
      { most, limit: cents(limit), worstLent: worstLent(legs), worstRisk, legs: legs.length }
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

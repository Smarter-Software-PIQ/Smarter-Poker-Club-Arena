// BORROWED HORSES IN A SIT & GO (owner order, 2027-01-02), a part of scripts/ci/standalone-club-case.mjs.
//
// The standing test club's owner turns Horses on for events, one at a time, and opens two three-handed Sit & Gos. Two
// players register for the first, a Horse takes the last place with an entry the club's bank paid, and the engine starts
// it. While it is played another player registers alone for the second, and a Horse joins when the first is over. Then the
// owner turns Horses off: that Horse goes home with its entry before the start and its player keeps the place. The player
// leaves and is paid back, the owner closes the empty game, and every chip is counted.
//
// A Sit & Go for three or more is entered by registering, as in the app, and has no table until the engine starts it. Only
// a Heads Up and a Spin are entered by taking a seat (fn_ca_tournament_recorded_seat_first).
//
// It is the proof that has to pass on production before smarter_private.club_horse_stage.events_stage leaves
// 'certification' (migration 20270102073255). Every other way in and out is played on production's schema:
// scripts/ci/test-borrowed-horses-in-events-on-production-schema.py.
//
// One at a time, because a second Horse would fill the game that must not start.
import { randomUUID } from 'node:crypto';
import {
  ENTRY_CENTS,
  FEE_CENTS,
  callOffEvent,
  cents,
  leaveEvent,
  standaloneSeatGame,
  tournamentBooks,
} from './standalone-club-case.mjs';
import { runLimit } from './standalone-club-horses-case.mjs';

const SEATS = 3;
/** A Horse comes 20 to 45 seconds after the first player, in two looks of the engine ten seconds apart. */
const ARRIVAL_MS = 4 * 60_000;
const START_MS = 3 * 60_000;
const FINISH_MS = 8 * 60_000;
const HOME_MS = 60_000;

/** What the owner's form sends for a Sit & Go for three. */
export const horseSitAndGo = (name, now = Date.now()) => ({
  ...standaloneSeatGame('sng', now),
  name,
  maxPlayers: SEATS,
  minPlayers: SEATS,
  tableSize: SEATS,
});

/** Null, or why it was not tried: the database part is not installed, or this club is not offered it. */
export function horseEventsRefusal(answer) {
  const body = answer?.body;
  if (body?.success !== true)
    return `Horses in events could not be read: ${JSON.stringify(body ?? answer?.status)}`;
  if (body.events_available === undefined)
    return 'fn_club_horses_set_events is not installed yet, so Horses in events were not tried';
  return body.events_available === true
    ? null
    : 'the club is not offered Horses in events, so they were not tried';
}

export async function runHorseEventsCase({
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
  createEvent,
  closeGame,
}) {
  const owner = players.owner;
  const { A, B, C } = players;
  const ask = () => rpc(owner.token, 'fn_club_horses_state', { p_club_id: clubId });
  const first = await ask();
  const unknown = horseEventsRefusal(first);
  if (unknown) return unknown;

  const bank = cents(first.body.bank);
  const limit = runLimit(first.body, (2 * ENTRY_CENTS) / 100);
  let worstRisk = 0;
  const state = async () => {
    const { body } = await ask();
    if (body?.success !== true)
      throw Error(`the owner's Horses could not be read: ${JSON.stringify(body)}`);
    worstRisk = Math.max(worstRisk, cents(body.at_risk));
    return body;
  };
  const wallet = async (who) =>
    (await one(`club_members?club_id=eq.${clubId}&user_id=eq.${who.userId}&select=chip_balance`))
      ?.chip_balance;
  const event = (id) => one(`tournaments?id=eq.${id}&select=status,prize_pool,total_rake,ended_at`);
  const statusOf = async (id) => String((await event(id))?.status).toUpperCase();
  const ours = Object.values(players).map((who) => who.userId);
  const inIt = async (id) => {
    const rows = await svc(
      `tournament_players?tournament_id=eq.${id}&status=in.(registered,playing)&select=user_id`
    );
    if (!Array.isArray(rows)) throw Error('could not read who is in the Sit & Go');
    return rows.map((row) => row.user_id);
  };
  const horsesIn = async (id) => (await inIt(id)).filter((user) => !ours.includes(user));
  const turnOff = async () => {
    const off = await rpc(owner.token, 'fn_club_horses_set', {
      p_club_id: clubId,
      p_enabled: false,
      p_max_horses: null,
      p_max_chips: null,
    });
    return off.body;
  };

  await part('Horses in events', async () => {
    const began = Date.now();
    const events = [];
    let game = null;
    let isOff = false;
    try {
      const on = await rpc(owner.token, 'fn_club_horses_set', {
        p_club_id: clubId,
        p_enabled: true,
        p_max_horses: 1,
        p_max_chips: limit,
      });
      const also = await rpc(owner.token, 'fn_club_horses_set_events', {
        p_club_id: clubId,
        p_enabled: true,
      });
      const ready = on.body?.enabled === true && also.body?.events_enabled === true;
      step('Horses in events: the owner turned them on', ready, { on: on.body, also: also.body });
      if (!ready) return;

      const open = async (name) => {
        const id = await createEvent(`Horses in events, ${name}`, horseSitAndGo(`Cert RH ${name}`));
        if (id) events.push(id);
        return id;
      };
      const enters = async (id, who) => {
        const { status, body } = await rpc(who.token, 'fn_register_for_tournament_request', {
          p_tournament_id: id,
          p_request_id: randomUUID(),
        });
        if (body?.ok !== true)
          throw Error(`a player could not register: ${JSON.stringify(body ?? status)}`);
      };

      const plays = await open('Horse Plays');
      if (!plays) return;
      await enters(plays, A);
      await enters(plays, B);
      await until(
        'a Horse to take the last place',
        async () => (await horsesIn(plays)).length === 1,
        ARRIVAL_MS,
        3000
      );
      const lent = await state();
      step(
        "Horses in events: one took the last place, and the club's bank paid its entry",
        cents(lent.bank) === bank - ENTRY_CENTS && cents(lent.chips_out) === ENTRY_CENTS,
        lent
      );
      const before = { A: await wallet(A), B: await wallet(B), bank: lent.bank };
      const table = await until(
        'the engine to start the Sit & Go and open its table',
        async () =>
          (await statusOf(plays)) === 'RUNNING' &&
          (await one(`tables?tournament_id=eq.${plays}&status=neq.closed&select=id`)),
        START_MS,
        2000
      );
      game = play({
        tableId: table.id,
        players: [A, B],
        engine,
        patch,
        actions: ['all_in', 'call', 'check'],
      });
      const waits = await open('Horse Waits');
      if (!waits) return;
      const alone = await wallet(C);
      await enters(waits, C);

      const over = await until(
        'the Sit & Go to finish',
        async () => {
          game.check();
          await state();
          const row = await event(plays);
          return String(row?.status).toUpperCase() === 'COMPLETED' && row.ended_at ? row : null;
        },
        FINISH_MS,
        3000
      );
      game.stop();
      step('Horses in events: it was played to the end', game.hands.length > 0, {
        hands: game.hands,
      });
      const entrants = await svc(
        `tournament_players?tournament_id=eq.${plays}&select=user_id,position,prize`
      );
      const won = entrants.some((row) => Number(row.position) === 1 && !ours.includes(row.user_id));
      const came = won ? cents(over.prize_pool) : 0;

      await until(
        'a Horse to join the player who waits',
        async () => (await horsesIn(waits)).length === 1,
        ARRIVAL_MS,
        3000
      );
      const waiting = await state();
      // The bank now has everything back but this one's entry, so the first game's books can be closed.
      const books = tournamentBooks({
        event: over,
        entrants,
        escrow: await one(
          `tournament_escrow?tournament_id=eq.${plays}&select=prize_balance,bounty_balance,fee_balance`
        ),
        before,
        after: {
          A: await wallet(A),
          B: await wallet(B),
          bank: (cents(waiting.bank) + ENTRY_CENTS) / 100,
        },
        players: SEATS,
        fee: FEE_CENTS,
      });
      step('Horses in events: it paid the whole prize once, to whoever won', books.ok, {
        ...books,
        won,
      });
      step(
        'Horses in events: another joined the player who waits for a full game',
        cents(waiting.chips_out) === ENTRY_CENTS && Number(waiting.events_waiting) === 1,
        waiting
      );

      const off = await turnOff();
      isOff = off?.enabled === false;
      let left;
      await until(
        'the Horse that waits to go home',
        async () => {
          left = {
            now: await state(),
            inside: await inIt(waits),
            status: await statusOf(waits),
          };
          return Number(left.now.playing) === 0 && left.inside.length === 1;
        },
        HOME_MS,
        2000
      ).catch(() => {});
      step(
        'Horses in events: the owner turned them off, it went home with its entry, and its player kept the place',
        isOff &&
          Number(left.now.playing) === 0 &&
          cents(left.now.bank) === bank - ENTRY_CENTS + came &&
          left.inside.length === 1 &&
          left.inside[0] === C.userId &&
          left.status === 'REGISTERING',
        { off, ...left }
      );

      // An owner may close only an empty game, so its player leaves it first, as in the app.
      const gone = (await leaveEvent(rpc, C, waits)).body;
      const after = await wallet(C);
      step(
        'Horses in events: its player left the game that never filled and was paid back',
        gone?.ok === true && cents(after) === cents(alone),
        { gone, before: alone, after }
      );
      const closed = (await closeGame('tournament', waits)).body;
      step(
        'Horses in events: the owner closed the empty game',
        closed?.ok === true && (await statusOf(waits)) === 'CANCELLED',
        closed
      );

      const members = await svc(
        `club_members?club_id=eq.${clubId}&user_id=not.in.(${ours.join(',')})&select=user_id,chip_balance,membership_lifecycle_status`
      );
      const last = await state();
      step(
        "Horses in events: the owner's result is what the bank gained or lost, and no Horse is still a member",
        cents(last.bank) - bank === came - ENTRY_CENTS &&
          cents(last.result) === came - ENTRY_CENTS &&
          members.every(
            (row) => cents(row.chip_balance) === 0 && row.membership_lifecycle_status !== 'active'
          ),
        { bank: last.bank, result: last.result, staying: members.length, came }
      );
      step('Horses in events: the limit was never passed', worstRisk <= cents(limit), {
        worstRisk,
        limit,
        seconds: Math.round((Date.now() - began) / 1000),
      });
    } finally {
      // Whatever happened, Horses end off and no game is left open. One that is being played ends by itself.
      game?.stop();
      if (!isOff) await turnOff();
      await rpc(owner.token, 'fn_club_horses_set_events', { p_club_id: clubId, p_enabled: false });
      for (const id of events)
        if (['REGISTERING', 'ANNOUNCED'].includes(await statusOf(id)))
          await callOffEvent({
            svc,
            rpc,
            ownerToken: owner.token,
            players: Object.values(players),
            id,
          });
    }
  });
  return null;
}

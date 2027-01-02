// ONE STANDALONE CLUB FROM START TO FINISH (2026-12-31).
// node scripts/ci/certify-rabbit-hunt.mjs --standalone-club
//
// Runs in one standing private club outside every union, with the same reserved
// accounts every time, funded by the club's own opening grant and emptied at the
// end of every run (standing-certification-club.mjs).
// The owner opens a cash game and a tournament through the owner's own doors,
// three players play both to the end and take their chips off the table, the
// chips are counted to the cent, and the owner's screens open in a browser.
// Each part records its own verdict, so a failed run names what failed.
//
// What the owner can do besides (a player's cash out, high stakes, recurring
// tournaments, images) is standalone-club-owner-case.mjs, run from here.
import { randomUUID } from 'node:crypto';
import { assertFixtureHands } from './cash-fixture-stop.mjs';
import { standingRefusal } from './standing-certification-club.mjs';

export const STANDALONE_ROLES = Object.freeze(['A', 'B', 'C']);
export const CASH_HANDS = 3;
export const ENTRY_CENTS = 100;
export const FEE_CENTS = 10;
export const HEADS_UP_FEE_CENTS = 5;
const START_DELAY_MS = 2 * 60_000;
const START_DEADLINE_MS = 10 * 60_000;
const FINISH_DEADLINE_MS = 25 * 60_000;

export const cents = (value) => {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n))
    throw Error(`Unreadable amount ${value}`);
  return Math.round(n * 100);
};

const chicagoClock = (now) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);

/**
 * WHEN EACH KIND OF GAME MAY BE OPENED AND PLAYED TO ITS END, on the Chicago
 * clock, from the first time to the last. The database decides this
 * (smarter_private.daily_window_policy, server/src/maintenance/dailyWindow.ts):
 * a timed event starts from 6:00 AM to 11:00 PM, nobody enters a Heads Up or a
 * Spin from 3:00 to 6:00 AM, and the last hand is at 3:58. Each time here leaves
 * room for the start to come and for the game to end. Cash, chips, roles,
 * screens and everything else has no hours.
 */
export const OPEN_HOURS = Object.freeze({
  // It starts a few minutes after it is made.
  timed: ['06:00', '22:45'],
  // Midway's kinds are made to start within the hour, and closed unplayed.
  hourAhead: ['06:00', '22:00'],
  // Through midnight: 40 minutes are left before the last hand.
  seat: ['06:00', '02:30'],
});

export function isOpen(kind, now = new Date()) {
  const [first, last] = OPEN_HOURS[kind];
  const at = chicagoClock(now);
  return first < last ? at >= first && at < last : at >= first || at < last;
}

/**
 * What a run says that left something out for the hour. It is no certificate of
 * the whole club: nothing is kept as passed and no alert is closed by it.
 */
export const partialReason = (leftOut) =>
  leftOut.length
    ? `every part that can run at this hour passed; tournaments are closed (left out: ${leftOut.join(', ')})`
    : null;

/** A run asked for one part says so, and is never counted as a certificate of the whole club. */
export const ONLY_HORSES = 'horses';

/**
 * Whether this run may start: null, or the reason it creates nothing. No hour is one. Until 2027-01-02 every
 * run from 10 PM to 6 AM stood down whole because tournaments are closed, so the engine updates of 10 PM,
 * 1 AM and 4 AM were certified by nothing.
 */
export async function standaloneRefusal(svcRpc) {
  const rules = await standingRefusal(svcRpc);
  if (rules) return rules;
  if ((await svcRpc('fn_platform_frozen', {})) !== false)
    return 'the platform is frozen, or its freeze could not be read';
  return null;
}

/** What the owner's Create Event form sends for a small one-table freezeout. */
export function standaloneTournament(now = Date.now()) {
  return {
    name: 'Cert RH Freezeout',
    type: 'mtt',
    gameVariant: 'NLH',
    buyIn: ENTRY_CENTS / 100,
    startingStack: 300,
    maxPlayers: null,
    minPlayers: 3,
    tableSize: 9,
    blindStructure: [
      [25, 50],
      [50, 100],
      [100, 200],
      [200, 400],
      [400, 800],
      [800, 1600],
    ].map(([smallBlind, bigBlind], i) => ({
      level: i + 1,
      smallBlind,
      bigBlind,
      ante: 0,
      durationMinutes: 5,
    })),
    payoutStructure: [{ place: 1, percentage: 100 }],
    payoutPercent: 10,
    guaranteedPrize: 0,
    lateRegistrationLevels: 1,
    startTime: new Date(now + START_DELAY_MS).toISOString(),
    isRebuy: false,
    isReentry: false,
    isPrivate: false,
    authorizedToRegister: false,
  };
}

/** What the same form sends for a Heads Up ('sng') or a Spin ('spin'): entered by taking a seat. */
export function standaloneSeatGame(type, now = Date.now()) {
  const seats = type === 'spin' ? 3 : 2;
  return {
    ...standaloneTournament(now),
    name: type === 'spin' ? 'Cert RH Spin' : 'Cert RH Heads Up',
    type,
    maxPlayers: seats,
    minPlayers: seats,
    tableSize: seats,
    lateRegistrationLevels: 0,
    spinType: type === 'spin' ? 'standard' : null,
  };
}

/**
 * Whether the owner's door opens a table with the game (#15344), asked with an
 * event that does not exist, so nothing is written. Null, or why it is unknown.
 */
export async function seatGameRefusal(svcRpc) {
  const answer = await svcRpc('fn_ca_open_seat_first_table', { p_tournament_id: randomUUID() });
  return answer === null
    ? null
    : 'fn_ca_open_seat_first_table is not installed yet, so the Heads Up and Spin were not tried';
}

/** Exactly one table, waiting, with the game's own number of seats. */
export function oneWaitingTable(tables, seats) {
  return (
    Array.isArray(tables) &&
    tables.length === 1 &&
    tables[0].status === 'waiting' &&
    Number(tables[0].max_players) === seats
  );
}

/** The players' wallets after cash play: the money they brought, less exactly the recorded rake. */
export function cashBooks({ before, after, hands }) {
  const rake = hands.reduce((sum, hand) => sum + cents(hand.rake_amount), 0);
  const jackpot = hands.reduce((sum, hand) => sum + cents(hand.bbj_amount), 0);
  const total = (wallets) => Object.values(wallets).reduce((sum, chips) => sum + cents(chips), 0);
  return {
    rake,
    jackpot,
    before: total(before),
    after: total(after),
    ok: jackpot === 0 && total(after) === total(before) - rake,
  };
}

/** One winner, the whole pool paid, one fee per entry, nothing left in escrow. */
export function tournamentBooks({
  event,
  entrants,
  escrow,
  before,
  after,
  players = STANDALONE_ROLES.length,
  fee = FEE_CENTS,
  guarantee = 0,
}) {
  const total = (wallets) => Object.values(wallets).reduce((sum, chips) => sum + cents(chips), 0);
  // The bank makes up what the entries leave short of a guarantee.
  const pool = Math.max(entrants.length * (ENTRY_CENTS - fee), guarantee);
  const paid = entrants.reduce((sum, entrant) => sum + cents(entrant.prize ?? 0), 0);
  const winners = entrants.filter((entrant) => Number(entrant.position) === 1);
  return {
    pool,
    paid,
    fees: cents(event.total_rake),
    before: total(before),
    after: total(after),
    ok:
      entrants.length === players &&
      winners.length === 1 &&
      cents(winners[0].prize ?? 0) === pool &&
      paid === pool &&
      cents(event.prize_pool) === pool &&
      cents(event.total_rake) === entrants.length * fee &&
      total(after) === total(before) + pool &&
      ['prize_balance', 'bounty_balance', 'fee_balance'].every((k) => cents(escrow?.[k]) === 0),
  };
}

/**
 * Every reserved player answers its own turn, over its own connection, until stopped. actions is what it tries in order,
 * or a function of the published hand and the player. The engine reads a 'check' that owes chips as a call, so a list
 * with 'check' in it is a player that calls everything.
 */
export function play({ tableId, players, engine, patch, actions, beforeAct = async () => true }) {
  const sockets = [];
  const hands = [];
  let stopped = false;
  let failure = null;
  const connect = (who, attempt = 0) => {
    if (stopped || attempt >= 60) return;
    let state = null;
    let acted = null;
    let retried = false;
    const ws = new WebSocket(`wss://engine.smarter.poker/ws/table/${tableId}`, [
      'bearer',
      who.token,
    ]);
    sockets.push(ws);
    // A refused handshake is an error with no close, so either one reconnects.
    ws.onclose = ws.onerror = () => {
      if (retried || stopped) return;
      retried = true;
      setTimeout(() => connect(who, attempt + 1), 2000);
    };
    ws.onmessage = async (event) => {
      try {
        const m = JSON.parse(event.data);
        if (m.type === 'PING') return ws.send(JSON.stringify({ type: 'PONG', ts: m.ts }));
        if (m.type === 'SNAPSHOT') state = m.state;
        if (m.type === 'DELTA' && state && Array.isArray(m.patch)) {
          const next = structuredClone(state);
          try {
            patch.applyPatch(next, m.patch, false);
            state = next;
          } catch {
            return; // The next snapshot replaces a delta that does not fit.
          }
        }
        if (stopped || !state || state.current_player !== who.userId) return;
        if (!state.action_context || state.action_context === acted) return;
        const context = (acted = state.action_context);
        const hand = Number(state.hand_number);
        if (Number.isSafeInteger(hand) && hand > 0 && !hands.includes(hand)) hands.push(hand);
        if (!(await beforeAct(hands))) return;
        for (const action of typeof actions === 'function' ? actions(state, who.userId) : actions) {
          // The engine takes one action from a player each quarter second, and answers
          // 429 for "not processed, ask again". The app does, with the same key. Until
          // 2027-01-01 this player fell silent instead: whoever closed one street and
          // opened the next lost a whole turn, and the 11:04 run of that day its game.
          const idempotencyKey = randomUUID();
          let answer;
          do {
            if (stopped || state.action_context !== context) return;
            answer = await engine(who.token, '/action', {
              tableId,
              action,
              actionContext: context,
              idempotencyKey,
            });
            if (answer.status === 429) await new Promise((done) => setTimeout(done, 300));
          } while (answer.status === 429);
          if (answer.body?.success) return;
        }
      } catch (error) {
        failure ??= error;
      }
    };
  };
  players.forEach((who) => connect(who));
  return {
    hands,
    check: () => {
      if (failure) throw failure;
    },
    stop: () => {
      stopped = true;
      sockets.forEach((ws) => {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
      });
    },
  };
}

/**
 * The rest of what an owner runs the club from: name, address and the page's
 * own heading. Diamond Spins and Promotions are the two a union could have
 * kept to itself.
 */
export const OWNER_SCREENS = Object.freeze([
  ['Tournaments', '/tournaments', 'Tournaments'],
  ['Table Management', '/table-management', 'Table Management'],
  ['Add Table', '/create-table', 'Add Table'],
  ['Club Settings', '/settings', 'Club Settings'],
  ['the Cashier', '/cashier', 'Cashier'],
  ['Promotions', '/promotions', 'Promotions'],
  ['Diamond Spins', '/diamond-games', 'Diamond Spins'],
]);

export async function runStandaloneClubCase({
  tableId,
  clubId,
  clubName,
  players,
  closer,
  stop,
  svc,
  svcRpc,
  rpc,
  engine,
  sleep,
  step,
  origin,
  browserId,
  buyIn,
  ownerApi,
  publicBase,
  request,
  removePictures,
  only = '',
}) {
  const { default: patch } = await import('fast-json-patch');
  const seated = ['A', 'B'];
  const until = async (what, read, ms, every = 1500) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (value) return value;
      if (Date.now() >= end) throw Error(`timed out waiting for ${what}`);
      await sleep(every);
    }
  };
  const one = async (path) => {
    const rows = await svc(path);
    if (!Array.isArray(rows)) throw Error(`could not read ${path.split('?')[0]}`);
    return rows[0];
  };
  const wallets = async (roles) => {
    const read = {};
    for (const role of roles) {
      const row = await one(
        `club_members?club_id=eq.${clubId}&user_id=eq.${players[role].userId}&select=chip_balance`
      );
      if (row?.chip_balance == null) throw Error(`could not read ${role}'s club wallet`);
      read[role] = row.chip_balance;
    }
    return read;
  };
  // One part that fails is named, and the parts after it still report.
  const part = async (name, run) => {
    try {
      await run();
    } catch (error) {
      step(name, false, String(error?.message || error).slice(0, 400));
    }
  };

  // Asked when the part is reached, not when the run began: a run that passes 11 PM
  // leaves out what it can no longer play.
  const leftOut = [];
  const open = (kind, name) => {
    if (isOpen(kind)) return true;
    leftOut.push(name);
    console.log(`[standalone-club] left out at this hour: ${name}`);
    return false;
  };

  const inABrowser = async (run) => {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      return await run(browser);
    } finally {
      await browser.close();
    }
  };

  const readEvent = (id) =>
    one(
      `tournaments?id=eq.${id}&select=status,club_id,union_id,authorized_to_register,prize_pool,total_rake,ended_at`
    );
  const createEvent = async (name, config) => {
    const created = await rpc(players.owner.token, 'fn_create_tournament_request', {
      p_club_id: clubId,
      p_config: config,
      p_request_id: randomUUID(),
      p_actor_id: players.owner.userId,
    });
    const id = created.body?.tournament_id;
    const opened = id ? await readEvent(id) : null;
    step(
      `${name}: the owner created it with no approval step`,
      created.body?.success === true &&
        created.body?.request_state === 'accepted' &&
        opened?.status === 'REGISTERING' &&
        opened.club_id === clubId &&
        opened.union_id === null &&
        opened.authorized_to_register === false,
      {
        answer: created.body?.error ?? created.body?.message ?? created.body?.request_state,
        opened,
      }
    );
    return id;
  };
  // Every player registers; their wallets after paying, or null when one was refused.
  const enter = async (name, id) => {
    const start = await wallets(STANDALONE_ROLES);
    const refused = {};
    for (const role of STANDALONE_ROLES) {
      const entry = await rpc(players[role].token, 'fn_register_for_tournament_request', {
        p_tournament_id: id,
        p_request_id: randomUUID(),
      });
      if (entry.body?.ok !== true)
        refused[role] = entry.body?.reason ?? entry.body?.message ?? entry.status;
    }
    const before = await wallets(STANDALONE_ROLES);
    step(
      `${name}: three players registered and each paid one entry`,
      !Object.keys(refused).length &&
        STANDALONE_ROLES.every((r) => cents(before[r]) === cents(start[r]) - ENTRY_CENTS),
      { refused, start, before }
    );
    return Object.keys(refused).length ? null : before;
  };
  // Started by the engine, played out, and the whole pool paid.
  const playToTheEnd = async (name, id, roles, fee, before, guarantee = 0) => {
    const felt = await until(
      'the engine to start the tournament',
      async () => {
        const event = await readEvent(id);
        if (['CANCELLED', 'CANCELED'].includes(String(event?.status).toUpperCase()))
          throw Error('the tournament was cancelled instead of starting');
        if (String(event?.status).toUpperCase() !== 'RUNNING') return null;
        return one(`tables?tournament_id=eq.${id}&status=neq.closed&select=id`);
      },
      START_DEADLINE_MS,
      3000
    );
    step(`${name}: the engine started it and opened a table`, true, felt);
    const game = play({
      tableId: felt.id,
      players: roles.map((role) => players[role]),
      engine,
      patch,
      actions: ['all_in', 'call', 'check'],
    });
    let event;
    try {
      event = await until(
        'the tournament to finish',
        async () => {
          game.check();
          const row = await readEvent(id);
          return String(row?.status).toUpperCase() === 'COMPLETED' && row.ended_at ? row : null;
        },
        FINISH_DEADLINE_MS,
        3000
      );
    } finally {
      game.stop();
    }
    step(`${name}: it was played to the end`, game.hands.length > 0, { hands: game.hands });
    let books;
    await until(
      'the prize to reach the winner',
      async () => {
        books = tournamentBooks({
          event,
          entrants: await svc(
            `tournament_players?tournament_id=eq.${id}&select=user_id,position,prize`
          ),
          escrow: await one(
            `tournament_escrow?tournament_id=eq.${id}&select=prize_balance,bounty_balance,fee_balance`
          ),
          before,
          players: roles.length,
          fee,
          guarantee,
          after: await wallets(roles),
        });
        return books.ok;
      },
      30_000
    ).catch((error) => (books ??= { ok: false, error: String(error?.message || error) }));
    step(`${name}: it paid the whole pool to one winner`, books.ok, books);
  };

  const horses = async () => {
    const { runHorsesCase } = await import('./standalone-club-horses-case.mjs');
    return await runHorsesCase({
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
      closeGame: (kind, id) => closeEvent({ svc, rpc, ownerToken: players.owner.token, id, kind }),
    });
  };
  const horseEvents = async () => {
    if (!open('seat', 'Horses in a Sit & Go')) return null;
    const { runHorseEventsCase } = await import('./standalone-club-horse-events-case.mjs');
    return await runHorseEventsCase({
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
      closeGame: (kind, id) => closeEvent({ svc, rpc, ownerToken: players.owner.token, id, kind }),
    });
  };
  if (only === ONLY_HORSES) {
    const untried = [await horses(), await horseEvents(), partialReason(leftOut)].filter(Boolean);
    return { unknown: untried.join('; ') || 'this run was asked for the Horses alone' };
  }

  // First, while a table is open: somebody signed in who is in no club of this run.
  await part('another club', async () => {
    const { runIsolationCase } = await import('./standalone-club-isolation-case.mjs');
    const outsider = await closer();
    await runIsolationCase({ clubId, outsider, owner: players.owner, svc, rpc, request, step });
  });

  await part('cash game', async () => {
    const table = await one(
      `tables?id=eq.${tableId}&club_id=eq.${clubId}&select=status,min_buy_in`
    );
    step(
      'cash game: the owner opened it with no approval step',
      !!table && !['closed', 'cancelled', 'completed'].includes(String(table.status)),
      table
    );
    const amount = buyIn({ minBuyIn: table?.min_buy_in });
    const before = await wallets(seated);
    const game = play({
      tableId,
      players: seated.map((role) => players[role]),
      engine,
      patch,
      actions: ['check', 'call'],
      // Dealing is paused inside the last hand, so no further hand can start.
      beforeAct: async (hands) => {
        if (stop.draining) return false;
        if (hands.length > CASH_HANDS) throw Error('an extra hand was dealt');
        if (hands.length === CASH_HANDS) await stop.arm();
        return true;
      },
    });
    try {
      const refused = {};
      for (const [i, role] of seated.entries()) {
        const seat = await stop.seat(() =>
          rpc(players[role].token, 'atomic_table_buyin', {
            p_user_id: players[role].userId,
            p_table_id: tableId,
            p_seat_number: i + 1,
            p_amount: amount,
            p_auto_rebuy: false,
            p_club_id: clubId,
            p_idempotency_key: randomUUID(),
          })
        );
        if (seat.status >= 300)
          refused[role] = seat.body?.message ?? seat.body?.error ?? seat.status;
      }
      step('cash game: two players sat down', !Object.keys(refused).length, { amount, refused });
      if (Object.keys(refused).length) return;
      await until(
        `${CASH_HANDS} cash hands to be dealt and settled`,
        async () => {
          game.check();
          const rows = await svc(
            `hand_history?table_id=eq.${tableId}&ended_at=not.is.null&select=hand_number`
          );
          return Array.isArray(rows) && rows.length >= CASH_HANDS;
        },
        5 * 60_000
      );
    } finally {
      try {
        await stop.drain();
      } finally {
        game.stop();
      }
    }
    await assertFixtureHands(svc, tableId, game.hands);
    step(`cash game: ${CASH_HANDS} hands were dealt and settled`, true, game.hands);
    const hands = await svc(
      `hand_history?table_id=eq.${tableId}&select=hand_number,rake_amount,bbj_amount`
    );
    let books;
    await until(
      'the chips taken off the table to reach the wallets',
      async () => (books = cashBooks({ before, after: await wallets(seated), hands })).ok,
      30_000
    ).catch(() => {});
    step('cash game: both players cashed out and every chip is accounted for', books?.ok, books);
  });

  // Loaded here because that file counts its chips with this one's own cents().
  const { runStandaloneOwnerCases } = await import('./standalone-club-owner-case.mjs');
  await runStandaloneOwnerCases({
    clubId,
    players,
    svc,
    rpc,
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
    owner: {
      ...ownerApi(players.owner.token),
      closeGame: (kind, id) => closeEvent({ svc, rpc, ownerToken: players.owner.token, id, kind }),
    },
  });

  await part('tournament', async () => {
    if (!open('timed', 'the tournament')) return;
    const id = await createEvent('tournament', standaloneTournament());
    if (!id) return;

    const before = await enter('tournament', id);
    if (!before) return;
    await playToTheEnd('tournament', id, STANDALONE_ROLES, FEE_CENTS, before);
  });

  let unknown = null;
  await part('heads up', async () => {
    unknown = await seatGameRefusal(svcRpc);
    if (unknown || !open('seat', 'the Heads Up')) return;
    const id = await createEvent('heads up', standaloneSeatGame('sng'));
    if (!id) return;
    const tables = await svc(`tables?tournament_id=eq.${id}&select=id,status,max_players`);
    step('heads up: it opened with exactly one waiting table', oneWaitingTable(tables, 2), tables);
    if (!oneWaitingTable(tables, 2)) return;
    const start = await wallets(seated);
    const answers = [];
    for (const [i, role] of seated.entries())
      answers.push(
        (
          await rpc(players[role].token, 'fn_take_seat_and_buy_in', {
            p_table_id: tables[0].id,
            p_seat_number: i + 1,
          })
        ).body
      );
    const before = await wallets(seated);
    const paid =
      answers.every((answer) => answer?.ok === true) &&
      seated.every((r) => cents(before[r]) === cents(start[r]) - ENTRY_CENTS);
    step('heads up: both players took a seat and each paid one entry', paid, {
      answers,
      start,
      before,
    });
    if (paid) await playToTheEnd('heads up', id, seated, HEADS_UP_FEE_CENTS, before);
  });

  if (!unknown && open('seat', 'the Spin'))
    await part('spin', async () => {
      const id = await createEvent('spin', standaloneSeatGame('spin'));
      if (!id) return;
      const tables = await svc(`tables?tournament_id=eq.${id}&select=id,status,max_players`);
      step('spin: it opened with exactly one waiting table', oneWaitingTable(tables, 3), tables);
      const answer = await closeEvent({ svc, rpc, ownerToken: players.owner.token, id });
      const after = {
        event: (await readEvent(id))?.status,
        tables: await svc(`tables?tournament_id=eq.${id}&status=neq.closed&select=id`),
      };
      step(
        'spin: the owner closed it unplayed and its table closed with it',
        answer.body?.ok === true &&
          after.event === 'CANCELLED' &&
          Array.isArray(after.tables) &&
          !after.tables.length,
        { answer: answer.body, after }
      );
    });

  // The club it closes is one that has played, and what is played in it is a Heads Up.
  if (!unknown && open('seat', 'closing a club')) {
    const { runClosingCase } = await import('./standalone-club-close-case.mjs');
    const openClub = ({ owner, name, description }) =>
      inABrowser(async (browser) => {
        const { signedInPage } = await import('./standalone-club-pages.mjs');
        const { createClubThroughTheScreens, takePicturesOff } =
          await import('./standalone-club-create-case.mjs');
        const page = await signedInPage(browser, { session: owner, origin, browserId });
        try {
          return await createClubThroughTheScreens({
            page,
            origin,
            svc,
            ownerId: owner.userId,
            name,
            description,
          });
        } finally {
          // The pictures go as soon as they have been seen, so none is kept per run.
          const mine = await svc(
            `clubs?owner_id=eq.${owner.userId}&name=eq.${encodeURIComponent(name)}&select=id,logo_url,card_image_url`
          );
          if (Array.isArray(mine))
            for (const club of mine)
              await takePicturesOff({ club, owner: ownerApi(owner.token), remove: removePictures });
        }
      });
    await runClosingCase({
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
    });
  }

  await part('roles', async () => {
    const { runStandaloneRoleCases } = await import('./standalone-club-roles-case.mjs');
    await runStandaloneRoleCases({
      clubId,
      clubName,
      players,
      svc,
      rpc,
      part,
      step,
      closeGame: (ownerToken, id) => closeEvent({ svc, rpc, ownerToken, id, kind: 'table' }),
      openPages: (session) =>
        inABrowser(async (browser) => {
          const { openOwnerPages, playerPageProblems, signedInPage } =
            await import('./standalone-club-pages.mjs');
          const opened = await openOwnerPages({
            page: await signedInPage(browser, { session, origin, browserId }),
            origin,
            clubId,
            ids: { clubId, userId: players.C.userId, tableId, gameType: 'nlh' },
            judge: playerPageProblems,
          });
          return opened
            .filter(({ problems }) => problems.length)
            .map(({ name, problems }) => ({ name: name || '/', problems }));
        }),
    });
  });

  const { runStandalonePrizeCases } = await import('./standalone-club-prize-case.mjs');
  await runStandalonePrizeCases({ clubId, players, svc, svcRpc, rpc, part, step, one });

  await part('messenger chips', async () => {
    const { runMessengerChipsCase } = await import('./standalone-club-messenger-case.mjs');
    await runMessengerChipsCase({ clubId, players, svc, rpc, step });
  });

  for (const run of [horses, horseEvents]) {
    const untried = await run();
    unknown ??= untried;
  }

  await part('owner screens', async () => {
    await inABrowser(async (browser) => {
      const { openOwnerPages, signedInPage } = await import('./standalone-club-pages.mjs');
      const page = await signedInPage(browser, { session: players.owner, origin, browserId });
      const opens = async (name, path, sign) => {
        await page.goto(`${origin}/hub/club-arena/clubs/${clubId}${path}`, {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        const seen = await sign
          .waitFor({ state: 'visible', timeout: 60_000 })
          .then(() => true)
          .catch(() => false);
        const text = await page.locator('body').innerText();
        const errors = text.match(/[^\n]*(?:Could Not Be|Something Went Wrong)[^\n]*/gi) ?? [];
        step(`owner screens: ${name} opened without an error`, seen && !errors.length, {
          seen,
          errors: errors.slice(0, 3),
        });
      };
      await opens('the club lobby', '', page.getByText(clubName, { exact: false }).first());
      await opens(
        'Club Financials',
        '/financials',
        page.getByLabel('Verified Club Financial Summary', { exact: true })
      );
      for (const [name, path, title] of OWNER_SCREENS)
        await opens(name, path, page.getByRole('heading', { name: title, exact: true }).first());
      const pages = await openOwnerPages({
        page,
        origin,
        clubId,
        ids: { clubId, userId: players.A.userId, tableId, gameType: 'nlh' },
        log: (name, seen) => console.log('[club-page]', name, JSON.stringify(seen)),
      });
      const wrong = pages.filter((opened) => opened.problems.length);
      step(
        `owner screens: all ${pages.length} pages of the club opened without a fault`,
        !wrong.length,
        wrong.map(({ name, problems }) => ({ name, problems }))
      );

      const { createGamesThroughTheScreens } = await import('./standalone-club-create-case.mjs');
      await createGamesThroughTheScreens({
        page: await signedInPage(browser, { session: players.owner, origin, browserId }),
        origin,
        clubId,
        svc,
        part,
        step,
        close: (kind, id) => closeEvent({ svc, rpc, ownerToken: players.owner.token, id, kind }),
      });
    });
  });
  return { unknown, partial: partialReason(leftOut) };
}

/** The owner closes one event or cash game through the game manager's own command. */
export async function closeEvent({ svc, rpc, ownerToken, id, kind = 'tournament' }) {
  const version = (
    await svc(
      `managed_game_contract_versions?game_kind=eq.${kind}&game_id=eq.${id}` +
        '&select=version&order=version.desc&limit=1'
    )
  )?.[0]?.version;
  return rpc(ownerToken, 'fn_execute_managed_game_command', {
    p_command_id: randomUUID(),
    p_kind: kind,
    p_game_id: id,
    p_action: 'close',
    p_expected_version: version ?? 1,
    p_payload: {},
  });
}

/** A player leaves an event before it starts, by the app's own door, which pays the entry back. */
export const leaveEvent = (rpc, who, id) =>
  rpc(who.token, 'fn_unregister_from_tournament', {
    p_tournament_id: id,
    p_request_id: randomUUID(),
  });

/**
 * An event that has not started is called off: an owner may close only an empty one
 * (fn_close_managed_game answers players_registered), so whoever of `players` is in it leaves first.
 * Null when it is closed, or what each door answered.
 */
export async function callOffEvent({ svc, rpc, ownerToken, players, id }) {
  const inside = await svc(
    `tournament_players?tournament_id=eq.${id}&status=in.(registered,playing)&select=user_id`
  );
  if (!Array.isArray(inside)) return 'could not read who is in it';
  const refused = [];
  for (const { user_id: user } of inside) {
    const who = players.find((player) => player.userId === user);
    const answer = who && (await leaveEvent(rpc, who, id));
    if (answer?.body?.ok !== true)
      refused.push(`${user}: ${answer ? (answer.body?.reason ?? answer.status) : 'not ours'}`);
  }
  const { body, status } = await closeEvent({ svc, rpc, ownerToken, id });
  return body?.ok === true ? null : [body?.reason ?? status, ...refused].join('; ');
}

/**
 * Before the club is emptied: an event that never started is called off, a running one is given time
 * to end, and the finished event's chairs are given time to empty. One that can be neither called off
 * nor started is named after two minutes, not after ten.
 */
export async function endStandaloneTournament({
  svc,
  rpc,
  ownerToken,
  tournamentId,
  players,
  sleep,
  note,
  timeoutMs = 10 * 60_000,
  callOffMs = 2 * 60_000,
}) {
  const began = Date.now();
  let refused;
  for (;;) {
    const status = String(
      (await svc(`tournaments?id=eq.${tournamentId}&select=status`))?.[0]?.status
    ).toUpperCase();
    if (['COMPLETED', 'CANCELLED', 'CANCELED'].includes(status)) {
      const open = await svc(
        `table_seats?left_at=is.null&user_id=in.(${players.map((who) => who.userId).join(',')})&select=table_id`
      );
      if (Array.isArray(open) && !open.length) return note('the tournament is over', true, status);
    } else if (refused !== null && ['REGISTERING', 'ANNOUNCED'].includes(status)) {
      refused = await callOffEvent({ svc, rpc, ownerToken, players, id: tournamentId });
      if (refused === null) note('call off the unfinished tournament', true);
      else if (Date.now() - began >= callOffMs)
        return note('call off the unfinished tournament', false, refused);
    }
    if (Date.now() - began >= timeoutMs) return note('the tournament is over', false, status);
    await sleep(3000);
  }
}

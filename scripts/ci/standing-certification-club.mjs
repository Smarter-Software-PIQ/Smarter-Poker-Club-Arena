// ONE CLUB AND ITS ACCOUNTS, KEPT BETWEEN RUNS (2026-12-31).
//
// The standalone club certificate runs after every engine update. A run used to
// open a new private club with four new accounts and retire them, and a retired
// club keeps its owner and players of record for good: one club and four
// accounts left behind, about seven times a day. It now plays every run in one
// standing club with the same accounts.
//
// Retiring the club was also what proved a run left nothing behind. That proof
// is emptyStandingClub, and it runs twice: before a run, so whatever a run that
// died left behind is put away first, and after it. The club must end with
// nobody seated, nothing open, every member's chips back in the bank, and every
// chip since the reading before it either still in the club or retired as rake
// and entry fees.
//
// The accounts are reserved certification accounts, so everything that keeps
// those out of real clubs and figures applies. The database tells them apart by
// address (fn_ca_is_standing_certification_identity, 20261231231956) and leaves
// them out of the residue sweep.
import { randomUUID } from 'node:crypto';

export const STANDING_EMAIL_PREFIX = 'ca-customization-cert-postdeploy-standing-';
export const standingEmail = (role) =>
  `${STANDING_EMAIL_PREFIX}${role.toLowerCase()}@example.invalid`;

const OVER = ['COMPLETED', 'CANCELLED', 'CANCELED'];
const cents = (value) => {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n))
    throw Error(`Unreadable amount ${value}`);
  return Math.round(n * 100);
};
const rowsOf = (rows, what) => {
  if (!Array.isArray(rows)) throw Error(`could not read ${what}`);
  return rows;
};

/** Null, or why no standing account may be used: without the rules, the sweep would retire them. */
export async function standingRefusal(svcRpc) {
  const answer = await svcRpc('fn_ca_is_standing_certification_identity', {
    p_user_id: randomUUID(),
  });
  return answer === false ? null : 'the standing certification club rules are not installed yet';
}

/** The same account for this role on every run, created the first time it is asked for. */
export async function standingAccount({ svc, role, create }) {
  const email = standingEmail(role);
  const rows = rowsOf(
    await svc(`profiles?email=eq.${encodeURIComponent(email)}&select=id,email,status`),
    `the standing ${role} account`
  );
  if (rows.length > 1) throw Error(`more than one standing ${role} account`);
  if (rows.length && rows[0].status === 'deleted')
    throw Error(`the standing ${role} account was deleted`);
  const account = rows[0] ?? (await create(role));
  return { id: account.id, email, created: !rows.length };
}

/** The owner's one active club with this description, or null. Two is a fault, never a choice. */
export async function standingClub({ svc, ownerId, description }) {
  const rows = rowsOf(
    await svc(
      `clubs?owner_id=eq.${ownerId}&lifecycle_status=eq.active&select=id,name,description,is_public,union_id`
    ),
    'the standing club'
  );
  if (!rows.length) return null;
  const [club] = rows;
  if (rows.length > 1 || club.description !== description || club.is_public !== false)
    throw Error(
      `the standing owner's club is not the private certification club: ${JSON.stringify(rows)}`
    );
  return club;
}

/**
 * The Spin and Heads Up boards the engine keeps open in every club whose owner
 * has Spins on, which a new club does. One nobody has sat at is the club being
 * open, not something a run left behind: closed, it is posted again within the
 * minute. Its owner turns Spins off to close the club. What this run made is
 * named for the certificate and is never one of them.
 */
export async function waitingBoards({ svc, clubId }) {
  return rowsOf(
    await svc(
      `tournaments?club_id=eq.${clubId}&status=eq.REGISTERING&current_players=eq.0` +
        '&schedule_id=is.null&tournament_type=in.(SPIN,SNG)&name=not.like.Cert*&select=id'
    ),
    'the waiting boards'
  );
}

/** Everything the club holds, read by its owner, and the last ledger row it covers. */
export async function clubReading({ svc, rpc, clubId, ownerToken }) {
  const last = rowsOf(
    await svc(`chip_ledger?club_id=eq.${clubId}&select=created_at&order=created_at.desc&limit=1`),
    "the club's last chip movement"
  );
  const { body } = await rpc(ownerToken, 'fn_club_retirement_impact', { p_club_id: clubId });
  if (body?.wallet_chips == null)
    throw Error(`could not read what the club holds: ${JSON.stringify(body)}`);
  const boards = (await waitingBoards({ svc, clubId })).length;
  return { at: last[0]?.created_at ?? null, chips: body.wallet_chips, open: body, boards };
}

/** Rake and entry fees of a club outside every union are retired as they are taken. */
export function standingBooks({ before, after, retired }) {
  const boards = after.boards ?? 0;
  const waiting = { running_tables: boards, active_tournaments: boards };
  const gone = retired.reduce((sum, row) => sum + cents(row.amount), 0);
  const left = [
    'running_tables',
    'active_tournaments',
    'active_cash_games',
    'active_tournament_schedules',
    'pending_managed_commands',
  ].filter((key) => Number(after.open[key]) !== (waiting[key] ?? 0));
  // What would keep the owner from closing this club for good. Diamond Spins is
  // on in every new club, and its owner turns it off to close; nothing else a
  // run does may leave a debt, as an approved cash out did until 20261231173108.
  const owed =
    Number(after.open.open_obligations) - Number(after.open.active_diamond_games) - boards;
  if (owed !== 0) left.push(`open_obligations ${owed}`);
  return {
    before: cents(before.chips),
    after: cents(after.chips),
    retired: gone,
    left,
    ok: cents(after.chips) === cents(before.chips) - gone && !left.length,
  };
}

/** Close every cash game the club has open, by its game and not by one table. */
async function closeOpenGames({ svc, clubId, close, note, sleep }) {
  const open = async () => ({
    tables: rowsOf(
      await svc(
        `tables?club_id=eq.${clubId}&tournament_id=is.null&is_deleted=eq.false&status=neq.closed&select=id`
      ),
      'the open tables'
    ),
    games: rowsOf(
      await svc(`cash_games?club_id=eq.${clubId}&enabled=eq.true&select=id`),
      'the open games'
    ),
  });
  let state = await open();
  for (let pass = 0; pass < 5 && (state.tables.length || state.games.length); pass += 1) {
    for (const table of state.tables) {
      const answer = await close('table', table.id);
      if (answer.body?.ok !== true && answer.body?.reason !== 'already_closed')
        note(`close table ${table.id}`, false, answer.body);
    }
    // A game that is on without a table gets one from the engine within seconds.
    await sleep(4000);
    state = await open();
  }
  note('every cash game is closed', !state.tables.length && !state.games.length, state);
}

/**
 * Put everything away through the owner's and the players' own doors. Safe to
 * repeat, and on an empty club it changes nothing. Returns whether every step
 * finished; each is reported through note(name, ok, detail).
 */
export async function emptyStandingClub({
  svc,
  rpc,
  clubId,
  owner,
  players,
  leave,
  close,
  endTournament,
  putHorsesAway,
  settleCashOuts,
  clearPrizes,
  putRolesBack,
  note: report,
  sleep,
}) {
  let settled = true;
  const note = (name, ok, detail) => {
    if (!ok) settled = false;
    report(name, ok, detail);
  };

  // A run that died may have left Horses on, with the club's chips in their stacks.
  await putHorsesAway(note);
  const schedules = rowsOf(
    await svc(`tournament_schedules?club_id=eq.${clubId}&active=eq.true&select=id,name`),
    'the recurring tournaments'
  );
  for (const schedule of schedules) {
    const answer = await rpc(owner.token, 'fn_delete_tournament_schedule', {
      p_schedule_id: schedule.id,
    });
    note(`turn off recurring tournament ${schedule.name}`, answer.body?.ok === true, answer.body);
  }
  const events = rowsOf(
    await svc(
      `tournaments?club_id=eq.${clubId}&status=not.in.(${OVER.join(',')})&select=id&order=start_time.asc`
    ),
    'the unfinished tournaments'
  );
  const boards = new Set((await waitingBoards({ svc, clubId })).map(({ id }) => id));
  for (const event of events) if (!boards.has(event.id)) await endTournament(event.id, note);

  const seats = async () =>
    rowsOf(
      await svc(
        `table_seats?left_at=is.null&user_id=in.(${players.map((p) => p.userId).join(',')})` +
          '&select=table_id,user_id,seat_number,occupancy_id'
      ),
      'the seats'
    );
  let seated = await seats();
  for (let attempt = 0; attempt < 60 && seated.length; attempt += 1) {
    for (const seat of seated)
      await leave(
        players.find((p) => p.userId === seat.user_id),
        seat
      ).catch(() => {});
    await sleep(2000);
    seated = await seats();
  }
  note('nobody is seated', !seated.length, seated);
  if (seated.length) return false; // Chips on a table are the engine's until it returns them.

  await settleCashOuts(note);
  await clearPrizes(note);
  // An agent's chips and players go back before the players' own wallets are emptied.
  await putRolesBack(note);
  const members = rowsOf(
    await svc(
      // A Horse the club once borrowed keeps an ended, empty record here (20270101202711). It is nobody's member.
      `club_members?club_id=eq.${clubId}&user_id=neq.${owner.userId}` +
        '&membership_lifecycle_status=eq.active&select=user_id,chip_balance'
    ),
    'the members'
  );
  if (members.some((m) => !players.some((p) => p.userId === m.user_id)))
    throw Error('somebody else is a member of the standing club');
  for (const member of members) {
    if (!(cents(member.chip_balance) > 0)) continue;
    const answer = await rpc(owner.token, 'fn_club_wallet_claim_back', {
      p_club_id: clubId,
      p_from_user_id: member.user_id,
      p_amount: Number(member.chip_balance),
      p_source: 'player_wallet',
      p_destination: 'club_bank',
      p_reason: 'Certification: test chips returned to the club bank',
      p_op_id: randomUUID(),
      p_transaction_id: null,
    });
    note(
      `return ${member.user_id} chips to the club bank`,
      answer.body?.success === true,
      answer.body?.error
    );
  }
  await closeOpenGames({ svc, clubId, close, note, sleep });
  return settled;
}

/**
 * The run's last word: the club is empty, and every chip since `before` is
 * accounted for. The last hand's rake reaches the books a moment after its
 * players are paid, so a reading that does not add up is read again.
 */
export async function proveStandingClub({
  before,
  svc,
  rpc,
  clubId,
  ownerToken,
  note,
  sleep,
  reads = 12,
}) {
  let books;
  for (let read = 0; read < reads; read += 1) {
    if (read) await sleep(5000);
    const after = await clubReading({ svc, rpc, clubId, ownerToken });
    const retired = rowsOf(
      await svc(
        `chip_ledger?club_id=eq.${clubId}&category=eq.burn&to_type=eq.chip_retirement&status=eq.posted` +
          (before.at ? `&created_at=gt.${encodeURIComponent(before.at)}` : '') +
          '&select=amount'
      ),
      'the retired rake and fees'
    );
    books = standingBooks({ before, after, retired });
    if (books.ok) break;
  }
  note('the club is empty and every chip is accounted for', books.ok, books);
  return books;
}

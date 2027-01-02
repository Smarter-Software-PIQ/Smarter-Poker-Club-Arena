// WHAT EACH ROLE MAY DO IN A CLUB ON ITS OWN (2026-12-31), the staff part of
// scripts/ci/standalone-club-case.mjs.
//
//   co-owner  opens and closes a cash game, pays an agent from the club bank and
//             reads the bank's ledger; cannot give the club away, close it for
//             good or make another co-owner
//   agent     sends chips to a player of theirs and takes them back; cannot open
//             a game, read the bank or change a role
//   admin     pays an agent from the bank; holds no player wallet; cannot make a
//             co-owner or close the club
//   player    runs nothing
//   removed   a player the owner removed is gone, and back in one call as he was
//
// The owner gives every role, and putRolesBack ends every run with the players
// as players again and nothing in an agent wallet. It is also what puts right a
// run that died here, so it runs before the club is emptied, before and after a
// run. On a club with nothing to put back it changes nothing.
//
// Player C is never paid a promo chip: the chips sent here are ordinary ones,
// from the bank, and C's share is taken back in the same minute.
import { randomUUID } from 'node:crypto';
import { cents } from './standalone-club-case.mjs';

/** Chips the staff move: out of the bank to the agent, and on to the agent's player. */
export const FLOAT = 0.1;
export const SENT = 0.05;
export const AGENT_TERMS = Object.freeze({
  p_commission_rate: 0.1,
  p_player_rakeback_rate: 0,
  p_is_prepaid: true,
  p_credit_limit: 0,
});
const GAME = Object.freeze({
  p_template: 'classic',
  p_variant: 'NLH',
  p_sb: 1,
  p_bb: 2,
  p_handedness: 6,
  p_overrides: {},
  p_name: 'Cert Roles',
  p_must_move: false,
});

/** A refusal is the door's own answer. A dead connection or a broken door is not one. */
export function refusedBy(answer, words) {
  const { status, body } = answer ?? {};
  const text = String(body?.message ?? body?.error ?? body?.reason ?? '');
  const said =
    status >= 400 && status < 500
      ? true
      : status < 300 &&
        (body?.success === false ||
          body?.ok === false ||
          body?.allowed === false ||
          body?.authorized === false);
  return said && words.test(text);
}

const rowsOf = (rows, what) => {
  if (!Array.isArray(rows)) throw Error(`could not read ${what}`);
  return rows;
};
const why = (answer) => answer.body?.error ?? answer.body?.message ?? answer.body ?? answer.status;

const setRole = ({ rpc, clubId, owner }, userId, role, terms = {}) =>
  rpc(owner.token, 'fn_club_set_member_role', {
    p_club_id: clubId,
    p_user_id: userId,
    p_role: role,
    ...terms,
  });

/** Chips from a member's wallet back to the club bank, through the cashier. */
const claimBack = ({ rpc, clubId }, token, userId, amount, source) =>
  rpc(token, 'fn_club_wallet_claim_back', {
    p_club_id: clubId,
    p_from_user_id: userId,
    p_amount: amount,
    p_source: source,
    p_destination: 'club_bank',
    p_reason: 'Certification: test chips returned to the club bank',
    p_op_id: randomUUID(),
    p_transaction_id: null,
  });

/** One send from the cashier. The answer of a batch is the answer of its one row. */
async function send({ rpc, clubId }, token, userId, amount, source, destination) {
  const answer = await rpc(token, 'fn_cashier_batch_transfer', {
    p_club_id: clubId,
    p_kind: 'send',
    p_batch_id: randomUUID(),
    p_items: [
      {
        user_id: userId,
        amount,
        source,
        destination,
        reason: 'Cashier Send Out',
        op_id: randomUUID(),
      },
    ],
  });
  return { status: answer.status, body: answer.body?.results?.[0] ?? answer.body };
}

const bringBack = ({ rpc, clubId, owner }, userId) =>
  rpc(owner.token, 'fn_bring_back_club_member', { p_club_id: clubId, p_user_id: userId });

/**
 * The owner removes a player by mistake and brings him back. He is removed only with an empty wallet,
 * so his chips wait in the bank meanwhile, and are given back whatever happened in between.
 */
export async function removeAndBringBack({ svc, rpc, clubId, owner, player, step }) {
  const club = { svc, rpc, clubId, owner };
  const read = async () => (await readStaff({ svc, clubId, players: [player] }))[0];
  const before = await read();
  const chips = Number(before.wallet);
  if (cents(chips) > 0) {
    const taken = await claimBack(club, owner.token, player.userId, chips, 'player_wallet');
    if (taken.body?.success !== true)
      throw Error(`the player's chips were not returned: ${JSON.stringify(why(taken))}`);
  }
  try {
    const removed = await rpc(owner.token, 'fn_remove_settled_club_member', {
      p_club_id: clubId,
      p_user_id: player.userId,
    });
    const away = await read();
    step('roles: the owner removed a player', removed.body?.success === true && away.gone, {
      removed: why(removed),
      away,
    });
    if (!away.gone) return;
    const back = await bringBack(club, player.userId);
    const after = await read();
    step(
      'roles: the owner brought him back with his role, agent, name and joining date',
      back.body?.success === true &&
        !after.gone &&
        JSON.stringify(after.kept) === JSON.stringify(before.kept),
      { back: why(back), before, after }
    );
  } finally {
    if (cents(chips) > 0) {
      const given = await send(
        club,
        owner.token,
        player.userId,
        chips,
        'club_bank',
        'player_wallet'
      );
      const after = await read();
      step(
        "roles: the removed player's own chips were given back",
        given.body?.success === true && cents(after.wallet) === cents(chips),
        { given: why(given), after, chips }
      );
    }
  }
}

async function readStaff({ svc, clubId, players }) {
  const ids = players.map(({ userId }) => userId).join(',');
  const [members, wallets] = [
    rowsOf(
      await svc(
        `club_members?club_id=eq.${clubId}&user_id=in.(${ids})&select=user_id,role,agent_id,chip_balance,status,nickname,joined_at,membership_lifecycle_status`
      ),
      'the members'
    ),
    rowsOf(
      await svc(
        `agents?club_id=eq.${clubId}&user_id=in.(${ids})&select=user_id,status,agent_wallet_balance`
      ),
      'the agent wallets'
    ),
  ];
  return players.map(({ userId }) => {
    const member = members.find((row) => row.user_id === userId);
    const agent = wallets.find((row) => row.user_id === userId);
    return {
      userId,
      role: member?.role ?? null,
      upline: member?.agent_id ?? null,
      gone: member?.membership_lifecycle_status === 'departed',
      // What a removal and a return must leave exactly as it was.
      kept: [member?.role, member?.agent_id, member?.status, member?.nickname, member?.joined_at],
      wallet: member?.chip_balance ?? 0,
      float: agent?.agent_wallet_balance ?? 0,
    };
  });
}

/** Nobody but the owner runs anything: what a run must leave, and find. */
export const rolesAreBack = (people, ownerId) =>
  people.every(
    (one) =>
      !one.gone &&
      (one.role === null || one.role === 'player') &&
      !(cents(one.float) > 0) &&
      (one.upline === null || one.upline === ownerId)
  );

/**
 * Every player a player again, under the owner, with no agent wallet. Through the
 * owner's own doors, in the order those doors ask for: an agent's players move
 * first, then the agent's chips, then the role.
 */
export async function putRolesBack({ svc, rpc, clubId, owner, players, note }) {
  const club = { svc, rpc, clubId, owner };
  let people = await readStaff({ svc, clubId, players });
  if (rolesAreBack(people, owner.userId)) return;
  for (const { userId, gone } of people) {
    if (!gone) continue;
    const answer = await bringBack(club, userId);
    note(`bring back ${userId}`, answer.body?.success === true, why(answer));
  }
  for (const { userId, upline } of people) {
    if (upline === null || upline === owner.userId) continue;
    const answer = await rpc(owner.token, 'fn_assign_player_to_agent', {
      p_player_user_id: userId,
      p_agent_user_id: owner.userId,
      p_club_id: clubId,
    });
    note(`return ${userId} to the owner`, answer.body?.success === true, why(answer));
  }
  for (const { userId, float } of people) {
    if (!(cents(float) > 0)) continue;
    const answer = await claimBack(club, owner.token, userId, Number(float), 'agent_wallet');
    note(`empty the agent wallet of ${userId}`, answer.body?.success === true, why(answer));
  }
  for (const { userId, role } of people) {
    if (role === null || role === 'player') continue;
    const answer = await setRole(club, userId, 'player');
    note(`make ${userId} a player again`, answer.body?.success === true, why(answer));
  }
  people = await readStaff({ svc, clubId, players });
  note('every role is put back', rolesAreBack(people, owner.userId), people);
}

/**
 * The roles, one after another. Nobody may be seated: run it after the games.
 * closeGame(token, tableId) closes a cash game through the game manager.
 * openPages(who) opens every page of the club as that account and returns the
 * ones with a fault.
 */
export async function runStandaloneRoleCases({
  clubId,
  clubName,
  players,
  svc,
  rpc,
  part,
  step,
  closeGame,
  openPages,
}) {
  const { owner, A, B, C } = players;
  const club = { svc, rpc, clubId, owner };
  const people = [A, B, C];
  const staff = async () => {
    const [a, b, c] = await readStaff({ svc, clubId, players: people });
    return { A: a, B: b, C: c };
  };
  const bank = async () =>
    rowsOf(await svc(`clubs?id=eq.${clubId}&select=chip_treasury`), 'the club bank')[0]
      ?.chip_treasury;
  const openGame = (who) => rpc(who.token, 'fn_cash_game_create', { p_club_id: clubId, ...GAME });
  const readBank = (who) =>
    rpc(who.token, 'fn_club_bank_ledger', { p_club_id: clubId, p_limit: 1, p_offset: 0 });
  // A door that answered yes by mistake must not cost the club anything, so the
  // name it asks for is never the club's.
  const closeClub = (who) =>
    rpc(who.token, 'fn_retire_settled_club', {
      p_club_id: clubId,
      p_confirm_name: `Not ${clubName}`,
      p_reason: null,
    });
  const refusals = (name, asked) => {
    const wrong = Object.fromEntries(
      Object.entries(asked)
        .filter(([, [answer, words]]) => !refusedBy(answer, words))
        .map(([what, [answer]]) => [what, { status: answer.status, body: answer.body }])
    );
    step(`roles: ${name}`, !Object.keys(wrong).length, wrong);
  };
  const notes = (name, ok, detail) => step(`roles: ${name}`, ok, detail);
  const restore = () => putRolesBack({ svc, rpc, clubId, owner, players: people, note: notes });

  await restore();
  try {
    await part('roles: co-owner and agent', async () => {
      const made = {
        A: await setRole(club, A.userId, 'co_owner'),
        B: await setRole(club, B.userId, 'agent', AGENT_TERMS),
      };
      const now = await staff();
      const given = now.A.role === 'co_owner' && now.B.role === 'agent';
      step('roles: the owner made a co-owner and an agent', given, {
        A: why(made.A),
        B: why(made.B),
        now,
      });
      if (!given) return;

      const opened = await openGame(A);
      const tableId = opened.body?.table_id ?? null;
      const closed = tableId ? await closeGame(A.token, tableId) : null;
      step(
        'roles: the co-owner opened a cash game and closed it',
        opened.body?.ok === true && closed?.body?.ok === true,
        { opened: why(opened), closed: closed && why(closed) }
      );

      const before = await bank();
      const paid = await send(club, A.token, B.userId, FLOAT, 'club_bank', 'agent_wallet');
      const ledger = await readBank(A);
      const funded = await staff();
      step(
        'roles: the co-owner paid the agent from the club bank and read its ledger',
        paid.body?.success === true &&
          cents(await bank()) === cents(before) - cents(FLOAT) &&
          cents(funded.B.float) === cents(now.B.float) + cents(FLOAT) &&
          Array.isArray(ledger.body?.rows),
        { paid: why(paid), ledger: ledger.body?.error, funded: funded.B }
      );
      refusals('the co-owner cannot give the club away, close it or make another co-owner', {
        'give the club away': [
          await rpc(A.token, 'transfer_club_ownership', {
            p_club_id: clubId,
            p_new_owner_id: A.userId,
          }),
          /owner/i,
        ],
        'close the club': [await closeClub(A), /only the club owner/i],
        'make a co-owner': [
          await rpc(A.token, 'fn_club_set_member_role', {
            p_club_id: clubId,
            p_user_id: C.userId,
            p_role: 'co_owner',
          }),
          /not permitted/i,
        ],
      });

      const placed = await rpc(owner.token, 'fn_assign_player_to_agent', {
        p_player_user_id: C.userId,
        p_agent_user_id: B.userId,
        p_club_id: clubId,
      });
      const start = await staff();
      const sent = await send(club, B.token, C.userId, SENT, 'agent_wallet', 'player_wallet');
      const held = await staff();
      step(
        'roles: the agent sent chips to a player of theirs',
        placed.body?.success === true &&
          sent.body?.success === true &&
          cents(held.C.wallet) === cents(start.C.wallet) + cents(SENT) &&
          cents(held.B.float) === cents(start.B.float) - cents(SENT),
        { placed: why(placed), sent: why(sent), start, held }
      );
      if (sent.body?.success === true) {
        const back = await rpc(B.token, 'fn_agent_wallet_claim_back', {
          p_club_id: clubId,
          p_transaction_id: sent.body.transaction_id,
          p_amount: SENT,
          p_reason: null,
          p_op_id: randomUUID(),
        });
        const after = await staff();
        step(
          'roles: the agent took them back, chip for chip',
          back.body?.success === true &&
            cents(after.C.wallet) === cents(start.C.wallet) &&
            cents(after.B.float) === cents(start.B.float),
          { back: why(back), after }
        );
      }
      refusals('the agent cannot open a game, spend or read the bank, or change a role', {
        'open a game': [await openGame(B), /NOT_AUTHORIZED/],
        'spend the bank': [
          await send(club, B.token, C.userId, SENT, 'club_bank', 'player_wallet'),
          /./,
        ],
        'read the bank': [await readBank(B), /restricted/i],
        'change a role': [
          await rpc(B.token, 'fn_club_set_member_role', {
            p_club_id: clubId,
            p_user_id: A.userId,
            p_role: 'player',
          }),
          /not permitted/i,
        ],
      });
      const [coOwnerPages, agentPages] = await Promise.all([openPages(A), openPages(B)]);
      step(
        'roles: every page of the club answers the co-owner',
        !coOwnerPages.length,
        coOwnerPages
      );
      step('roles: every page of the club answers the agent', !agentPages.length, agentPages);
      refusals('the player runs nothing', {
        'open a game': [await openGame(C), /NOT_AUTHORIZED/],
        'read the bank': [await readBank(C), /restricted/i],
        'write the rules': [
          await rpc(C.token, 'fn_set_club_rules', { p_club_id: clubId, p_rules: 'no' }),
          /owner|admin/i,
        ],
      });
    });
    await restore();

    await part('roles: admin', async () => {
      // An admin holds no player wallet, so A's chips wait in the bank meanwhile.
      const { A: player } = await staff();
      const chips = Number(player.wallet);
      if (cents(chips) > 0) {
        const taken = await claimBack(club, owner.token, A.userId, chips, 'player_wallet');
        if (taken.body?.success !== true)
          throw Error(`A's chips were not returned: ${JSON.stringify(why(taken))}`);
      }
      try {
        const made = await setRole(club, A.userId, 'admin');
        const agent = await setRole(club, B.userId, 'agent', AGENT_TERMS);
        const now = await staff();
        const given = now.A.role === 'admin' && now.B.role === 'agent';
        step('roles: the owner made an admin', given, { A: why(made), B: why(agent) });
        if (!given) return;
        const paid = await send(club, A.token, B.userId, FLOAT, 'club_bank', 'agent_wallet');
        const overview = await rpc(A.token, 'ca_club_operations_overview', { p_club_id: clubId });
        step(
          'roles: the admin paid the agent from the bank and opened Club Operations',
          paid.body?.success === true && overview.body?.club?.id === clubId,
          { paid: why(paid), overview: overview.body?.message }
        );
        refusals('the admin holds no player wallet, and cannot make a co-owner or close the club', {
          'a player wallet': [
            await send(club, owner.token, A.userId, SENT, 'club_bank', 'player_wallet'),
            /./,
          ],
          'make a co-owner': [
            await rpc(A.token, 'fn_club_set_member_role', {
              p_club_id: clubId,
              p_user_id: B.userId,
              p_role: 'co_owner',
            }),
            /not permitted/i,
          ],
          'close the club': [await closeClub(A), /only the club owner/i],
        });
      } finally {
        await restore();
        if (cents(chips) > 0) {
          const back = await send(club, owner.token, A.userId, chips, 'club_bank', 'player_wallet');
          const { A: after } = await staff();
          step(
            "roles: the player's own chips were given back",
            back.body?.success === true && cents(after.wallet) === cents(chips),
            { back: why(back), after, chips }
          );
        }
      }
    });

    // C has never been an agent: the club keeps an agent's record, and refuses to remove him.
    await part('roles: removed player', () =>
      removeAndBringBack({ svc, rpc, clubId, owner, player: C, step })
    );
  } finally {
    await restore();
  }
}

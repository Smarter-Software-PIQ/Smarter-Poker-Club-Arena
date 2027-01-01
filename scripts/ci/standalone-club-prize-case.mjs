// WHAT A CLUB PAYS OUT BESIDES ITS TABLES (2026-12-31), the third part of
// scripts/ci/standalone-club-case.mjs.
//
//   Diamond Spins  the owner accepts the terms and funds the promo wallet from
//                  the bank; a player spins for 2 Diamonds and plays out whatever
//                  the wheel gives; every Diamond and every chip is counted
//   promo          the owner pays a player from the club's promo wallet, and the
//                  player gives it back
//
// The player's Diamonds come from the Mint, a few at a time and registered as an
// adjustment. They end in the owner's Diamond wallet, less the daily burn, as a
// real player's would.
import { randomUUID } from 'node:crypto';
import { cents } from './standalone-club-case.mjs';

export const SPIN_DIAMONDS = 2;
export const TOP_UP_DIAMONDS = 20;
/** Chips moved from the bank to the promo wallet, and what a player is then paid from it. */
export const PROMO_FUNDING = 0.1;
export const PROMO_PAID = 0.05;
export const SPIN_GAMES = Object.freeze(['plinko', 'crash', 'crossing', 'mines']);

const count = (value) => {
  const n = Number(value);
  if (value == null || value === '' || !Number.isSafeInteger(n))
    throw Error(`Unreadable count ${value}`);
  return n;
};

/** What one spin says it paid, before its bonus game or card. */
export function spinPaid(spin) {
  const chips = [spin.outcome, spin.secondary?.outcome].find((o) => o?.kind === 'chips');
  return {
    chips: cents(chips?.amount ?? 0),
    card: spin.outcome?.cards?.award_id ?? null,
    bonus: spin.bonus ?? null,
  };
}

/** The player lost the entry and gained the prizes; the club lost the chips; the owner's day gained the entry. */
export function spinBooks({ before, after, entry, chips, diamonds }) {
  return {
    entry,
    chips,
    diamonds,
    before,
    after,
    ok:
      cents(after.playerChips) === cents(before.playerChips) + chips &&
      cents(after.clubChips) === cents(before.clubChips) - chips &&
      count(after.playerDiamonds) === count(before.playerDiamonds) - entry + diamonds &&
      count(after.ownerDay) === count(before.ownerDay) + entry - diamonds,
  };
}

/** What a bonus game paid. Crash says it in its outcome, the others beside it. */
export function bonusPaid(body) {
  const paid = body?.outcome?.payout_chips ?? body?.payout_chips;
  // Taken for 0, a Crash win of 0.03 looked like chips that had gone missing.
  if (paid == null) throw Error('the bonus game did not say what it paid');
  return cents(paid);
}

/** Play a won bonus game through the player's own doors. The prize is sealed and paid as it opens. */
export async function playBonus({ rpc, token, award }) {
  const ticket = await rpc(token, 'fn_diamond_game_commit', { p_game: award.game });
  const played = await rpc(token, 'fn_wheel_bonus_start', {
    p_award_id: award.id,
    p_commit_id: ticket.body?.commit_id ?? null,
    p_client_seed: 'cert',
    p_double: false,
    p_denom: award.game === 'plinko' ? Number(award.base_diamonds) : null,
  });
  return played.body;
}

/**
 * Before a player's chips go back to the bank: a prize a run that died left
 * unplayed is played, and promo chips the player still has to play through are
 * given up, which returns them to the club's promo wallet.
 */
export async function clearPrizes({ svc, rpc, clubId, players, note }) {
  const read = async (path) => {
    const rows = await svc(path);
    if (!Array.isArray(rows)) throw Error(`could not read ${path.split('?')[0]}`);
    return rows;
  };
  for (const { userId, token } of players) {
    const mine = `club_id=eq.${clubId}&user_id=eq.${userId}`;
    // A player who is not in the club yet holds nothing in it: the first run
    // empties the club before anybody has joined.
    const [member] = await read(`club_members?${mine}&select=membership_lifecycle_status`);
    if (member?.membership_lifecycle_status !== 'active') continue;
    for (const card of await read(`wheel_card_awards?${mine}&status=eq.pending&select=id`)) {
      const { body } = await rpc(token, 'fn_wheel_diamond_cards_pick', {
        p_award_id: card.id,
        p_card: 1,
      });
      note('pick a card left unpicked', body?.ok === true, body?.error);
    }
    for (const award of await read(
      `wheel_bonus_awards?${mine}&status=eq.pending&select=id,game,base_diamonds&order=created_at.asc`
    )) {
      const body = await playBonus({ rpc, token, award });
      note(`play a ${award.game} bonus left unplayed`, body?.ok === true, body?.error);
    }
    const { body } = await rpc(token, 'fn_ca_give_up_promo', { p_club_id: clubId });
    if (body?.code !== 'nothing_locked')
      note('give locked promo chips back', body?.success === true, body?.error ?? body);
  }
}

export async function runStandalonePrizeCases({
  clubId,
  players,
  svc,
  svcRpc,
  rpc,
  part,
  step,
  one,
}) {
  const { owner } = players;
  const club = () => one(`clubs?id=eq.${clubId}&select=chip_treasury,promo_balance`);
  const chipsOf = async (role) =>
    (
      await one(
        `club_members?club_id=eq.${clubId}&user_id=eq.${players[role].userId}&select=chip_balance`
      )
    )?.chip_balance;
  const diamondsOf = async (role) =>
    (await one(`profiles?id=eq.${players[role].userId}&select=diamonds`))?.diamonds ?? 0;

  await part('Diamond Spins', async () => {
    const player = players.A;
    const terms = await rpc(owner.token, 'fn_diamond_spins_owner_terms', {
      p_club_id: clubId,
      p_agree: true,
    });
    // Reserved accounts may play in this club, as its owner allows; nowhere else.
    const open = { enabled: true, allow_fixture_accounts: true };
    const answers = [
      (await rpc(owner.token, 'fn_wheel_set_config', { p_club_id: clubId, p_patch: open })).body,
    ];
    for (const game of SPIN_GAMES)
      answers.push(
        (
          await rpc(owner.token, 'fn_diamond_game_set_config', {
            p_club_id: clubId,
            p_game: game,
            p_patch: open,
          })
        ).body
      );
    const entry = (await rpc(player.token, 'fn_diamond_games_entry', { p_club_id: clubId })).body;
    const opened =
      terms.body?.acknowledged === true &&
      answers.every((answer) => answer?.ok === true) &&
      entry?.available === true &&
      entry.host_kind === 'club' &&
      entry.host_id === clubId;
    step('Diamond Spins: the owner accepted the terms and it opened for a player', opened, {
      terms: terms.body?.error,
      answers: answers.map((answer) => answer?.error).filter(Boolean),
      entry,
    });
    if (!opened) return;

    const bank = await club();
    const funded = await rpc(owner.token, 'fn_diamond_game_fund_promo', {
      p_club_id: clubId,
      p_amount: PROMO_FUNDING,
      p_key: randomUUID(),
    });
    const moved = await club();
    step(
      'Diamond Spins: the owner funded the promo wallet from the bank, chip for chip',
      funded.body?.ok === true &&
        cents(moved.chip_treasury) === cents(bank.chip_treasury) - cents(PROMO_FUNDING) &&
        cents(moved.promo_balance) === cents(bank.promo_balance ?? 0) + cents(PROMO_FUNDING),
      { answer: funded.body?.error, bank, moved }
    );

    if (count(await diamondsOf('A')) < SPIN_DIAMONDS) {
      const given = await svcRpc('add_diamonds_to_balance', {
        p_user_id: player.userId,
        p_amount: TOP_UP_DIAMONDS,
        p_type: 'adjustment',
        p_description: 'Standalone club certificate: Diamonds for its test player',
        p_reference_id: `standalone-certificate:${randomUUID()}`,
      });
      if (given?.success !== true)
        throw Error(`the player was given no Diamonds: ${JSON.stringify(given)}`);
    }

    const ownerDay = async () => {
      const { body } = await rpc(owner.token, 'fn_diamond_spin_statements', {});
      if (body?.ok !== true) throw Error("could not read the owner's Diamond statement");
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(
        new Date()
      );
      return body.days.find((day) => day.day === today)?.net_diamonds ?? 0;
    };
    const reading = async () => {
      const { chip_treasury, promo_balance } = await club();
      return {
        playerChips: await chipsOf('A'),
        playerDiamonds: await diamondsOf('A'),
        clubChips: (cents(chip_treasury) + cents(promo_balance ?? 0)) / 100,
        ownerDay: await ownerDay(),
      };
    };
    const before = await reading();
    const ticket = await rpc(player.token, 'fn_wheel_commit', {});
    const { body: spin } = await rpc(player.token, 'fn_wheel_spin_v7', {
      p_club_id: clubId,
      p_commit_id: ticket.body?.commit_id ?? null,
      p_client_seed: 'cert',
      p_entry_diamonds: SPIN_DIAMONDS,
    });
    step(`Diamond Spins: a player spun for ${SPIN_DIAMONDS} Diamonds`, spin?.ok === true, {
      error: spin?.error ?? spin?.message,
      outcome: spin?.outcome,
      secondary: spin?.secondary?.outcome,
    });
    if (spin?.ok !== true) return;

    const paid = spinPaid(spin);
    let diamonds = 0;
    if (paid.card) {
      const { body } = await rpc(player.token, 'fn_wheel_diamond_cards_pick', {
        p_award_id: paid.card,
        p_card: 1,
      });
      step('Diamond Spins: the player picked a card', body?.ok === true, body?.error);
      diamonds = count(body?.paid_diamonds ?? 0);
    }
    if (paid.bonus) {
      const body = await playBonus({ rpc, token: player.token, award: paid.bonus });
      step(
        `Diamond Spins: the player played the ${paid.bonus.game} bonus it won`,
        body?.ok === true,
        body?.error
      );
      if (body?.ok === true) paid.chips += bonusPaid(body);
    }
    const books = spinBooks({
      before,
      after: await reading(),
      entry: SPIN_DIAMONDS,
      chips: paid.chips,
      diamonds,
    });
    step('Diamond Spins: every Diamond and every chip is accounted for', books.ok, books);
  });

  await part('promo', async () => {
    const before = { player: await chipsOf('B'), promo: (await club()).promo_balance };
    const sent = await rpc(owner.token, 'fn_club_promo_wallet_send', {
      p_club_id: clubId,
      p_to_user_id: players.B.userId,
      p_amount: PROMO_PAID,
      p_destination: 'player_wallet',
      p_reason: 'Certification promo',
      p_op_id: randomUUID(),
    });
    const paid = { player: await chipsOf('B'), promo: (await club()).promo_balance };
    step(
      "promo: the owner paid a player from the club's own promo wallet",
      sent.body?.success === true &&
        cents(paid.player) === cents(before.player) + cents(PROMO_PAID) &&
        cents(paid.promo) === cents(before.promo) - cents(PROMO_PAID),
      { answer: sent.body?.error, before, paid }
    );
    if (sent.body?.success !== true) return;
    const back = await rpc(players.B.token, 'fn_ca_give_up_promo', { p_club_id: clubId });
    const after = { player: await chipsOf('B'), promo: (await club()).promo_balance };
    step(
      'promo: the player gave it back and the club has it again',
      back.body?.success === true &&
        cents(after.player) === cents(before.player) &&
        cents(after.promo) === cents(before.promo),
      { answer: back.body?.error ?? back.body?.code, after }
    );
  });
}

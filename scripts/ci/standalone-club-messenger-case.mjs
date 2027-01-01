// CHIPS INSIDE A MESSENGER CHAT, IN A CLUB ON ITS OWN (2027-01-01), a part of
// scripts/ci/standalone-club-case.mjs.
//
// The owner sends a player 0.05 chips and takes them back, through the doors the
// two buttons in a chat use, with their retry keys. Every chip must be where it
// was, and no club may be offered to a player.
//
// Nobody may be seated and no game may be running: the club's totals are compared
// before and after. Player B is used because nothing else here pays B from the bank.
import { randomUUID } from 'node:crypto';
import { cents } from './standalone-club-case.mjs';

export const MESSENGER_CHIPS = 0.05;
const NOTE = 'Club Messenger';
const why = (answer) => answer?.body?.error ?? answer?.body?.message ?? answer?.status;

export async function runMessengerChipsCase({ clubId, players, svc, rpc, step }) {
  const { owner, A, B } = players;
  const read = async (path, column) => {
    const rows = await svc(path);
    if (!Array.isArray(rows) || rows[0]?.[column] == null)
      throw Error(`could not read ${path.split('?')[0]}`);
    return cents(rows[0][column]);
  };
  const books = async () => {
    const [bank, wallet] = [
      await read(`clubs?id=eq.${clubId}&select=chip_treasury`, 'chip_treasury'),
      await read(
        `club_members?club_id=eq.${clubId}&user_id=eq.${B.userId}&select=chip_balance`,
        'chip_balance'
      ),
    ];
    return { bank, wallet, total: bank + wallet };
  };
  const offered = async (from, to) => {
    const answer = await rpc(from.token, 'fn_messenger_chip_clubs', { p_peer: to.userId });
    if (!Array.isArray(answer.body))
      throw Error(`the chat's clubs: ${JSON.stringify(why(answer))}`);
    return answer.body.filter((club) => club.club_id === clubId).map((club) => club.role);
  };
  const ask = {
    p_club_id: clubId,
    p_amount: MESSENGER_CHIPS,
    p_reason: NOTE,
  };
  const send = {
    ...ask,
    p_to_user_id: B.userId,
    p_destination: 'player_wallet',
    p_op_id: randomUUID(),
  };
  const claim = {
    ...ask,
    p_from_user_id: B.userId,
    p_source: 'player_wallet',
    p_destination: 'club_bank',
    p_op_id: randomUUID(),
  };
  const claimBack = () => rpc(owner.token, 'fn_club_wallet_claim_back', claim);
  // Asked twice, a door answers the second time from the first.
  const twice = (first, second) =>
    first.body?.success === true &&
    second.body?.success === true &&
    second.body.replayed === true &&
    second.body.transaction_id === first.body.transaction_id;

  const [toOwner, toPlayer] = [await offered(owner, B), await offered(B, A)];
  step(
    'messenger chips: the chat offers the club to its owner and to no player',
    toOwner.join() === 'owner' && !toPlayer.length,
    { toOwner, toPlayer }
  );

  const before = await books();
  let back = null;
  try {
    const sent = await rpc(owner.token, 'fn_club_bank_send', send);
    const again = await rpc(owner.token, 'fn_club_bank_send', send);
    const held = await books();
    step(
      'messenger chips: the owner sent a player chips, once',
      twice(sent, again) &&
        held.wallet === before.wallet + cents(MESSENGER_CHIPS) &&
        held.total === before.total,
      { sent: why(sent), again: why(again), before, held }
    );
    const refused = await rpc(B.token, 'fn_club_wallet_claim_back', {
      ...claim,
      p_from_user_id: A.userId,
      p_op_id: randomUUID(),
    });
    step(
      'messenger chips: a player takes nothing from anybody',
      refused.status < 500 && refused.body?.success === false,
      why(refused)
    );
    if (sent.body?.success !== true) return;
    back = await claimBack();
    const replayed = await claimBack();
    const after = await books();
    step(
      'messenger chips: the owner took them back, and every chip is where it was',
      twice(back, replayed) && after.bank === before.bank && after.wallet === before.wallet,
      { back: why(back), replayed: why(replayed), before, after }
    );
  } finally {
    // The same key: it takes the chips back once, or answers that it already has.
    if (back === null && (await books()).wallet > before.wallet) await claimBack();
  }
}

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newestFunctionText } from './helpers/newestFunctionText';

/**
 * LAW: THE CLUB BEHIND A CHAT'S CHIP BUTTONS IS NAMED BY THE SERVER (2027-01-01).
 *
 * Send Chips and Claim Back in a Messenger chat held KINGS CLUB's id, so no other club had them,
 * although every money door behind them already took any club and decided for itself who may move
 * what. The server now names the clubs, with the cashier's own checks; the app holds none and
 * never picks one of several.
 */
const read = (name: string) => readFileSync(`src/components/messenger/dock/${name}`, 'utf8');
const BAR = read('MessengerChips.jsx');
const MOVE = read('messengerChipTransfer.mjs');
const CLUBS = read('messengerChipClubs.mjs');

describe('LAW: the club behind a chat’s chip buttons is named by the server', () => {
  it('the server asks the cashier who may move chips to whom, in open chip clubs', () => {
    const body = newestFunctionText('fn_messenger_chip_clubs').replace(/\s+/g, ' ');
    for (const check of [
      'public.fn_caller_session_is_live()',
      'public.fn_club_cashier_can_transact(c.id, v_me, p_peer)',
      'public.fn_cashier_member_is_active(c.id, p_peer)',
      "c.lifecycle_status IS DISTINCT FROM 'retired'",
      "c.asset = 'chips'",
    ])
      expect(body).toContain(check);
    expect(body).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/);
  });

  it('the app holds no club of its own, except the older note on a KINGS CLUB retry', () => {
    for (const source of [BAR, CLUBS])
      expect(source).not.toMatch(/KINGS|[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(MOVE.match(/KINGS_CLUB_UUID/g)).toHaveLength(2);
    expect(MOVE).toContain(
      "clubId === KINGS_CLUB_UUID ? 'Kings Club Messenger' : 'Club Messenger'"
    );
  });

  it('the player’s name opens the record in the chosen club, and no club by name', () => {
    const dock = read('messengerDock.mjs');
    expect(dock).not.toMatch(/kings/i);
    expect(dock).toContain("'/hub/club-arena/clubs/' + recordClub.clubId + '/members/' + playerId");
    expect(read('MessengerChat.jsx')).toContain(
      'dockAccount(conversation, actorId, undefined, recordClub)'
    );
  });

  it('moves chips through the cashier’s doors only, each with its retry key', () => {
    const named = [...MOVE.matchAll(/'(fn_[a-z_]+)'/g)].map((match) => match[1]);
    expect([...new Set(named)].sort()).toEqual([
      'fn_agent_wallet_reversible',
      'fn_can_use_club_bank',
      'fn_cashier_recipient_wallet_balances',
      'fn_club_money_panel',
      'fn_club_wallet_claim_back',
    ]);
    expect(MOVE).toContain('cashierSendRoute(managerWallet, wallet)');
    expect(MOVE).toContain('p_op_id: operationId');
    expect(MOVE).not.toMatch(/\.from\(/);
  });
});

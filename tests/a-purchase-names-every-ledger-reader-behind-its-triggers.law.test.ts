/**
 * A PURCHASE NAMES EVERY LEDGER READER BEHIND ITS TRIGGERS (2026-12-26).
 *
 * WHY THIS BROKE: 20261226023818 taught one promo message to say when a player
 * can cash out. Nothing in it touched a purchase. But the message is written by
 * a trigger, inside the add-on that pays off a promo, and its new words asked
 * fn_ca_net_deposits, which read a Horse's whole ledger. One add-on went from
 * 0.3 s to as long as 5.9 s with the event's add-on line waiting behind it.
 * Every check passed: the hot path guard follows calls, never triggers.
 *
 * This follows the triggers. From each trigger function a chip charge fires it
 * walks every call in the newest migrations and lists the functions that read a
 * table that grows with play. The list is kept per trigger, because the read of
 * December 25 was already behind another one. A new name here is a new read inside somebody's
 * purchase: prove on production that an index bounds it for the player with the
 * longest history, then add it to READERS in the same change.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus, type MigrationFile } from './helpers/migrationCorpus';

/** The tables a buy-in, entry, rebuy or add-on writes, or closes a promo in. */
const CHARGED = ['chip_ledger', 'wallet_transactions', 'ca_promo_play_through_grants'];
const GROWS_WITH_PLAY =
  /\b(?:from|join)\s+(?:only\s+)?(?:public\.)?(?:chip_ledger|wallet_transactions|chip_transactions|hand_history|ca_hand_transfers)\b/i;

/**
 * What production already ran on December 26, 2026, when 206 add-ons of the
 * Midnight Free Buy charged in 65 ms at the median and 168 ms at most.
 */
const READERS: Record<string, string[]> = {
  // The contract and prepare names run in production since September 17, 2026 (20260917181100). They
  // were unseen here until that file was saved on January 1.
  fn_accounting_transfer_document_on_insert: [
    'fn_accounting_correction_contract',
    'fn_accounting_correction_is_unverified',
    'fn_accounting_correction_prepare',
    'fn_invoice_accounting_ledger_transfer',
  ],
  fn_ca_attested_day_is_restated: ['fn_ca_ledger_day_manifest'],
  fn_ca_bankroll_challenge_on_ledger: ['bankroll_challenge_proven_balance'],
  fn_ca_chip_ledger_enrich: ['fn_ca_chip_ledger_enrich'],
  fn_ca_escrow_on_overlay_leg: ['fn_ca_tournament_escrow_chips'],
  fn_ca_escrow_on_reserve_leg: ['fn_ca_tournament_escrow_chips'],
  fn_ca_escrow_on_seat_transfer_leg: ['fn_ca_tournament_escrow_chips'],
  fn_ca_escrow_on_wallet_tx: ['fn_ca_escrow_on_wallet_tx', 'fn_ca_tournament_escrow_chips'],
  fn_ca_issuance_leg_is_registered: ['fn_ca_fund_club', 'fn_ca_register_issuance_leg'],
  fn_ca_money_path_log: [
    'fn_ca_record_tournament_accounting_credit',
    'fn_ca_tournament_escrow_chips',
    'fn_credit_player_wallet_once',
    'fn_settle_tournament_obligation_before_atomic_batch_gate',
  ],
  fn_ca_promo_custody_on_ledger: [
    'agent_transferable',
    'fn_ca_net_deposits',
    'fn_ca_promo_capture_entry_funding',
    'fn_ca_promo_consume_entry_fee',
    'fn_ca_promo_deposit_notice',
    'fn_ca_promo_entry_charge_identity',
    'fn_ca_promo_fund_from_balance',
    'fn_ca_promo_integrity_realize_event',
    'fn_ca_promo_profit_cashout',
    'fn_ca_promo_profit_event_cells',
    'fn_ca_promo_profit_realize_event',
    'fn_ca_promo_profit_record_nonwallet_event',
    'fn_ca_promo_realize_event_principal',
    'fn_ca_promo_record_event_charge',
    'fn_ca_promo_record_freeroll_winnings_grant',
    'fn_ca_promo_record_leaderboard_winnings_grant',
    'fn_ca_promo_record_rakeback_grant',
    'fn_ca_promo_record_referral_rakeback_grant',
    'fn_ca_unplayed_cashouts',
  ],
  fn_ca_promo_grant_notice: [
    'fn_ca_net_deposits',
    'fn_ca_promo_plinko_award',
    'fn_ca_promo_plinko_grants',
    'fn_ca_promo_plinko_notice',
    'fn_ca_unplayed_cashouts',
  ],
  fn_ca_promo_nonwallet_entry: [
    'fn_ca_promo_capture_entry_funding',
    'fn_ca_promo_consume_entry_fee',
    'fn_ca_promo_entry_charge_identity',
    'fn_ca_promo_integrity_record_event',
    'fn_ca_promo_integrity_roll_source',
    'fn_ca_promo_profit_apply_ticket',
    'fn_ca_promo_profit_record_nonwallet_event',
    'fn_ca_promo_profit_snapshot_ticket',
    'fn_ca_promo_record_event_charge',
    'fn_ca_promo_record_freeroll_winnings_grant',
    'fn_ca_promo_roll_event_principal',
  ],
  fn_ca_promo_play_through_on_exit: [
    'fn_ca_net_deposits',
    'fn_ca_promo_integrity_guard_exit',
    'fn_ca_promo_profit_guard_exit',
    'fn_ca_unplayed_cashouts',
    'promo_side_door_guard',
    'promo_side_moved',
  ],
  // Ruling 27 moved the body of the first into the second, for a part of a prize. Both read the one
  // ledger row that fired the trigger, by its primary key.
  fn_ca_promo_play_through_on_ledger: [
    'fn_ca_promo_add_daily_prize',
    'fn_ca_promo_add_daily_prize_part',
  ],
  fn_ca_promo_seed_custody: ['fn_ca_promo_seed_custody'],
  fn_ca_rakeback_payout_leg_is_documented: [
    'rakeback_wallet_payout_complete',
    'split_rakeback_payout_complete',
  ],
  trg_ca_club_data_fact_wallet: ['fn_ca_ledger_leg_club', 'original_treasury_gift_evidence'],
  trg_ca_reporting_follows_a_changed_fact: [
    'ca_refresh_reporting_cash_rollup',
    'ca_refresh_reporting_rollups_base',
  ],
  trg_ca_reporting_wallet_insert: ['fn_ca_ledger_leg_club', 'original_treasury_gift_evidence'],
};

const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, '');

function readersBehindTheTriggers(corpus: MigrationFile[]): Record<string, string[]> {
  const bodies = new Map<string, string>();
  const fired = new Map<string, string>();
  for (const { sql } of corpus) {
    for (const made of sql.matchAll(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:(?:public|smarter_private)\.)?"?([a-z_0-9]+)"?\s*\(/gi
    )) {
      const rest = sql.slice(made.index);
      const tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const from = tag.index + tag[0].length;
      bodies.set(made[1].toLowerCase(), strip(rest.slice(from, rest.indexOf(tag[1], from))));
    }
    for (const event of strip(sql).matchAll(
      /(CREATE)\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+"?(\w+)"?\s[^;]*?\bON\s+(?:public\.)?(\w+)\b[^;]*?EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+(?:\w+\.)?(\w+)\s*\(|(DROP)\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?\s+ON\s+(?:public\.)?(\w+)/gi
    )) {
      if (event[5]) fired.delete(`${event[7]}.${event[6]}`);
      else if (CHARGED.includes(event[3])) fired.set(`${event[3]}.${event[2]}`, event[4]);
    }
  }
  const found: Record<string, string[]> = {};
  for (const start of new Set(fired.values())) {
    const seen = new Set<string>();
    const walk = [start];
    while (walk.length > 0) {
      const fn = walk.pop()!.toLowerCase();
      const body = bodies.get(fn);
      if (seen.has(fn) || body === undefined) continue;
      seen.add(fn);
      for (const call of body.matchAll(/\b([a-z_][a-z_0-9]{5,})\s*\(/gi)) walk.push(call[1]);
    }
    const readers = [...seen].filter((fn) => GROWS_WITH_PLAY.test(bodies.get(fn)!)).sort();
    if (readers.length > 0) found[start.toLowerCase()] = readers;
  }
  return found;
}

describe('a purchase names every ledger reader behind its triggers', () => {
  const corpus = migrationCorpus();

  it('no migration adds a hidden read to a purchase unnoticed', () => {
    expect(readersBehindTheTriggers(corpus)).toEqual(READERS);
  });

  it('sees the change that slowed the December 25 add-ons', () => {
    const upTo = (version: string) =>
      readersBehindTheTriggers(corpus.filter(({ name }) => name.slice(0, 14) <= version));
    const notice = 'fn_ca_promo_grant_notice';
    expect(upTo('20261226023817')[notice] ?? []).not.toContain('fn_ca_net_deposits');
    expect(upTo('20261226023818')[notice]).toContain('fn_ca_net_deposits');
  });
});

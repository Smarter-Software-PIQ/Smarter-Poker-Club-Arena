import { migrationCorpus } from './migrationCorpus';
import { newestFunction } from './promoRulesToday';

const FILE = '_chips_follow_the_diamonds_that_paid_for_them.sql';
const source = () => {
  const file = migrationCorpus().find((m) => m.name.endsWith(FILE));
  if (!file) throw new Error(`${FILE} is missing`);
  return file.sql;
};

/** The functions of Ruling 27 a promo story needs, out of the migration itself, on the bodies it edits. */
export function chipsFollowDiamonds(): string {
  const sql = source();
  const created = (name: string) => {
    const found = sql.match(
      new RegExp(
        `CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$;`,
        'g'
      )
    );
    if (!found) throw new Error(`${name} is not in ${FILE}`);
    return found.join('\n');
  };
  const edited = (name: string) => {
    const from = sql.indexOf(`SELECT pg_temp.edit('public.${name}(`);
    const end = sql.indexOf('$n$);', from);
    if (from < 0 || end < 0) throw new Error(`${name} is not edited in ${FILE}`);
    return sql.slice(from, end + '$n$);'.length);
  };
  const between = (a: string, b: string) => sql.slice(sql.indexOf(a), sql.indexOf(b));
  return [
    between('CREATE TABLE public.diamond_purchase_lot_uses', 'CREATE TABLE public.diamond_entry_'),
    ...[
      'fn_ca_purchased_diamonds',
      'fn_ca_clip_purchase_lots',
      'fn_ca_take_purchase_lots',
      'fn_ca_consume_purchase_lots',
      'fn_ca_record_lot_uses',
      'fn_diamond_restricted_chips',
      'fn_ca_promo_add_daily_prize_part',
      'fn_ca_promo_add_daily_prize',
    ].map(created),
    newestFunction('public.fn_diamond_spin_ledger_category'),
    created('fn_ca_promo_grant_prize_leg'),
    created('fn_ca_promo_play_through_on_ledger'),
    between('CREATE FUNCTION pg_temp.edit(', "SELECT pg_temp.edit('public.deduct_diamonds("),
    newestFunction('public.deduct_diamonds'),
    edited('deduct_diamonds'),
    newestFunction('public.fn_ca_my_diamond_spin_funding_preview'),
    edited('fn_ca_my_diamond_spin_funding_preview'),
  ].join('\n');
}

/**
 * A prize as fn_diamond_game_pay_chips leaves it: one ledger row from the promo wallet, its
 * restricted part recorded, and the chips in the player's wallet.
 */
export const payPrize = (
  who: string,
  key: string,
  chips: number,
  purchased: number,
  reward: number,
  category = 'wheel_prize'
) => `
  begin;
  select set_config('app.diamond_prize_split', '${key}', true);
  insert into chip_ledger(from_type, from_entity_id, to_type, to_entity_id, category, amount, club_id, performed_by,
      status, created_at, idempotency_key)
    values ('promo_wallet', cl(), 'player_wallet', lu('${who}'), '${category}', ${chips}, cl(), lu('${who}'),
      'posted', clock_timestamp(), '${key}');
  select fn_ca_promo_grant_prize_leg('${key}', fn_diamond_restricted_chips(${chips}, ${purchased}, ${reward}));
  update club_members set chip_balance = chip_balance + ${chips} where club_id = cl() and user_id = lu('${who}');
  commit;`;

/**
 * LAW: A PRIZE FROM BOUGHT DIAMONDS IS NOT A PROMO LEAK (alert 466638, 2026-12-31).
 *
 * The owner ruled on 2026-12-30 that a spin paid mostly with bought Diamonds pays
 * regular chips. The ledger stopped recording play-through for those prizes, and the
 * leak check, which was not told, reported each one as a critical leak. The two must
 * agree, and a prize that really lost its play-through must still be reported.
 *
 * Ruling 27 (December 31) writes the split of every prize. The check reads that first
 * (tests/chips-follow-the-diamonds-that-paid.law.test.ts), and this rule is what it keeps for a
 * prize from before the split was written, so the ledger rule of its own day is played here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

const FILE = '_a_prize_from_bought_diamonds_is_not_a_promo_leak.sql';
const VERSION = '20261231171047';
/** The split of a prize is written from this migration on. */
const RULING_27 = '20270101034500';
const CHECK = 'public.fn_ca_promo_untracked_leak_check';

let s: PromoStory;
const leaks = (who: string) =>
  Number(
    s.play(`select count(*) from jsonb_array_elements(${CHECK}() -> 'leaks') e
      where (e ->> 'user_id')::uuid = lu('${who}');`)
  );

/** One prize, as fn_diamond_game_pay_chips leaves it: ledger row and receipt at one instant. */
function prize(
  who: string,
  opts: {
    category?: string;
    key?: 'wheel-prize' | 'plinko-drop' | 'choice-prize';
    bought: boolean;
    receipt?: boolean;
    spinOwner?: string;
    skipPlayThrough?: boolean;
  }
) {
  const { category = 'wheel_prize', key = 'wheel-prize', bought, receipt = true } = opts;
  const ref = { 'wheel-prize': 'v_spin', 'plinko-drop': 'v_award', 'choice-prize': 'v_round' }[key];
  const meta = {
    'wheel-prize': `jsonb_build_object('spin_id', v_spin)`,
    'plinko-drop': `'{}'::jsonb`,
    'choice-prize': `jsonb_build_object('award_id', v_award, 'round_id', v_round)`,
  }[key];
  const suffix = key === 'plinko-drop' ? ` || ':1'` : '';
  const skip = opts.skipPlayThrough ?? bought;
  s.play(`do $$
    declare v_spin uuid := gen_random_uuid(); v_award uuid := gen_random_uuid();
            v_round uuid := gen_random_uuid(); v_key text;
    begin
      v_key := '${key}:' || ${ref}${suffix};
      insert into wheel_spins(id, club_id, user_id, payout_unrestricted)
        values (v_spin, cl(), lu('${opts.spinOwner ?? who}'), ${bought});
      insert into wheel_bonus_awards(id, spin_id) values (v_award, v_spin);
      perform set_config('app.diamond_prize_unrestricted', '${skip}', true);
      insert into chip_ledger(club_id, from_type, from_entity_id, from_label, to_type, to_entity_id,
          amount, category, idempotency_key, status, created_at)
        values (cl(), 'promo_wallet', cl(), 'clubs.promo_balance', 'player_wallet', lu('${who}'),
          2, '${category}', v_key, 'posted', now());
      if ${receipt} then
        insert into chip_transactions(club_id, to_user_id, amount, transaction_type, metadata, created_at)
          values (cl(), lu('${who}'), 2, '${category}', ${meta} || jsonb_build_object('funding_key', v_key), now());
      end if;
    end $$;`);
}

beforeAll(() => {
  s = promoRulesToday();
  s.migrate('_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql');
  s.play(`
    create table if not exists wheel_spins(id uuid primary key, club_id uuid, user_id uuid,
      payout_unrestricted boolean not null default false);
    create table if not exists wheel_bonus_awards(id uuid primary key, spin_id uuid references wheel_spins(id));
    create table if not exists chip_transactions(id uuid primary key default gen_random_uuid());
    alter table chip_transactions add column if not exists club_id uuid,
      add column if not exists to_user_id uuid, add column if not exists amount numeric,
      add column if not exists transaction_type text, add column if not exists metadata jsonb,
      add column if not exists created_at timestamptz default now();
    alter table chip_ledger add column if not exists correlation_id uuid;
    alter table chip_ledger add column if not exists from_label text;
    alter table chip_ledger add column if not exists idempotency_key text;
    ${newestFunction('public.fn_ca_promo_play_through_on_ledger', RULING_27)}
    ${newestFunction(CHECK, VERSION)}
  `);
}, 240_000);
afterAll(() => s?.stop());

describe('the leak check and the ruling on bought Diamonds agree', () => {
  it('the check as it was calls a bought prize a leak, and the new one does not', () => {
    s.play(`select l_new('bought');`);
    prize('bought', { bought: true });
    prize('bought', { bought: true, key: 'plinko-drop', category: 'plinko_prize' });
    prize('bought', { bought: true, key: 'choice-prize', category: 'crossing_prize' });
    expect(leaks('bought')).toBe(3);
    s.migrate(FILE);
    expect(leaks('bought')).toBe(0);
  });

  it('a free prize has its play-through and is no leak', () => {
    s.play(`select l_new('free');`);
    prize('free', { bought: false });
    expect(leaks('free')).toBe(0);
    expect(
      s.play(`select count(*) from ca_promo_play_through_grants where user_id = lu('free');`)
    ).toBe('1');
  });

  it('a free prize that lost its play-through is still a leak, in every game', () => {
    s.play(`select l_new('lost');`);
    prize('lost', { bought: false, skipPlayThrough: true });
    prize('lost', {
      bought: false,
      skipPlayThrough: true,
      key: 'plinko-drop',
      category: 'plinko_prize',
    });
    prize('lost', {
      bought: false,
      skipPlayThrough: true,
      key: 'choice-prize',
      category: 'mines_prize',
    });
    expect(leaks('lost')).toBe(3);
  });

  it('a prize with no receipt, or from another player’s spin, is still a leak', () => {
    s.play(`select l_new('odd'); select l_new('other');`);
    prize('odd', { bought: true, receipt: false });
    prize('odd', { bought: true, spinOwner: 'other' });
    expect(leaks('odd')).toBe(2);
  });

  it('only the server may ask', () => {
    expect(
      s.play(`select has_function_privilege('authenticated', 'public.fn_ca_promo_prize_was_bought(uuid)', 'execute')
        or has_function_privilege('anon', 'public.fn_ca_promo_prize_was_bought(uuid)', 'execute');`)
    ).toBe('f');
  });

  it('the newest check still asks, and the ledger still skips on the same five games', () => {
    const check = newestFunction(CHECK);
    expect(check).toContain('fn_ca_promo_prize_was_bought(c.ledger_id)');
    const games =
      /\('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize'\)/;
    expect(check).toMatch(games);
    expect(newestFunction('public.fn_ca_promo_prize_was_bought')).toMatch(games);
    expect(newestFunction('public.fn_ca_promo_play_through_on_ledger', RULING_27)).toMatch(
      new RegExp(games.source + "\\s+AND current_setting\\('app.diamond_prize_unrestricted'")
    );
  });
});

// The errors, one at a time, in a world that is otherwise right. Each is written the way a faulty payout would
// write it: the balance and its journal row agree, because the commit-time guard already refuses anything else.
const member = (who, by) =>
  `update club_members set chip_balance=chip_balance+(${by}) where user_id=(${who})`;

// A wallet may not go below zero, so an error that takes chips is planted where there are the most to spare.
const PAYER =
  'select agent_wallet_balance from agents a where a.club_id=l.club_id and a.user_id=l.from_entity_id';
const AGENT =
  'select agent_wallet_balance from agents a where a.club_id=l.club_id and a.user_id=l.to_entity_id';

/** A jackpot share paid to a club wallet, and somebody at another table who was never dealt in. */
const SHARE = `create temp table s on commit drop as select r.*, b.table_id, b.pool_id, l.id leg, l.club_id, (select id from load.who where n=60) other
  from bbj_payout_recipients r join bbj_payouts b on b.id=r.payout_id join chip_ledger l on l.idempotency_key='bbj:'||r.payout_id||':'||r.user_id order by b.created_at desc, r.amount limit 1;`;
const PRIZE = `create temp table s on commit drop as select p.*, l.id leg, l.club_id, (select user_id from tournament_players x where x.tournament_id=p.tournament_id and x.position=3) other
  from tournament_payouts p join chip_ledger l on l.tournament_id=p.tournament_id and l.category='tournament_prize' and l.to_entity_id=p.user_id where p.position=1 order by p.created_at limit 1;`;
const HAND = `create temp table s on commit drop as select h.hand_id, h.hand_history_id, p.player_id winner,
  (select player_id from lightning_hand_player x where x.hand_id=h.hand_id and net_result<0 order by player_id limit 1) loser, p.net_result net
  from lightning_hand h join lightning_hand_player p using(hand_id) where p.net_result>0 order by h.settled_at limit 1;`;
const PERIOD = `create temp table s on commit drop as select p.*, l.id leg, l.from_type, l.from_entity_id, (select m.user_id from club_members m where m.club_id=p.club_id and m.role='player' and m.user_id<>p.user_id order by m.user_id limit 1) other
  from rakeback_period_payouts p join chip_ledger l on l.idempotency_key='round3-period:v3:'||p.rakeback_period_id where l.from_type='agent_wallet' order by (${PAYER})-l.amount desc limit 1;`;
const payer = (by) =>
  `update agents set agent_wallet_balance=agent_wallet_balance+(${by}) where club_id=(select club_id from s) and user_id=(select from_entity_id from s)`;
const again = (extra = '') =>
  `insert into chip_ledger select (jsonb_populate_record(null::chip_ledger, to_jsonb(l)||jsonb_build_object('id',gen_random_uuid(),'idempotency_key',null,'chain_seq',null,'created_at',clock_timestamp())${extra})).* from chip_ledger l where id=(select leg from s)`;

export const PLANTS = {
  jackpots: {
    'a share one cent short': `${SHARE} update bbj_payout_recipients set amount=amount-0.01 where id=(select id from s);
      update chip_ledger set amount=amount-0.01 where id=(select leg from s); ${member('select user_id from s', '-0.01')}`,
    'a share paid to somebody who was not in the hand': `${SHARE} update bbj_payout_recipients set user_id=(select other from s) where id=(select id from s);
      update chip_ledger set to_entity_id=(select other from s) where id=(select leg from s); ${member('select user_id from s', '-(select amount from s)')}; ${member('select other from s', '(select amount from s)')}`,
    'a share credited to the wrong wallet under the right name': `${SHARE} update chip_ledger set to_entity_id=(select other from s) where id=(select leg from s);
      ${member('select user_id from s', '-(select amount from s)')}; ${member('select other from s', '(select amount from s)')}`,
    'a share paid twice': `${SHARE} ${again()}; ${member('select user_id from s', '(select amount from s)')}`,
    'a share never paid': `${SHARE} delete from bbj_payout_recipients where id=(select id from s); delete from chip_ledger where id=(select leg from s); ${member('select user_id from s', '-(select amount from s)')}`,
    'the two big shares changed over': `create temp table s on commit drop as select id, loser_share, winner_share from bbj_payouts where kind='mini' order by created_at limit 1;
      update bbj_payout_recipients r set amount=case r.amount when s.loser_share then s.winner_share else s.loser_share end from s where payout_id=s.id and amount in (s.loser_share,s.winner_share)`,
    'the bank charged one cent more than was paid': `create temp table s on commit drop as select id from bbj_payouts where kind='main' order by created_at limit 1;
      update chip_ledger set amount=amount+0.01 where idempotency_key='bbj_payout:'||(select id from s); update bbj_pools set main_balance=main_balance-0.01`,
  },
  spins: {
    'a prize one cent short': `${PRIZE} update chip_ledger set amount=amount-0.01 where id=(select leg from s); update wallet_transactions set amount=amount-0.01 where related_entity_id=(select tournament_id from s) and category='prize' and user_id=(select user_id from s);
      update tournament_payouts set amount=amount-0.01 where id=(select id from s); ${member('select user_id from s', '-0.01')}; update tournament_escrow set prize_balance=prize_balance+0.01 where tournament_id=(select tournament_id from s)`,
    'a prize paid to a player who lost': `${PRIZE} update chip_ledger set to_entity_id=(select other from s) where id=(select leg from s); update wallet_transactions set user_id=(select other from s) where related_entity_id=(select tournament_id from s) and category='prize' and user_id=(select user_id from s);
      update tournament_payouts set user_id=(select other from s) where id=(select id from s); ${member('select user_id from s', '-(select amount from s)')}; ${member('select other from s', '(select amount from s)')}`,
    'a prize paid twice': `${PRIZE} ${again()}; insert into wallet_transactions select (jsonb_populate_record(null::wallet_transactions,to_jsonb(w)||jsonb_build_object('id',gen_random_uuid()))).* from wallet_transactions w where related_entity_id=(select tournament_id from s) and category='prize' and user_id=(select user_id from s);
      ${member('select user_id from s', '(select amount from s)')}`,
    'a prize never paid': `${PRIZE} delete from chip_ledger where id=(select leg from s); delete from wallet_transactions where related_entity_id=(select tournament_id from s) and category='prize' and user_id=(select user_id from s); delete from tournament_payouts where id=(select id from s);
      ${member('select user_id from s', '-(select amount from s)')}; update tournament_escrow set prize_balance=prize_balance+(select amount from s) where tournament_id=(select tournament_id from s)`,
    'a prize drawn one cent above the multiplier': `create temp table s on commit drop as select tournament_id from spin_reserve_ledger where kind='jackpot_draw' order by created_at limit 1;
      update spin_reserve_ledger set amount=amount-0.01 where tournament_id=(select tournament_id from s) and kind='jackpot_draw'; update chip_ledger set amount=amount+0.01 where tournament_id=(select tournament_id from s) and category='spin_prize'; update spin_bonus_pools set balance=balance-0.01;
      update tournament_escrow set prize_balance=prize_balance+0.01, reserve_in=reserve_in+0.01 where tournament_id=(select tournament_id from s)`,
    'the reserve one cent short of the entries': `create temp table s on commit drop as select tournament_id from spin_reserve_ledger where kind='contribution' order by created_at limit 1;
      update spin_reserve_ledger set amount=amount-0.01 where tournament_id=(select tournament_id from s) and kind='contribution'; update chip_ledger set amount=amount-0.01 where tournament_id=(select tournament_id from s) and category='spin_entry'; update spin_bonus_pools set balance=balance-0.01;
      update tournament_escrow set prize_balance=prize_balance+0.01, reserve_out=reserve_out-0.01 where tournament_id=(select tournament_id from s)`,
  },
  lightning: {
    'a winner one cent short': `${HAND} update lightning_hand_player set stack_after=stack_after-0.01, net_result=net_result-0.01 where hand_id=(select hand_id from s) and player_id=(select winner from s);
      update table_seats set stack=stack-0.01 where left_at is null and user_id=(select winner from s)`,
    'a pot given to a player who lost it': `${HAND} update table_seats set stack=stack-(select net from s) where left_at is null and user_id=(select winner from s); update table_seats set stack=stack+(select net from s) where left_at is null and user_id=(select loser from s)`,
    'a hand settled twice': `${HAND} update table_seats t set stack=stack+p.net_result from lightning_hand_player p where p.hand_id=(select hand_id from s) and p.player_id=t.user_id and t.left_at is null`,
    'a fee never banked': `${HAND} create temp table f on commit drop as select r.id, r.rake_amount, l.id leg from rake_records r join chip_ledger l on l.category='rake' and l.hand_id=r.hand_id where r.hand_id=(select hand_history_id from s);
      delete from chip_ledger where id in (select leg from f); delete from accounting_cash_bank_receipts where rake_record_id in (select id from f); delete from rake_records where id in (select id from f); update union_wallets set rake_wallet=rake_wallet-(select coalesce(sum(rake_amount),0) from f)`,
  },
  rakeback: {
    'a player paid one cent more than was earned': `${PERIOD} update rakeback_period_payouts set payout_amount=payout_amount+0.01 where id=(select id from s); update chip_ledger set amount=amount+0.01 where id=(select leg from s); ${member('select user_id from s', '0.01')} and club_id=(select club_id from s); ${payer('-0.01')}`,
    'a player short by one cent, marked paid in full': `${PERIOD} update chip_ledger set amount=amount-0.01 where id=(select leg from s); ${member('select user_id from s', '-0.01')} and club_id=(select club_id from s); ${payer('0.01')}`,
    'a payout sent to another player': `${PERIOD} update chip_ledger set to_entity_id=(select other from s) where id=(select leg from s); ${member('select user_id from s', '-(select payout_amount from s)')} and club_id=(select club_id from s); ${member('select other from s', '(select payout_amount from s)')} and club_id=(select club_id from s)`,
    'a player paid twice': `${PERIOD} ${again()}; ${member('select user_id from s', '(select payout_amount from s)')} and club_id=(select club_id from s); ${payer('-(select payout_amount from s)')}`,
    'a payout marked paid that never moved': `${PERIOD} delete from chip_ledger where id=(select leg from s); ${member('select user_id from s', '-(select payout_amount from s)')} and club_id=(select club_id from s); ${payer('(select payout_amount from s)')}`,
    'a club credited one cent short': `create temp table s on commit drop as select id leg, to_entity_id club from chip_ledger l where idempotency_key like 'union_close:%' and to_type='club_treasury' order by (select chip_treasury from clubs c where c.id=l.to_entity_id) desc limit 1;
      update chip_ledger set amount=amount-0.01 where id=(select leg from s); update clubs set chip_treasury=chip_treasury-0.01 where id=(select club from s); update union_wallets set rake_wallet=rake_wallet+0.01`,
    'two clubs paid each other’s share': `create temp table s on commit drop as select a.id a_leg, a.to_entity_id a_club, a.amount a_amount, b.id b_leg, b.to_entity_id b_club, b.amount b_amount
      from chip_ledger a join chip_ledger b on b.amount>a.amount and b.to_type='club_treasury' and b.idempotency_key like 'union_close:%' where a.to_type='club_treasury' and a.idempotency_key like 'union_close:%' order by (select chip_treasury from clubs c where c.id=b.to_entity_id)-(b.amount-a.amount) desc limit 1;
      update chip_ledger set amount=(select b_amount from s) where id=(select a_leg from s); update chip_ledger set amount=(select a_amount from s) where id=(select b_leg from s);
      update clubs set chip_treasury=chip_treasury+(select b_amount-a_amount from s) where id=(select a_club from s); update clubs set chip_treasury=chip_treasury-(select b_amount-a_amount from s) where id=(select b_club from s)`,
    'an agent’s commission one cent short': `create temp table s on commit drop as select id leg, club_id, to_entity_id agent, from_entity_id payer from chip_ledger l where category='commission' and from_type='club_treasury' order by (${AGENT}) desc limit 1;
      update chip_ledger set amount=amount-0.01 where id=(select leg from s); update agents set agent_wallet_balance=agent_wallet_balance-0.01 where club_id=(select club_id from s) and user_id=(select agent from s); update clubs set chip_treasury=chip_treasury+0.01 where id=(select payer from s)`,
    'an agent’s commission sent twice': `create temp table s on commit drop as select id leg, amount, club_id, to_entity_id agent, from_entity_id payer from chip_ledger l where category='commission' and from_type='club_treasury' order by (select chip_treasury from clubs c where c.id=l.from_entity_id)-amount desc limit 1;
      ${again()}; update agents set agent_wallet_balance=agent_wallet_balance+(select amount from s) where club_id=(select club_id from s) and user_id=(select agent from s); update clubs set chip_treasury=chip_treasury-(select amount from s) where id=(select payer from s)`,
  },
};

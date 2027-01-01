import { it } from 'vitest';
import { given, OWN, OWNER, PLAYER, UNION, unionFence } from './helpers/unionFence';
it('bank', () => {
  const s = unionFence('today');
  // the real lanes, as production takes them, in place of the stand-in
  s.play(`create or replace function fn_ca_lock_settlement_lane_for_club(p_club uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtextextended('lane:' || p_club::text, 0))$$;`);
  const as = `select set_config('test.uid', ${OWNER}::text, true) is null;`;
  const empty = (t: string, r: number) => `select 'said ' || fn_club_empties_its_bank(${OWN}, 'Own Club', ${t}, 'c0000000-0000-4000-8000-00000000000${r}')::text;`;
  const reset = () => s.play(`begin; ${given(`delete from chip_ledger; delete from ca_mint_ledger; delete from chip_transactions; delete from smarter_private.club_bank_emptying_receipts; delete from union_clubs where club_id=${OWN}; update tournaments set status=null, tournament_type=null where club_id=${OWN};
    update clubs set union_id=null, chip_treasury=99700, promo_balance=0, insurance_balance=0 where id=${OWN}; update club_members set chip_balance=0 where club_id=${OWN};
    insert into spin_bonus_pools(club_id, owner_kind, balance, seeded_amount, seed_source_wallet, is_active) values (${OWN}, 'club', 200, 200, 'chip_treasury', true) on conflict (club_id) do update set balance=200, seeded_amount=200, seed_source_wallet='chip_treasury', is_active=true;
    update bbj_pools set main_balance=100 where club_id=${OWN};`)} commit;`);
  const state = () => s.play(`select format('bank %s spins %s jackpot %s player %s burned %s receipts %s union %s', (select chip_treasury from clubs where id=${OWN}), (select balance from spin_bonus_pools where club_id=${OWN}), (select main_balance from bbj_pools where club_id=${OWN}), (select sum(chip_balance) from club_members where club_id=${OWN}), coalesce((select sum(amount) from ca_mint_ledger where action='burn'),0), (select count(*) from smarter_private.club_bank_emptying_receipts), (select count(*) from union_clubs where club_id=${OWN}))`);
  const log = (k: string, v: { first: string; second: string }) => console.log('CASE', k, '=> first', v.first.slice(0, 200).replace(/\n/g, ' '), ' second', v.second.slice(0, 230).replace(/\n/g, ' '), '||', state());
  const A = empty('100000', 1);
  const tx = (q: string) => `begin; ${q} commit;`;
  const send = `select fn_ca_declare_ledger('transfer', 'player_wallet', ${PLAYER}) is null; update clubs set chip_treasury = chip_treasury - 50 where id=${OWN}; update club_members set chip_balance = chip_balance + 50 where club_id=${OWN} and user_id=${PLAYER};`;
  const join = `insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN});`;
  const off = `select 'off ' || fn_spin_deactivate(${OWN}, ${OWNER})::text;`;
  for (const [k, a, b] of [
    ['a send, then the emptying', send, as + A], ['the emptying, then a send', as + A, send],
    ['the emptying, then a join', as + A, join], ['a join, then the emptying', join, as + A],
    ['Spins off, then the emptying', off, as + A], ['the emptying, then Spins off', as + A, off],
    ['Spins off twice', off, off],
  ] as const) { reset(); try { log(k, s.crossing(a, tx(b), 'select 1;')); } catch (e) { console.log('CASE', k, 'THREW', (e as Error).message.slice(0, 300)); } }
  s.stop();
}, 300000);

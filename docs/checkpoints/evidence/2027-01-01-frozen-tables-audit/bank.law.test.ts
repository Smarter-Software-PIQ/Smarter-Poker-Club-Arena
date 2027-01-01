import { it } from 'vitest';
import { given, OWN, OWNER, PLAYER, UNION, JOIN, unionFence } from './helpers/unionFence';
it('bank', () => {
  const s = unionFence('today');
  const as = `select set_config('test.uid', ${OWNER}::text, true) is null;`;
  const R = (n: number) => `'c0000000-0000-4000-8000-00000000000${n}'`;
  const empty = (t: string, r: string) => `select 'said ' || fn_club_empties_its_bank(${OWN}, 'Own Club', ${t}, ${r})::text;`;
  const reset = (tre = '99700', promo = '0', ins = '0') => s.play(`begin; ${given(`delete from chip_ledger; delete from ca_mint_ledger; delete from chip_transactions; delete from smarter_private.club_bank_emptying_receipts; delete from union_clubs where club_id=${OWN};
    update clubs set union_id=null, chip_treasury=${tre}, promo_balance=${promo}, insurance_balance=${ins} where id=${OWN}; update club_members set chip_balance=0 where club_id=${OWN};
    insert into spin_bonus_pools(club_id, owner_kind, balance, seeded_amount, seed_source_wallet, is_active) values (${OWN}, 'club', 200, 200, 'chip_treasury', true) on conflict (club_id) do update set balance=200, seeded_amount=200, seed_source_wallet='chip_treasury', is_active=true;
    update bbj_pools set main_balance=100 where club_id=${OWN};`)} commit;`);
  const state = () => s.play(`select format('bank %s spins %s jackpot %s player %s burned %s (%s rows) receipts %s union %s', (select chip_treasury from clubs where id=${OWN}), (select balance from spin_bonus_pools where club_id=${OWN}), (select main_balance from bbj_pools where club_id=${OWN}), (select sum(chip_balance) from club_members where club_id=${OWN}), coalesce((select sum(amount) from ca_mint_ledger where action='burn'),0), (select count(*) from ca_mint_ledger), (select count(*) from smarter_private.club_bank_emptying_receipts), (select count(*) from union_clubs where club_id=${OWN}))`);
  const log = (k: string, v: unknown) => console.log('CASE', k, '=>', JSON.stringify(v), '||', state());
  const A = empty('100000', R(1));
  const other = (q: string) => `begin; ${as.replace(/'/g, "'")} ${q} commit;`;
  reset(); log('same request twice at once', s.crossing(as + A, other(A), 'select 1;'));
  reset(); log('two requests at once', s.crossing(as + A, other(empty('100000', R(2))), 'select 1;'));
  reset(); log('emptied, first rolls back late', s.crossing(as + A, other(A), 'rollback; begin;'));
  const claim = `update clubs set chip_treasury = chip_treasury - 50 where id=${OWN}; update club_members set chip_balance = chip_balance + 50 where club_id=${OWN} and user_id=${PLAYER}; insert into chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id) values ('club_treasury', ${OWN}, 'player_wallet', ${PLAYER}, 50, 'transfer', ${OWN});`;
  reset(); log('bank sends a player 50, then emptied at once', s.crossing(claim, other(A), 'select 1;'));
  reset(); log('emptied, then bank sends 50 at once', s.crossing(as + A, `begin; ${claim} commit;`, 'select 1;'));
  reset(); log('emptied while it joins', s.crossing(as + A, `begin; ${JOIN} commit;`, 'select 1;'));
  reset(); log('joins while emptied', s.crossing(`select 1 from clubs where id=${OWN} for update;`, other(A), `${JOIN}`));
  for (const [t, p, i] of [['0.005', '0', '0'], ['99.995', '0.004', '0.001'], ['-5', '10', '0'], ['99700', '0', '-3']]) {
    reset(t, p, i);
    const total = s.play(`begin; ${as} select 'T' || (fn_club_bank_emptying_state(${OWN})->>'total'); rollback;`).split('T').pop()!;
    let said; try { said = s.play(`begin; ${as} ${empty(total, R(3))} commit;`); } catch (e) { said = (e as Error).message.slice(0, 260); }
    log(`treasury ${t} promo ${p} insurance ${i} total ${total}`, said);
  }
  s.stop();
}, 300000);

import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { PromoStory } from './helpers/promoStory';
import { given, OWN, OWNER, unionFence } from './helpers/unionFence';
const fx = (n: string) => readFileSync('tests/fixtures/diamond-prize-splits/' + n, 'utf8');
const short = (v: { first: string; second: string }) => `first ${v.first.replace(/\s+/g, ' ').slice(0, 160)} | second ${v.second.replace(/WARNING:[^\n]*\n/g, '').replace(/\s+/g, ' ').slice(0, 260)}`;
it('splits', () => {
  const s = PromoStory.empty();
  try {
    for (const f of ['production-2026-12-31.sql', 'world.sql', 'play.sql']) s.play(fx(f));
    s.migrate('_chips_follow_the_diamonds_that_paid_for_them.sql');
    const u = (n: number) => `lab.u(${n})`;
    const look = (n: number) => s.play(`select format('chips %s promo %s wallet %s packs %s | split %s/%s/%s | ledger %s', lab.chips(${u(n)}), lab.promo(${u(n)}), lab.dia(${u(n)}), lab.lots(${u(n)}), (select sum(prize) from diamond_chip_prize_splits where player_id=${u(n)}), (select sum(regular) from diamond_chip_prize_splits where player_id=${u(n)}), (select sum(restricted) from diamond_chip_prize_splits where player_id=${u(n)}), (select sum(amount) from chip_ledger where to_entity_id=${u(n)} and to_type='player_wallet'))`);
    const log = (k: string, v: unknown, n: number) => console.log('CASE', k, '=>', typeof v === 'string' ? v : JSON.stringify(v), '||', look(n));
    const fund = `select lab.fund(1e6, 1e6, 1e6);`;
    const hold = (n: number, r: number, b: number) => s.play(`begin; ${r ? `select lab.reward(${u(n)}, ${r}) is null;` : ''} ${b ? `select lab.buy(${u(n)}, ${b}) is null;` : ''} commit;`);
    s.play(`begin; ${fund} commit;`);
    // one spin request sent twice at once
    hold(5, 500, 1000);
    s.play(`create table lab.pid as select '11111111-1111-4111-8111-111111111111'::uuid id, md5('x')||md5('y') seed;
      do $$ declare seed text; i int := 0; d record; begin loop i := i+1; seed := md5('q'||i)||md5(i||'z'); select * into d from fn_diamond_sealed_wheel_draw(seed,'c7',1,null::smallint,null::text); exit when d.ord=2; end loop;
      insert into wheel_seed_commits(id,user_id,server_seed,server_seed_hash) values('11111111-1111-4111-8111-111111111111',lab.u(5),seed,encode(extensions.digest(seed,'sha256'),'hex')); end $$;`);
    const spin = `select lab.act(${u(5)}); set local role authenticated; select r->>'ok' || ' ' || coalesce(r->>'error','') || coalesce(r->'prize_split'->>'restricted','') from fn_wheel_spin_v7(lab.cl(),'11111111-1111-4111-8111-111111111111','c7',1500,'paid',null) r; reset role;`;
    log('one spin request twice at once', short(s.crossing(spin, `begin; ${spin} commit;`, 'select 1;')), 5);
    // two stakes at once on a wallet that holds one
    hold(6, 50, 50);
    const st = (n: number, a: number, ref: string) => `select lab.act(null); select r->>'success' || coalesce(r->>'error','') from add_diamonds_to_balance(${u(n)}, -${a}::bigint, 'pvp_stake', 'lab', '${ref}') r;`;
    log('two stakes of 80 from 100', short(s.crossing(st(6, 80, 'pvp_stake_a_6'), `begin; ${st(6, 80, 'pvp_stake_b_6')} commit;`, 'select 1;')), 6);
    // refund of one stake twice at once, same and different references
    const back = (n: number, a: number, ref: string) => `select lab.act(null); select r->>'success' || ' ret ' || coalesce(r->>'purchased_returned','-') || coalesce(r->>'error','') from add_diamonds_to_balance(${u(n)}, ${a}::bigint, 'refund', 'lab', '${ref}') r;`;
    log('one refund twice at once', short(s.crossing(back(6, 80, 'pvp_refund_a_6'), `begin; ${back(6, 80, 'pvp_refund_a_6')} commit;`, 'select 1;')), 6);
    hold(7, 0, 100);
    s.play(`begin; ${st(7, 100, 'pvp_stake_c_7')} commit;`);
    log('two refund names for one stake at once', short(s.crossing(back(7, 100, 'pvp_refund_c_7'), `begin; ${back(7, 100, 'pvp_tie_refund_c_7')} commit;`, 'select 1;')), 7);
    // stake while a card refund runs
    s.play(`begin; select lab.buy(${u(8)}, 200, '22222222-2222-4222-8222-222222222222') is null; select lab.reward(${u(8)}, 50) is null; commit;`);
    log('card refund while a stake is paid', short(s.crossing(`select lab.cardback('22222222-2222-4222-8222-222222222222') is null;`, `begin; ${st(8, 120, 'pvp_stake_d_8')} commit;`, 'select 1;')), 8);
    hold(9, 0, 0 || 1);
    // rounding: every split of small prizes adds up, promo is never short
    console.log('CASE rounding =>', s.play(`select count(*) || ' wrong of ' || (select count(*) from generate_series(1,300) c, generate_series(0,60) p, generate_series(0,60) r where p+r>0) from generate_series(1,300) c, generate_series(0,60) p, generate_series(0,60) r, lateral (select fn_diamond_restricted_chips(c/100.0, p, r) x) q where p+r>0 and (x > c/100.0 or x < 0 or (p>0 and x < c/100.0*r/(p+r)) or (p>0 and x >= c/100.0*r/(p+r)+0.01) or x<>round(x,2))`));
    console.log('CASE odd prizes =>', s.play(`select string_agg(format('%s: %s', p, fn_diamond_restricted_chips(p, 1, 2)), ', ') from unnest(array[0.005, 0.015, 1.005, 0.001, 99999999.999]) p`));
    console.log('CASE leaks =>', s.play(`begin; select lab.act(null); select fn_ca_promo_untracked_leak_check()->>'leak_count'; rollback;`).split('\n').pop());
  } finally { s.stop(); }
}, 300000);
it('spins pool', () => {
  const s = unionFence('today');
  try {
    const state = () => s.play(`select format('pool %s bank %s promo %s out of pool %s alerts %s', (select balance from spin_bonus_pools where club_id=${OWN}), (select chip_treasury from clubs where id=${OWN}), (select promo_balance from clubs where id=${OWN}), (select coalesce(sum(amount),0) from chip_ledger where from_type='spin_reserve'), (select count(*) from financial_alerts))`);
    const [A, B] = ['1', '2'].map((n) => `'f0000000-0000-4000-8000-00000000000${n}'`);
    const reset = (active: boolean, on = 'RUNNING') => s.play(`begin; ${given(`delete from tournaments; delete from tournament_players; delete from chip_ledger; delete from financial_alerts; update clubs set chip_treasury=0, promo_balance=0 where id=${OWN};
      insert into spin_bonus_pools(club_id, owner_kind, balance, seeded_amount, seed_source_wallet, is_active) values (${OWN}, 'club', 1250, 200, 'chip_treasury', true) on conflict (club_id) do update set balance=1250, seeded_amount=200, seed_source_wallet='chip_treasury', is_active=true, deactivated_at=null, surplus_returned=0, seed_returned_amount=0;
      insert into tournaments(id, club_id, tournament_type, status, started_at) values (${A}, ${OWN}, 'SPIN', '${on}', now()), (${B}, ${OWN}, 'SPIN', '${on}', now());`)} commit; ${active ? '' : `begin; select fn_spin_deactivate(${OWN}, ${OWNER}); commit;`}`);
    const end = (id: string) => `update tournaments set status = 'COMPLETED' where id = ${id};`;
    const off = `select fn_spin_deactivate(${OWN}, ${OWNER})->>'balance';`;
    const log = (k: string, v: { first: string; second: string }) => { console.log('CASE', k, '=>', short(v), '||', state()); console.log('   then the sweep', s.play(`select fn_spin_expire_unfilled(50)->>'pools_returned'`), state()); };
    reset(false); log('two last Spins end at once', s.crossing(end(A), `begin; ${end(B)} commit;`, 'select 1;'));
    reset(true); s.play(`begin; ${end(A)} commit;`); log('the last Spin ends while Spins are turned off', s.crossing(end(B), `begin; ${off} commit;`, 'select 1;'));
    reset(true); s.play(`begin; ${end(A)} commit;`); log('Spins are turned off while the last Spin ends', s.crossing(off, `begin; ${end(B)} commit;`, 'select 1;'));
    reset(false); s.play(`begin; ${end(A)} commit;`); log('the sweep and the last Spin at once', s.crossing(end(B), `select fn_spin_expire_unfilled(50)->>'pools_returned';`, 'select 1;'));
  } finally { s.stop(); }
}, 300000);

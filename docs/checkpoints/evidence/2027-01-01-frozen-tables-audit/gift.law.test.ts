import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { PromoStory } from './helpers/promoStory';
const fx = (n: string) => readFileSync('tests/fixtures/diamond-prize-splits/' + n, 'utf8');
it('gift race', () => {
  const s = PromoStory.empty();
  try {
    for (const f of ['production-2026-12-31.sql', 'world.sql', 'play.sql']) s.play(fx(f));
    s.migrate('_chips_follow_the_diamonds_that_paid_for_them.sql');
    s.play(readFileSync(process.env.GIFT!, 'utf8').trimEnd() + ';');
    s.play(`create table if not exists live_gifts(id uuid default gen_random_uuid(), stream_id uuid, sender_id uuid, receiver_id uuid, amount integer, message text);`);
    s.play(`set session_replication_role = replica; insert into live_streams(id, broadcaster_id, status) values ('e0000000-0000-4000-8000-000000000001', lab.u(6), 'live');`);
    s.play(`begin; select lab.reward(lab.u(5), 100) is null; select lab.buy(lab.u(5), 100) is null; commit;`);
    const st = (t: string) => console.log('STATE', t, s.play(`select format('sender wallet %s, in packs %s, giftable %s; broadcaster %s', lab.dia(lab.u(5)), lab.lots(lab.u(5)), fn_ca_giftable_balance(lab.u(5)), lab.dia(lab.u(6)))`));
    st('start');
    const gift = (r: string) => `select lab.act(lab.u(5)); select send_stream_gift('e0000000-0000-4000-8000-000000000001', 100, null, '${r}') ->> 'success';`;
    console.log('ALONE', s.play(`begin; ${gift('a1')} ${gift('a2')} rollback;`).split('\n').join(' | '));
    console.log('RACE', JSON.stringify(s.crossing(gift('r1'), `begin; ${gift('r2')} commit;`, 'select 1;')));
    st('after two gifts at once');
    console.log('MINT', s.play(`begin; select lab.act(null); select fn_ca_mint('diamonds','player',lab.u(5),100,'A reward given to the player','m1','promotional')->>'ok'; commit;`));
    st('after a 100 reward from the Mint');
    console.log('SPIN', s.play(`begin; select lab.fund(1e6,0,0); select lab.spin(lab.u(5),100,2)->'prize_split'; select format('chips %s promo %s', lab.chips(lab.u(5)), lab.promo(lab.u(5))); rollback;`));
  } finally { s.stop(); }
}, 300000);

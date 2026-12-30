import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Run inside the disposable streak harness with the real calendar, grants and issuer.
export async function testRewardEvents({ root, slurp, person, claim, day }) {
  const club = randomUUID();
  const staff = await person({ lane: 'arena' });
  const owner = await person({ lane: 'arena' });
  const players = [await person({ lane: 'arena' }), await person({ lane: 'arena' })];
  await root.query(
    'CREATE TABLE IF NOT EXISTS public.clubs(id uuid PRIMARY KEY,name text,owner_id uuid); ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS club_id uuid'
  );
  await root.query("INSERT INTO public.clubs(id,name,owner_id) VALUES ($1,'River Club',$2)", [
    club,
    owner.id,
  ]);
  const ids = [owner.id, ...players.map((p) => p.id)];
  await root.query('UPDATE public.club_members SET club_id=$1 WHERE user_id=ANY($2::uuid[])', [
    club,
    ids,
  ]);
  await root.query('DELETE FROM public.test_live_staff WHERE user_id=ANY($1::uuid[])', [ids]);
  await root.query(
    await slurp('supabase/migrations/20261230173751_member_reward_events_and_receipt_support.sql')
  );
  const call = async (m, action, input = {}) =>
    (await m.c.query('SELECT public.sp_reward_events_v1($1,$2) AS result', [action, input])).rows[0]
      .result;
  const config = {
    club,
    title: 'Club day',
    starts: day,
    ends: day,
    goal: 1,
    lane: 'arena',
    item: 'cosmetic-crownframe',
    budget: 1,
  };
  const [a] = players;
  await assert.rejects(call(a, 'desk'), { code: '42501' });
  await assert.rejects(call(a, 'create', config), { code: '42501' });
  await assert.rejects(call(owner, 'create', { ...config, club: null }), { code: '42501' });
  await assert.rejects(call(owner, 'create', { ...config, item: 'arena-bank' }), { code: '22023' });
  const event = await call(owner, 'create', config);
  assert.deepEqual(await call(owner, 'create', config), event);
  const publication = { ...event, revision: 1 };
  await assert.rejects(call(owner, 'toggle', publication), { code: '42501' });
  assert.deepEqual((await call(a, 'list', { club })).events, []);
  await call(staff, 'toggle', publication);
  await assert.rejects(call(staff, 'toggle', publication), { code: 'P0002' });
  await assert.rejects(call(a, 'claim', event), { code: '22023' });
  const receipt = { date: day, lane: 'arena', reason: 'Check wallet' };
  await assert.rejects(call(a, 'report', receipt), { code: '22023' });
  for (const p of players) await claim(p, await p.status());
  assert.equal((await call(a, 'list', { club })).events[0].progress, 1);
  await root.query('UPDATE public.club_members SET is_active=false WHERE user_id=$1', [a.id]);
  await assert.rejects(call(a, 'claim', event), { code: '22023' });
  await root.query('UPDATE public.club_members SET is_active=true WHERE user_id=$1', [a.id]);
  const balances = await Promise.all(players.map((p) => p.balance()));
  const race = await Promise.allSettled(players.map((p) => call(p, 'claim', event)));
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  const winner = players[race.findIndex((r) => r.status === 'fulfilled')];
  assert.deepEqual(await call(winner, 'claim', event), event);
  assert.equal(
    (
      await root.query(
        'SELECT count(*)::int n FROM smarter_private.daily_v1_ownership WHERE user_id=ANY($1::uuid[]) AND item=$2',
        [ids, config.item]
      )
    ).rows[0].n,
    1
  );
  assert.deepEqual(await Promise.all(players.map((p) => p.balance())), balances);
  const ticket = await call(a, 'report', receipt);
  assert.deepEqual(await call(a, 'report', receipt), ticket);
  await assert.rejects(call(a, 'resolve', { ...ticket, resolution: 'Fixed' }), { code: '42501' });
  const desk = await call(staff, 'desk');
  assert.equal(desk.events[0].issued, 1);
  assert.equal(desk.cases[0].wallet, 5);
  assert.equal(desk.cases[0].journal, 5);
  assert.equal(desk.terms.free, 600);
  assert.equal(desk.terms.vip, 1200);
  await call(staff, 'resolve', { ...ticket, resolution: 'Matched receipt' });
  assert.equal((await call(a, 'list', { club })).cases[0].resolution, 'Matched receipt');
  assert.equal((await call(players[1], 'list', { club })).cases.length, 0);
  assert.equal((await call(staff, 'desk')).audit[0].action, 'resolve');
  console.log(
    'PASS authenticated event approval, one-copy race, scoped receipts, support and reconciliation'
  );
}

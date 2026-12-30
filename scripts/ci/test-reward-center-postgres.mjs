import assert from 'node:assert/strict';

export default async function testCenter({ root, slurp, person, claim, day }) {
  await root.query(`
 CREATE TABLE IF NOT EXISTS public.training_user_achievements(user_id uuid,achievement_id text,unlocked_at timestamptz);
 CREATE TABLE IF NOT EXISTS public.training_achievement_definitions(id text PRIMARY KEY,name text);
 CREATE TABLE IF NOT EXISTS public.blocked_users(blocker_id uuid,blocked_id uuid);
 CREATE TABLE IF NOT EXISTS public.user_blocks(blocker_id uuid,blocked_id uuid);
 INSERT INTO public.training_achievement_definitions(id,name) SELECT 't'||i,'Badge '||i FROM generate_series(1,4) i;
 `);
  await root.query(
    await slurp(
      'supabase/migrations/20261230174030_reward_profile_milestones_and_member_settings.sql'
    )
  );
  const owner = await person({ lane: 'arena', ago: [1, 2, 4, 5] }),
    viewer = await person();
  const rpc = async (m, action = 'status', input = {}, target = null) =>
    (
      await m.c.query('select public.sp_reward_center_v1($1,$2,$3,$4) r', [
        m.id,
        action,
        input,
        target,
      ])
    ).rows[0].r;
  const profile = () => rpc(viewer, 'profile', {}, owner.id);
  await assert.rejects(viewer.c.query('select public.sp_reward_center_v1($1)', [owner.id]), {
    code: '42501',
  });
  await assert.rejects(viewer.c.query('select * from smarter_private.reward_showcase'), {
    code: '42501',
  });
  await assert.rejects(rpc(viewer, 'archive', { lane: 'all' }, owner.id), { code: '42501' });
  await assert.rejects(rpc(owner, 'save', { key: 'xp', value: 100 }));
  await assert.rejects(rpc(owner, 'save', { key: 'hour', value: 24 }));
  await owner.visit();
  assert.equal((await rpc(owner)).stats.best, 2);
  assert.equal((await rpc(owner)).xp, 40, 'Hub stamps do not award XP');
  await claim(owner, await owner.status());
  const before = await owner.balance();
  const s = await rpc(owner);
  assert.equal(s.stats.best, 3);
  assert.equal(s.stats.checkins, 5);
  assert.equal(s.xp, 50);
  const rows = (await rpc(owner, 'archive', { lane: 'arena', offset: 0 })).receipts;
  assert.equal(rows.length, 5);
  assert.equal(rows[0].date, day);
  assert.equal(rows[0].diamonds, s.stats.diamonds);
  const pin = (id, value = true) => rpc(owner, 'save', { key: 'pin', id, value });
  await assert.rejects(pin('t1'));
  await root.query(
    "insert into public.training_user_achievements(user_id,achievement_id,unlocked_at) select $1,id,now() from public.training_achievement_definitions where id in ('t1','t2','t3','t4')",
    [owner.id]
  );
  await pin('t1');
  await pin('t1');
  await pin('t2');
  await pin('t3');
  await assert.rejects(pin('t4'));
  assert.deepEqual(await profile(), {});
  await rpc(owner, 'save', { key: 'public', value: true });
  await rpc(owner, 'save', { key: 'compact', value: true });
  const shown = await profile();
  assert.deepEqual(Object.keys(shown).sort(), ['badges', 'level']);
  assert.equal(shown.level, 3);
  assert.equal(shown.badges.length, 3);
  await pin('t1', false);
  assert.equal((await profile()).badges.length, 2);
  await root.query('INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES($1,$2)', [
    viewer.id,
    owner.id,
  ]);
  assert.deepEqual(await profile(), {});
  assert.equal(await owner.balance(), before);
  console.log(
    'PASS reward center privacy, earned ranks, profile consent, block and immutable receipt history'
  );
}

import assert from 'node:assert/strict';

// Uses the real v4 claims, authenticated roles and isolated database from the streak proof.
export default async function collectionProof({ root, slurp, person, claim, day, connect }) {
  await root.query(
    await slurp(
      'supabase/migrations/20261230174552_member_collection_milestones_and_cosmetic_exchanges.sql'
    )
  );
  const m = await person({ lane: 'arena', ago: [6, 5, 4, 3, 2, 1] });
  const rpc = async (action = 'status', key = '', item = '', client = m.c) =>
    (await client.query('SELECT public.sp_reward_collection($1,$2,$3) s', [action, key, item]))
      .rows[0].s;
  const equip = async (id) =>
    (await m.c.query("select public.sp_daily_rewards_v1('arena','equip',null,$1) s", [id])).rows[0]
      .s;
  assert.equal((await rpc()).chest, null);
  assert.equal((await rpc('choose', 'day:7', 'surprise')).error, 'choice_changed');
  await claim(m, await m.status());
  const balance = await m.balance();
  const first = await rpc();
  assert.equal(first.chest.key, 'day:7');
  assert.equal(first.month.length, 4);
  const ownedAtOpen = (await m.status()).owned;
  assert.deepEqual(
    first.chest.options,
    [...first.month].filter((id) => !ownedAtOpen.includes(id)).sort()
  );
  assert.equal((await rpc('choose', 'day:7', 'arena-bank')).error, 'choice_changed');
  await assert.rejects(
    () => m.c.query('SELECT * FROM smarter_private.collection_receipts'),
    /permission denied/i
  );
  const other = await connect();
  await other.query(
    "SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)",
    [JSON.stringify({ role: 'authenticated', sub: m.id }), m.id]
  );
  await other.query('SET ROLE authenticated');
  const [left, right] = await Promise.all([
    rpc('choose', 'day:7', 'surprise'),
    rpc('choose', 'day:7', 'surprise', other),
  ]);
  assert.equal(left.received, right.received);
  assert.ok(first.chest.options.includes(left.received));
  assert.equal((await rpc()).history.length, 1);
  assert.equal((await rpc('favorite', '', 'imaginary')).error, 'not_owned');
  await rpc('favorite', '', left.received);
  assert.deepEqual((await rpc('favorite', '', left.received, other)).favorites, [left.received]);
  assert.deepEqual((await rpc('remove', '', left.received)).favorites, []);
  await equip(left.received);
  await rpc('save', '1');
  await rpc('unequip', '', left.received);
  assert.ok(!(await m.status()).equipped.some((e) => e.item === left.received));
  await rpc('apply', '1');
  assert.ok((await m.status()).equipped.some((e) => e.item === left.received));
  await root.query("SELECT smarter_private.daily_v1_add_item($1,'arena-ice',$2)", [m.id, day]);
  await equip('arena-ice');
  await rpc('save', '2');
  await root.query(
    "UPDATE smarter_private.daily_v1_ownership SET active_until=now()-interval '1 second' WHERE user_id=$1 AND item='arena-ice'",
    [m.id]
  );
  await rpc('apply', '1');
  assert.equal((await rpc('apply', '2')).error, 'preset_expired');
  assert.ok((await m.status()).equipped.some((e) => e.item === left.received));
  for (const id of first.month.filter((id) => id !== left.received)) {
    await root.query('SELECT smarter_private.daily_v1_add_item($1,$2,$3)', [m.id, id, day]);
  }
  const completed = await rpc();
  assert.equal(completed.credits, 1);
  assert.match(completed.token, /^month:/);
  assert.equal((await rpc('exchange', completed.token, 'arena-bank')).error, 'choice_changed');
  const id = completed.exchange[0];
  await Promise.all([
    rpc('exchange', completed.token, id),
    rpc('exchange', completed.token, id, other),
  ]);
  assert.equal((await rpc()).credits, 0);
  assert.equal((await rpc()).history.length, 2);
  assert.ok((await m.status()).owned.includes(id));
  await root.query(
    "SELECT smarter_private.daily_v1_add_item($1,'shelf-shelfgrid',$2::date-i) FROM generate_series(1,2) i",
    [m.id, day]
  );
  assert.equal((await rpc()).credits, 1);
  assert.equal(await m.balance(), balance);
  const outsider = await person({ lane: 'arena' });
  assert.equal((await rpc('status', '', '', outsider.c)).history.length, 0);
  console.log(
    'PASS Collection chest race, monthly bonus, credit replay, presets, expired trial, account isolation and unchanged balance'
  );
}

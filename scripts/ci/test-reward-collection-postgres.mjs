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
  await monthlySets({ root, slurp, person, claim, day, rpc });
  console.log(
    'PASS Collection chest race, monthly bonus, credit replay, presets, expired trial, account isolation and unchanged balance'
  );
}

/** Each month's own four pieces: what is offered, what it is worth, and what it leaves alone. */
async function monthlySets({ root, slurp, person, claim, day, rpc }) {
  const one = async (sql, args = []) => (await root.query(sql, args)).rows[0].r;
  const set = (d) => one('SELECT smarter_private.collection_set($1::date) r', [d]);
  const before = await Promise.all(['2026-12-01', '2026-12-30'].map(set));
  const { readdirSync } = await import('node:fs');
  const file = readdirSync('supabase/migrations').find((name) =>
    name.endsWith('_each_month_has_its_own_original_cosmetic_set.sql')
  );
  await root.query(await slurp('supabase/migrations/' + file));
  assert.deepEqual(
    await Promise.all(['2026-12-01', '2026-12-30'].map(set)),
    before,
    'A date already earned keeps the set it was earned under'
  );
  const seen = new Set();
  for (let month = 1; month <= 12; month++) {
    const pieces = await set(`2027-${String(month).padStart(2, '0')}-28`);
    assert.equal(pieces.length, 4);
    for (const id of pieces) {
      assert.ok(!seen.has(id), id + ' is offered in one month only');
      seen.add(id);
    }
  }
  assert.deepEqual(await set('2028-01-09'), await set('2027-01-09'), 'A missed set returns');
  const slots = await one(
    "SELECT array_agg(DISTINCT smarter_private.daily_v1_item_slot(id)) r FROM smarter_private.daily_v1_items WHERE kind='Monthly Cosmetic'"
  );
  assert.deepEqual(slots.sort(), ['badge', 'deck', 'frame', 'pin']);

  // Play this month as if its set had started, through the real claim, chest and equip.
  await root.query(
    "INSERT INTO smarter_private.reward_month_sets SELECT date_trunc('month',$1::date)::date,theme,items FROM smarter_private.reward_month_sets WHERE starts='2027-05-01' ON CONFLICT(starts) DO UPDATE SET items=excluded.items",
    [day]
  );
  const m = await person({ lane: 'arena', ago: [6, 5, 4, 3, 2, 1] });
  await claim(m, await m.status());
  const balance = await m.balance();
  const open = await rpc('status', '', '', m.c);
  assert.deepEqual([...open.chest.options].sort(), [...open.month].sort());
  assert.ok(open.month.every((id) => id.startsWith('cosmetic-m2705-')));
  const other = open.month.map((id) => id.replace('m2705', 'm2706'))[0];
  assert.equal((await rpc('choose', 'day:7', other, m.c)).error, 'choice_changed');
  const frame = 'cosmetic-m2705-frame';
  assert.equal((await rpc('choose', 'day:7', frame, m.c)).received, frame);
  assert.equal((await rpc('choose', 'day:7', 'cosmetic-m2705-pin', m.c)).received, frame);
  const wear = async (id) =>
    (await m.c.query("select public.sp_daily_rewards_v1('arena','equip',null,$1) s", [id])).rows[0]
      .s;
  await root.query("SELECT smarter_private.daily_v1_add_item($1,'cosmetic-crownframe',$2)", [
    m.id,
    day,
  ]);
  await wear('cosmetic-crownframe');
  const worn = (await wear(frame)).equipped.filter((e) => e.catalogSlot === 'frame');
  assert.deepEqual(
    worn.map((e) => e.item),
    [frame],
    'One frame at a time'
  );
  for (const id of open.month)
    await root.query('SELECT smarter_private.daily_v1_add_item($1,$2,$3)', [m.id, id, day]);
  const done = await rpc('status', '', '', m.c);
  assert.equal(done.credits, 1, 'A finished set still earns its one credit');
  assert.ok(!done.exchange.some((id) => /^cosmetic-m\d/.test(id)), 'No month can be bought');
  assert.equal(await m.balance(), balance, 'No Diamonds move');
  console.log('PASS Monthly sets: own pieces, earned dates kept, no exchange, no Diamonds');
}

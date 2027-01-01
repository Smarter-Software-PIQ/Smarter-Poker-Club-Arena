import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Called only from the disposable PostgreSQL daily-rewards fixture.
export async function testConnectedMissions(root, person, day) {
  await root.query(`
    CREATE TABLE public.training_attempts(id uuid PRIMARY KEY,user_id uuid,game_id text,session_kind text,
      practice_only boolean,status text,started_at timestamptz);
    CREATE TABLE public.training_attempt_hands(attempt_id uuid,hand_ordinal int,status text,scored_at timestamptz,
      PRIMARY KEY(attempt_id,hand_ordinal))`);
  await root.query(
    await readFile(
      new URL(
        '../../supabase/migrations/20261230174812_daily_missions_use_verified_training_and_trivia.sql',
        import.meta.url
      ),
      'utf8'
    )
  );
  const m = await person();
  const mission = async (player, action = 'sync', index = null, token = null) =>
    (
      await player.c.query("SELECT public.sp_daily_rewards_v1('missions',$1,$2,NULL,$3,$4) s", [
        action,
        day,
        index,
        token,
      ])
    ).rows[0].s;
  const source = randomUUID();
  const before = await m.balance();
  let s = await mission(m);
  const previous = s.practice[2].activity;
  const token = (activity, game = 'cash-003') => 'linked:' + activity + ':' + game;
  const link = (key) => mission(m, 'step', 2, key);
  assert.deepEqual(s.practice[2].connected, {});
  assert.equal((await link(token(previous))).ok, false);
  await assert.rejects(m.c.query('SELECT smarter_private.reward_connections($1,$2)', [m.id, day]), {
    code: '42501',
  });
  await root.query(
    `INSERT INTO public.training_attempts VALUES
    ($1,$2,'cash-003','campaign',false,'open',now()),
    (gen_random_uuid(),gen_random_uuid(),'cash-005','campaign',false,'completed',now()),
    (gen_random_uuid(),$2,'cash-006','campaign',false,'completed',now()-interval '2 days'),
    (gen_random_uuid(),$2,'cash-007','replay',true,'completed',now()),
    (gen_random_uuid(),$2,'cash-099','campaign',false,'completed',now())`,
    [source, m.id]
  );
  await root.query(`INSERT INTO public.training_attempt_hands
    SELECT id,i,CASE WHEN game_id='cash-003' AND i=3 THEN 'allocated' ELSE 'scored' END,now()
    FROM public.training_attempts CROSS JOIN generate_series(1,3) i`);
  const partial = (await mission(m)).practice[2].connected;
  assert.deepEqual(Object.keys(partial), ['cash-003']);
  assert.equal(partial['cash-003'].score, 2);
  assert.equal((await link(token(previous))).ok, false);
  s = await mission(m, 'swap', 2, previous + ':0');
  const current = s.practice[2].activity;
  assert.notEqual(current, previous);
  await root.query(
    "UPDATE public.training_attempt_hands SET status='scored' WHERE attempt_id=$1 AND hand_ordinal=3",
    [source]
  );
  assert.equal((await link(token(previous))).ok, false);
  assert.equal((await mission(m, 'step', 0, token(current))).ok, false);
  s = await link(token(current));
  assert.equal(s.practice[2].linked, 'cash-003');
  assert.equal(s.practice[2].swapped, true);
  assert.equal((await link(token(current))).ok, false);
  for (const task of s.practice.slice(0, 2)) {
    for (let i = 0; i < task.goal; i++)
      s = await mission(m, 'step', task.index, task.activity + ':' + i);
    assert.equal(s.claimed, true);
    // Only two Arena activities qualify for the existing diamond award.
    assert.equal(s.receipt.diamonds, task.index === 0 ? 0 : 5);
    assert.equal(await m.balance(), before + s.receipt.diamonds);
  }
  assert.equal((await mission(m)).receipt.diamonds, 5);
  assert.equal(await m.balance(), before + 5);

  const other = await person();
  const trivia = token((await mission(other)).practice[2].activity, 'trivia');
  await root.query(
    `INSERT INTO public.trivia_session_results VALUES
   (gen_random_uuid(),$1,1,1,now()-interval '2 days'),
   (gen_random_uuid(),$1,0,1,now()),
   (gen_random_uuid(),$1,1,0,now())`,
    [other.id]
  );
  assert.equal((await mission(other, 'step', 2, trivia)).ok, false);
  await root.query(
    'INSERT INTO public.trivia_session_results VALUES(gen_random_uuid(),$1,1,1,now())',
    [other.id]
  );
  assert.equal((await mission(other, 'step', 2, trivia)).practice[2].linked, 'trivia');
  // Chicago spring day ends at 05:00 UTC. The next date cannot fill a missing hand.
  const witness = randomUUID();
  await root.query(
    `WITH inserted AS (
    INSERT INTO public.training_attempts
    SELECT gen_random_uuid(),$1,k||'-'||lpad(i::text,3,'0'),'campaign',false,'open','2026-03-08 06:00Z'
    FROM (VALUES ('mtt',25),('cash',25),('spins',10),('psy',20),('adv',20)) apps(k,sz)
    CROSS JOIN LATERAL generate_series(1,sz) i RETURNING id
   ) INSERT INTO public.training_attempt_hands SELECT id,ordinal,'scored',
   CASE WHEN ordinal=3 THEN '2026-03-09 05:00Z' ELSE '2026-03-09 04:59Z' END::timestamptz
   FROM inserted CROSS JOIN generate_series(1,3) ordinal`,
    [witness]
  );
  assert.equal(
    (
      await root.query(
        `SELECT count(*)::int n FROM jsonb_each(smarter_private.reward_connections($1,'2026-03-08')) g WHERE value->>'score'='2'`,
        [witness]
      )
    ).rows[0].n,
    100
  );
  // The extra hour on the autumn transition is still part of that reward date.
  await root.query(
    `WITH inserted AS (
    INSERT INTO public.training_attempts VALUES(gen_random_uuid(),$1,'cash-003','campaign',false,'open','2026-11-01 05:10Z')
    RETURNING id
   ) INSERT INTO public.training_attempt_hands SELECT id,i,'scored','2026-11-02 05:30Z'
   FROM inserted CROSS JOIN generate_series(1,3) i`,
    [witness]
  );
  assert.equal(
    (
      await root.query(
        `SELECT smarter_private.reward_connections($1,'2026-11-01')->'cash-003'->>'score' n`,
        [witness]
      )
    ).rows[0].n,
    '3'
  );
  console.log(
    'PASS connected campaigns, interrupted progress, verified trivia, swap and funding separation'
  );
}

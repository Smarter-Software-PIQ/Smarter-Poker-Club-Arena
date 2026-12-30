import assert from 'node:assert/strict';

/** The figures behind the nine server-counted trophies, on the real migration. */
export async function testAchievementSync({ root, slurp, person }) {
  await root.query(`
 CREATE SCHEMA IF NOT EXISTS auth;
 ALTER TABLE public.training_achievement_definitions ADD COLUMN IF NOT EXISTS threshold int, ADD COLUMN IF NOT EXISTS reward_diamonds int NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS evidence text;
 ALTER TABLE public.training_achievement_definitions ADD CONSTRAINT training_achievement_definitions_reward_needs_evidence CHECK (reward_diamonds=0 OR evidence IS NOT NULL);
 ALTER TABLE public.training_user_achievements ADD COLUMN IF NOT EXISTS progress numeric;
 INSERT INTO public.training_achievement_definitions(id,name,threshold) SELECT k,k,t FROM (VALUES
  ('friends_5',5),('friends_25',25),('clubs_3',3),('profit_1000',1000),('profit_10000',10000),
  ('biggest_pot_500',500),('tourney_win_1',1),('tourney_top3_10',10),('tourney_played_50',50)) v(k,t);
 CREATE TABLE IF NOT EXISTS public.friendships(user_id uuid,friend_id uuid,status text);
 CREATE TABLE IF NOT EXISTS public.tournaments(id uuid PRIMARY KEY,status text);
 CREATE TABLE IF NOT EXISTS public.tournament_players(tournament_id uuid,user_id uuid,position int);
 CREATE TABLE IF NOT EXISTS public.ca_club_player_daily(club_id uuid,user_id uuid,stat_date date,cash_net numeric);
 CREATE TABLE IF NOT EXISTS public.ca_hand_player_stat(user_id uuid,is_cash boolean,asset text,is_winner boolean,won_amt numeric);
 ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS asset text;
 CREATE FUNCTION public.fn_achievement_unlock_server(p_user_id uuid,p_achievement_id text,p_progress numeric,p_evidence jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
 DECLARE t numeric:=(SELECT threshold FROM public.training_achievement_definitions WHERE id=p_achievement_id); BEGIN
  DELETE FROM public.training_user_achievements WHERE user_id=p_user_id AND achievement_id=p_achievement_id;
  INSERT INTO public.training_user_achievements(user_id,achievement_id,progress,unlocked_at) VALUES(p_user_id,p_achievement_id,least(p_progress,t),CASE WHEN p_progress>=t THEN now() END);
  RETURN jsonb_build_object('unlocked',p_progress>=t); END $f$;`);
  await root.query(
    await slurp(
      'supabase/migrations/20261230231847_nine_trophies_record_from_the_servers_own_figures.sql'
    )
  );
  const player = await person();
  const sync = async () =>
    (await player.c.query('select public.fn_achievement_sync_mine() n')).rows[0].n;
  const progress = async () =>
    Object.fromEntries(
      (
        await root.query(
          'select achievement_id id,progress::float p from public.training_user_achievements where user_id=$1',
          [player.id]
        )
      ).rows.map((row) => [row.id, row.p])
    );
  await sync();
  const before = await progress();
  assert.ok(
    !('tourney_win_1' in before) && !('friends_5' in before),
    'Nothing earned, nothing kept'
  );
  // Five friends: one listed both ways, one still pending. Eleven finished events and one cancelled win.
  await root.query(
    `insert into public.friendships select $1,gen_random_uuid(),'accepted' from generate_series(1,4)`,
    [player.id]
  );
  await root.query(
    `with f as (select gen_random_uuid() x) insert into public.friendships select $1::uuid,x,'accepted' from f union all select x,$1::uuid,'accepted' from f`,
    [player.id]
  );
  await root.query("insert into public.friendships values($1,gen_random_uuid(),'pending')", [
    player.id,
  ]);
  const event = (status, position) =>
    root.query(
      'with t as (insert into public.tournaments values(gen_random_uuid(),$2) returning id) insert into public.tournament_players select id,$1,$3 from t',
      [player.id, status, position]
    );
  await event('CANCELLED', 1);
  await event('RUNNING', null);
  for (let i = 0; i < 9; i++) await event('COMPLETED', 3);
  await event('COMPLETED', 40);
  await sync();
  let now = await progress();
  assert.equal(now.friends_5, 5);
  assert.equal(now.friends_25, 5);
  assert.ok(!('tourney_win_1' in now), 'A cancelled event is not a win');
  assert.equal(now.tourney_top3_10, 9);
  assert.equal(now.tourney_played_50, 10);
  await event('COMPLETED', 1);
  const club = (await root.query('select id from public.clubs limit 1')).rows[0].id;
  await root.query('update public.club_members set club_id=$1 where user_id=$2', [club, player.id]);
  await root.query('select club_id from public.club_members where user_id=$1 limit 1', [
      player.id,
    ])
  ).rows[0].club_id;
  await root.query(
    "insert into public.ca_club_player_daily values($1,$2,'2026-12-01',1500),($1,$2,'2026-12-02',-300)",
    [club, player.id]
  );
  await root.query(
    "insert into public.ca_hand_player_stat values($1,true,'chips',true,499),($1,false,'chips',true,90000),($1,true,'diamonds',true,90000),($1,true,'chips',false,90000)",
    [player.id]
  );
  assert.equal(await sync(), 3, 'Champion, Consistent and In The Green');
  now = await progress();
  assert.equal(now.profit_10000, 1200);
  assert.equal(now.biggest_pot_500, 499, 'Only a cash pot in chips that was won');
  assert.equal(await sync(), 0, 'A second visit unlocks nothing again');
  await root.query('delete from public.friendships where user_id=$1', [player.id]);
  await sync();
  assert.equal((await progress()).friends_5, 5, 'A trophy is never taken back');
  await assert.rejects(
    root.query(
      "update public.training_achievement_definitions set reward_diamonds=5 where id='clubs_3'"
    ),
    { code: '23514' }
  );
  console.log('PASS nine trophies counted from friendships, clubs, tournaments and cash results');
}

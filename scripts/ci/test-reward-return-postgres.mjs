import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';

/**
 * Staff plans and switches, the Day 3 chest, streak marks, club goals, reminders, the visit to
 * mission figures, the daily email check and the shared-device list, on the real migrations.
 * Runs inside the disposable streak harness, last. No Diamond may move in any of it but a check-in's.
 */
export default async function testReturn({ root, slurp, person, claim, day, connections }) {
  const one = async (sql, args = []) => (await root.query(sql, args)).rows[0];
  const at = async (n) => (await one('SELECT ($1::date-$2::int)::text d', [day, n])).d;
  const file = (end) =>
    'supabase/migrations/' +
    readdirSync(new URL('../../supabase/migrations/', import.meta.url)).find((f) =>
      f.endsWith(end)
    );
  const install = async (end) => {
    const sql = await slurp(file(end));
    for (const [, signature, hash] of sql.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm))
      if (!signature.includes('fn_sp_digest_attention'))
        assert.equal(
          (await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])).h,
          hash,
          'the pinned production body of ' + signature
        );
    await root.query(sql);
    for (const [, expression] of sql.matchAll(/^-- @live-proof: (.+)$/gm))
      assert.equal((await one('SELECT (' + expression + ') passed')).passed, true, expression);
  };
  // The required checks install each file on a copy of the schema that holds no rows at all.
  const rehearse = async (...files) => {
    await root.query("BEGIN; SET LOCAL session_replication_role='replica'");
    const tables = await root.query(
      "SELECT oid::regclass::text t FROM pg_class WHERE relkind='r' AND relnamespace='smarter_private'::regnamespace AND relname<>'reward_month_sets'"
    );
    for (const { t } of tables.rows) await root.query('DELETE FROM ' + t);
    for (const sql of files) await root.query(sql.replace(/^(BEGIN|COMMIT);$/gm, ''));
    await root.query('ROLLBACK');
  };
  const call = async (m, fn, action = 'status', input = {}) =>
    (await m.c.query(`SELECT public.${fn}($1,$2) r`, [action, input])).rows[0].r;
  const arena = (ago, more = {}) => person({ lane: 'arena', ago, ...more });
  const release = async (...people) => {
    for (const m of people) await m.c.end();
  };
  const player = async (ago, club, more) => {
    const m = await arena(ago, more);
    await root.query(
      "UPDATE public.club_members SET club_id=$2,joined_at='2026-01-01' WHERE user_id=$1",
      [m.id, club]
    );
    await root.query('DELETE FROM public.test_live_staff WHERE user_id=$1', [m.id]);
    return m;
  };
  await root.query(`
 ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS joined_at timestamptz;
 ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
 ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username text;
 CREATE SCHEMA cron;
 CREATE TABLE cron.job(jobname text PRIMARY KEY,schedule text,command text,active boolean DEFAULT true);
 CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS 'INSERT INTO cron.job VALUES($1,$2,$3) ON CONFLICT(jobname) DO UPDATE SET schedule=excluded.schedule,command=excluded.command; SELECT 1::bigint';
 CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,type text,title text,message text,link text,action_url text,read boolean,is_read boolean,data jsonb,created_at timestamptz DEFAULT now());
 CREATE TABLE public.push_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),recipient_user_id uuid,related_entity_id uuid,status text DEFAULT 'pending',failure_reason text);
 CREATE FUNCTION public.test_mirror() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN INSERT INTO public.push_outbox(recipient_user_id,related_entity_id) VALUES(NEW.user_id,NEW.id); RETURN NEW; END';
 CREATE TRIGGER mirror AFTER INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.test_mirror();
 CREATE TABLE public.anti_cheat_device_sightings(user_id uuid,device_id text,last_seen timestamptz DEFAULT now());
 CREATE TABLE public.anti_cheat_exemptions(player_id uuid,flag_type text);
 CREATE TABLE public.test_protected(id uuid);
 CREATE FUNCTION public.fn_anti_cheat_never_flag(p uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT EXISTS(SELECT FROM public.test_protected WHERE id=p)';
 CREATE TABLE smarter_private.reliability_alert_classes(priority int,source_pattern text,alertname_pattern text,severity_pattern text,incident_class text,default_severity text,escalate_immediately bool,is_incident bool,note text);
 `);
  const money = async () => (await one('SELECT sum(diamonds)::int n FROM public.profiles')).n;
  const staff = await arena([]);

  // ── Plans and switches ──
  const calendarOf = async (m) => (await m.status()).calendar.items;
  const watcher = await player([1], null);
  const untouched = await calendarOf(watcher);
  const third = await player([1, 2, 3], null);
  await rehearse(
    await slurp(file('_reward_staff_desk_plans_and_off_switches.sql')),
    await slurp(file('_reward_streak_marks_club_crests_and_reminders.sql'))
  );
  await install('_reward_staff_desk_plans_and_off_switches.sql');
  assert.deepEqual(await calendarOf(watcher), untouched, 'installing plans changes no calendar');
  await assert.rejects(call(watcher, 'sp_reward_desk_v1'), { code: '42501' });
  await assert.rejects(watcher.c.query('SELECT * FROM smarter_private.reward_plans'), {
    code: '42501',
  });
  const desk = (action, input) => call(staff, 'sp_reward_desk_v1', action, input);
  const now = await desk('status');
  const items = now.calendar.map((c) => c.item);
  assert.equal(items.length, 30);
  const tomorrow = await at(-1);
  const propose = (content, kind = 'calendar', starts = tomorrow) =>
    desk('propose', { kind, content, starts, note: 'January look' });
  const swapped = items.map((id, i) => (i === 2 ? 'stamp-5' : id));
  for (const [content, kind, starts, error] of [
    [{ items: swapped, free: 500 }, 'calendar', tomorrow, 'invalid_plan'],
    [
      { items: swapped.map((item) => ({ item, free: 90 })) },
      'calendar',
      tomorrow,
      'item_not_allowed',
    ],
    [{ items: swapped.slice(1) }, 'calendar', tomorrow, 'wrong_item_count'],
    [
      { items: [...swapped.slice(0, 28), 'stamp-5', items[29]] },
      'calendar',
      tomorrow,
      'repeated_item',
    ],
    [{ items: [...swapped.slice(0, 29), 'stamp-6'] }, 'calendar', tomorrow, 'item_not_allowed'],
    [
      { items: ['mission-diamonds', ...swapped.slice(1)] },
      'calendar',
      tomorrow,
      'item_not_allowed',
    ],
    [{ items: swapped }, 'calendar', day, 'date_must_be_ahead'],
    [
      {
        items: ['arena-bank', 'cosmetic-crownframe', 'cosmetic-profilepin', 'cosmetic-positionpin'],
      },
      'chests',
      tomorrow,
      'item_not_allowed',
    ],
    [{ off: ['wallet'] }, 'missions', tomorrow, 'unknown_mission'],
    [{ items: swapped }, 'amounts', tomorrow, 'wrong_item_count'],
  ])
    assert.equal(
      (await propose(content, kind, starts)).error,
      error,
      JSON.stringify(content).slice(0, 60)
    );
  // A plan can only move or remove table features, never add to them.
  await root.query(
    "INSERT INTO smarter_private.daily_v1_items(id,label,kind,art,feature,quantity,inventory_cap) SELECT 'arena-bank-two','Bigger Bank',kind,art,feature,quantity,inventory_cap FROM smarter_private.daily_v1_items WHERE id='arena-bank'"
  );
  assert.equal(
    (await propose({ items: items.map((id, i) => (i === 2 ? 'arena-bank-two' : id)) })).error,
    'too_many_table_features'
  );
  await root.query("DELETE FROM smarter_private.daily_v1_items WHERE id='arena-bank-two'");
  const drafted = await propose({ items: swapped });
  assert.equal(drafted.plans.length, 1);
  assert.equal((await propose({ items: swapped })).plans.length, 1, 'a retry is the same draft');
  assert.deepEqual(await calendarOf(watcher), untouched, 'a draft changes nothing');
  const plan = drafted.plans[0];
  assert.equal((await desk('publish', { id: plan.id })).plans[0].published, true);
  const ahead = await calendarOf(watcher);
  assert.equal(ahead[2], 'stamp-5', 'day 3 is first claimable tomorrow');
  assert.deepEqual(
    ahead.filter((_, i) => i !== 2),
    untouched.filter((_, i) => i !== 2)
  );
  assert.equal((await calendarOf(third))[2], (await third.status()).calendar.items[2]);
  const second = await propose({ items });
  const rival = second.plans.find((p) => !p.published);
  assert.equal((await desk('publish', { id: rival.id })).error, 'date_already_planned');
  await assert.rejects(
    root.query('UPDATE smarter_private.reward_plans SET content=\'{"items":[]}\' WHERE id=$1', [
      plan.id,
    ]),
    /never edited/
  );
  // The date arrives. What was received keeps its receipt, and the plan can no longer be withdrawn.
  await root.query(
    'ALTER TABLE smarter_private.reward_plans DISABLE TRIGGER reward_plans_guard; UPDATE smarter_private.reward_plans SET effective_on=effective_on-1 WHERE published_at IS NOT NULL; ALTER TABLE smarter_private.reward_plans ENABLE TRIGGER reward_plans_guard;'
  );
  assert.equal((await desk('withdraw', { id: plan.id })).error, 'date_already_begun');
  await assert.rejects(
    root.query(
      'UPDATE smarter_private.reward_plans SET withdrawn_at=now(),withdrawn_by=author WHERE id=$1',
      [plan.id]
    ),
    /already begun/
  );
  const planned = await player([1, 2], null);
  const offered = await planned.status();
  assert.deepEqual(offered.choices, ['stamp-5']);
  const opening = await planned.balance();
  const got = await claim(planned, offered);
  assert.equal(got.receipt.items[0], 'stamp-5');
  assert.equal((await planned.balance()) - opening, 10, 'Day 3 pays what Day 3 paid');
  assert.equal((await one('SELECT sum(free)::int f FROM smarter_private.reward_calendar')).f, 450);

  // ── Day 3 chest: one piece of the set, once, and no Diamonds ──
  const box = (m, action = 'status', key = '', item = '') =>
    m.c
      .query('SELECT public.sp_reward_collection($1,$2,$3) r', [action, key, item])
      .then((r) => r.rows[0].r);
  const chest = (await box(planned)).chest;
  assert.equal(chest.day, 3);
  assert.equal(chest.options.length, 4);
  await desk('switch', { piece: 'chests', on: false });
  assert.equal((await box(planned)).chest, null);
  await desk('switch', { piece: 'chests', on: true });
  const purse = await money();
  const opened = await box(planned, 'choose', chest.key, chest.options[0]);
  assert.equal(opened.received, chest.options[0]);
  assert.equal(
    (await box(planned, 'choose', chest.key, chest.options[1])).received,
    chest.options[0]
  );
  assert.equal((await box(planned)).chest, null);
  assert.equal(await money(), purse);
  // A chest set plan applies to days earned from its date on.
  const pieces = [
    'cosmetic-crownframe',
    'cosmetic-profilepin',
    'cosmetic-positionpin',
    'cosmetic-rivercrest',
  ];
  const sets = await propose({ items: pieces }, 'chests');
  await desk('publish', { id: sets.plans.find((p) => p.kind === 'chests').id });
  const setOn = async (d) => (await one('SELECT smarter_private.collection_set($1) s', [d])).s;
  assert.deepEqual(await setOn(day), now.chests);
  assert.deepEqual(await setOn(tomorrow), pieces);

  // ── Switches: nothing stops the check-in, and it pays the same ──
  for (const piece of ['extras', 'chests', 'missions', 'club_goals', 'reminders'])
    assert.equal((await desk('switch', { piece, on: false })).switches[piece], false);
  await assert.rejects(desk('switch', { piece: 'checkin', on: false }), { code: '22023' });
  const plain = await player([1], null);
  const bare = await plain.status();
  assert.deepEqual(bare.choices, ['stamp-2']);
  const purseBefore = await plain.balance();
  assert.equal((await claim(plain, bare)).ok, true);
  assert.equal((await plain.balance()) - purseBefore, 5);
  const step = async (m) => {
    const board = (
      await m.c.query("SELECT public.sp_daily_rewards_v1('missions','sync',$1) s", [day])
    ).rows[0].s;
    const task = board.practice.find((t) => !['hand', 'stats', 'club'].includes(t.activity));
    return m.c.query("SELECT public.sp_daily_rewards_v1('missions','step',$1,NULL,$2,$3) s", [
      day,
      task.index,
      task.activity + ':' + task.step,
    ]);
  };
  await assert.rejects(step(plain), { code: '55000' });
  for (const piece of ['extras', 'chests', 'missions', 'club_goals', 'reminders'])
    await desk('switch', { piece, on: true });
  assert.equal((await step(plain)).rows[0].s.ok, true);
  // A mission plan turns off one personal mission from its date.
  const open = async (kind, d) =>
    (await one('SELECT smarter_private.reward_mission_open($1,$2) o', [kind, d])).o;
  await root.query('UPDATE smarter_private.reward_mission_switches SET starts_on=$1::date-5', [
    day,
  ]);
  const quiet = await propose({ off: ['hand'] }, 'missions');
  await desk('publish', { id: quiet.plans.find((p) => p.kind === 'missions').id });
  assert.deepEqual(
    [await open('hand', day), await open('hand', tomorrow), await open('stats', tomorrow)],
    [true, false, true]
  );
  const audit = (
    await one(
      "SELECT count(*)::int n FROM smarter_private.reward_event_audit WHERE action ~ '^(switch|draft|publish|withdraw) '"
    )
  ).n;
  assert.ok(audit >= 16, 'every staff act is recorded');
  await release(watcher, third, planned, plain);
  console.log('PASS dated reward plans, Day 3 chest and five switches that never stop a check-in');

  // ── Streak marks ──
  await install('_reward_streak_marks_club_crests_and_reminders.sql');
  const back = (m, action, input) => call(m, 'sp_reward_return_v1', action, input);
  const long = await player(
    Array.from({ length: 180 }, (_, i) => i + 1).filter((n) => n !== 60),
    null
  );
  assert.equal((await back(long)).best, 120, 'a missed date ends a run');
  await root.query(
    "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-60,'make_good')",
    [long.id, day]
  );
  assert.equal((await back(long)).best, 179, 'a protected date holds it and adds nothing');
  assert.equal((await back(long, 'mark', { days: 180 })).error, 'not_reached');
  assert.equal((await back(long, 'mark', { days: 100 })).error, 'not_reached');
  const rich = await money();
  assert.equal((await back(long, 'mark', { days: 90 })).marks[0].owned, true);
  await back(long, 'mark', { days: 90 });
  const owns = async (m, item) =>
    (
      await one(
        'SELECT count(*)::int n FROM smarter_private.daily_v1_ownership WHERE user_id=$1 AND item=$2',
        [m.id, item]
      )
    ).n;
  assert.equal(await owns(long, 'streak-record-90'), 1);
  assert.equal(await money(), rich);
  await release(long);

  // ── Club goals ──
  // Eight weeks back holds nothing, so this week is set to a date the test controls through receipts.
  const week = (
    await one('SELECT ($1::date-(extract(isodow FROM $1::date)::int-1))::text w', [day])
  ).w;
  const club = randomUUID(),
    small = randomUUID();
  await root.query("INSERT INTO public.clubs(id,name) VALUES($1,'Goal Club'),($2,'Two Friends')", [
    club,
    small,
  ]);
  const team = [];
  for (let i = 0; i < 4; i++) team.push(await player([], club));
  const [a, b, c, idle] = team;
  const pair = [await player([], small), await player([], small)];
  assert.deepEqual((await back(pair[0])).clubs, [], 'a club of two has no goal');
  const goal = (await back(a)).clubs[0];
  assert.deepEqual(
    [goal.goal, goal.count, goal.mine, goal.reached, goal.week],
    [3, 0, false, false, week]
  );
  for (const m of [a, b]) await claim(m, await m.status());
  assert.equal((await back(a, 'crest', { club, week })).error, 'not_reached');
  // Somebody who joined after their check-in is not part of the week.
  await root.query(
    "UPDATE public.club_members SET joined_at=now()+interval '1 day' WHERE user_id=$1",
    [c.id]
  );
  await claim(c, await c.status());
  assert.equal((await back(a)).clubs[0].count, 2);
  await root.query("UPDATE public.club_members SET joined_at='2026-01-01' WHERE user_id=$1", [
    c.id,
  ]);
  const reached = (await back(a)).clubs[0];
  assert.deepEqual([reached.count, reached.reached, reached.claimed], [3, true, false]);
  const purseNow = await money();
  const twice = [await back(a, 'crest', { club, week }), await back(a, 'crest', { club, week })];
  assert.equal(twice[1].clubs[0].claimed, true);
  assert.deepEqual(twice[0].crests, [{ name: 'Goal Club', week }]);
  assert.equal(await owns(a, 'club-crest'), 1);
  assert.equal(
    (await back(idle, 'crest', { club, week })).error,
    'not_reached',
    'only those who took part'
  );
  assert.equal((await back(pair[0], 'crest', { club, week })).error, 'not_reached');
  assert.equal(await money(), purseNow);
  // A goal once reached stays reached if somebody leaves, and the goal never moves in the week.
  await root.query('UPDATE public.club_members SET departed_at=now() WHERE user_id=$1', [c.id]);
  assert.equal((await back(b)).clubs[0].reached, true);
  assert.equal((await back(b, 'crest', { club, week })).clubs[0].claimed, true);
  await desk('switch', { piece: 'club_goals', on: false });
  const other = randomUUID();
  await root.query("INSERT INTO public.clubs(id,name) VALUES($1,'Late Club')", [other]);
  await root.query('UPDATE public.club_members SET club_id=$1 WHERE user_id=ANY($2::uuid[])', [
    other,
    [idle.id, ...pair.map((m) => m.id)],
  ]);
  assert.deepEqual((await back(idle)).clubs, []);
  await desk('switch', { piece: 'club_goals', on: true });
  assert.equal((await back(idle)).clubs[0].goal, 3);
  // Next week asks for a tenth more than this one did.
  assert.equal(
    (await one('SELECT smarter_private.reward_club_goal($1,$2::date+7) g', [club, week])).g,
    null,
    'three stayed of four'
  );
  await root.query('UPDATE public.club_members SET departed_at=NULL WHERE user_id=$1', [c.id]);
  await root.query('UPDATE public.club_members SET club_id=$1 WHERE user_id=$2', [club, idle.id]);
  assert.equal(
    (await one('SELECT smarter_private.reward_club_goal($1,$2::date+7) g', [club, week])).g,
    4
  );
  await release(...pair, b, c, idle);
  console.log(
    'PASS streak marks and weekly club goals: once each, only for those who took part, no Diamonds'
  );

  // ── Reminders ──
  const utc = (h) => `${day}T${String(h).padStart(2, '0')}:07:00`;
  const send = async (h, zone = 'America/Chicago') =>
    (
      await one('SELECT smarter_private.reward_send_reminders($1::timestamp AT TIME ZONE $2) n', [
        utc(h),
        zone,
      ])
    ).n;
  const notes = async (m) =>
    (
      await root.query(
        'SELECT title,data FROM public.notifications WHERE user_id=$1 ORDER BY created_at',
        [m.id]
      )
    ).rows;
  const quietOne = await player([1, 2], null);
  for (let h = 0; h < 24; h++) assert.equal(await send(h), 0, 'nobody is reminded who did not ask');
  assert.deepEqual((await back(quietOne)).reminders, { ready: null, streak: null, tz: null });
  assert.equal(
    (await back(quietOne, 'remind', { ready: 24, tz: 'America/Chicago' })).error,
    'invalid_hour'
  );
  assert.equal(
    (await back(quietOne, 'remind', { ready: 9, tz: 'Moon/Base' })).error,
    'invalid_hour'
  );
  await back(quietOne, 'remind', { ready: 9, streak: 20, tz: 'America/Chicago' });
  const newer = await player([], null);
  await back(newer, 'remind', { streak: 20, tz: 'America/Chicago' });
  const far = await player([], null);
  await back(far, 'remind', { ready: 11, tz: 'America/New_York' });
  assert.equal(await send(8), 0);
  await desk('switch', { piece: 'reminders', on: false });
  assert.equal(await send(9), 0);
  await desk('switch', { piece: 'reminders', on: true });
  assert.equal(await send(9), 1);
  assert.equal(await send(9), 0, 'one of each a day');
  assert.equal(await send(10), 1, 'eleven in New York is ten in Chicago');
  assert.equal(await send(20), 1, 'the streak notice goes only to a streak');
  assert.deepEqual(
    (await notes(quietOne)).map((n) => [n.title, n.data.kind]),
    [
      ['Your Daily Reward Is Ready', 'ready'],
      ['Your 2 Day Streak Ends Tonight', 'streak'],
    ]
  );
  assert.equal((await notes(newer)).length, 0);
  await claim(quietOne, await quietOne.status());
  assert.deepEqual(await notes(quietOne), [], 'taken down on check-in');
  assert.deepEqual(
    (
      await root.query(
        'SELECT DISTINCT status,failure_reason FROM public.push_outbox WHERE recipient_user_id=$1',
        [quietOne.id]
      )
    ).rows,
    [{ status: 'skipped', failure_reason: 'reward_claimed' }]
  );
  assert.equal((await notes(far)).length, 1, "nobody else's notice is touched");
  assert.equal(await send(9), 0);
  await back(far, 'remind', { ready: 12, streak: 12, tz: 'America/New_York' });
  await claim(far, await far.status());
  assert.equal(await send(11), 0, 'nothing to remind once checked in');
  await back(far, 'remind', { tz: 'America/New_York' });
  assert.equal(
    (
      await one('SELECT count(*)::int n FROM smarter_private.reward_reminders WHERE user_id=$1', [
        far.id,
      ])
    ).n,
    0
  );
  // A fault while taking a notice down never costs the check-in.
  await back(newer, 'remind', { ready: 9, tz: 'America/Chicago' });
  assert.equal(await send(9), 1);
  await root.query('ALTER TABLE public.push_outbox RENAME TO push_outbox_away');
  assert.equal((await claim(newer, await newer.status())).ok, true);
  await root.query('ALTER TABLE public.push_outbox_away RENAME TO push_outbox');
  await release(quietOne, newer, far);
  console.log('PASS reminders: off until asked, chosen hour, once a day, gone on check-in');

  // ── Figures, the daily email and shared devices ──
  await root.query(`CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE a jsonb := '[]'::jsonb;
BEGIN
  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.
  RETURN a;
END $function$`);
  const reportFile = file('_reward_drop_off_report_and_the_digest_line.sql');
  const pin = (
    await one(
      "SELECT md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) h"
    )
  ).h;
  const reportSql = await slurp(reportFile);
  assert.equal(reportSql.split('1df5e94e3c7ab0451074bebd7202e7a1').length, 3);
  await rehearse(reportSql.replaceAll('1df5e94e3c7ab0451074bebd7202e7a1', pin));
  await root.query(reportSql.replaceAll('1df5e94e3c7ab0451074bebd7202e7a1', pin));
  await root.query('TRUNCATE smarter_private.reward_opens');
  await root.query('DELETE FROM smarter_private.daily_v1_days WHERE reward_date>=$1::date-40', [
    day,
  ]);
  await assert.rejects(call(a, 'sp_reward_report_v1'), { code: '42501' });
  const crowd = [];
  for (let i = 0; i < 24; i++) {
    const m = await player([], null);
    await root.query('UPDATE auth.users SET email=$2 WHERE id=$1', [m.id, `p${i}@players.poker`]);
    await root.query('UPDATE public.profiles SET username=$2 WHERE id=$1', [
      m.id,
      'Player ' + String(i).padStart(2, '0'),
    ]);
    crowd.push(m);
    await m.c.end();
  }
  const receipt = (m, ago, lane) =>
    root.query(
      `INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) SELECT $1,$2,$3::date-$4::int,
   coalesce(max(ordinal),0)+1,ARRAY['stamp-1'] FROM smarter_private.daily_v1_days WHERE user_id=$1 AND lane=$2`,
      [m.id, lane, day, ago]
    );
  for (let ago = 5; ago >= 0; ago--)
    for (const [i, m] of crowd.entries()) {
      await receipt(m, ago, 'hub');
      if (i < (ago === 0 ? 6 : 18)) await receipt(m, ago, 'arena');
      if (ago === 0 && i < 2) await receipt(m, ago, 'missions');
      if (ago === 0 && i < 9)
        await root.query('INSERT INTO smarter_private.reward_opens VALUES($1,$2)', [day, m.id]);
    }
  // A probe account, and a visitor who belongs to no club.
  const probe = await player([], null);
  await root.query("UPDATE auth.users SET email='rewards@probe.smarter.poker' WHERE id=$1", [
    probe.id,
  ]);
  await receipt(probe, 0, 'hub');
  const guest = await player([], null);
  await root.query('UPDATE public.club_members SET is_active=false WHERE user_id=$1', [guest.id]);
  await receipt(guest, 0, 'hub');
  const report = await call(staff, 'sp_reward_report_v1');
  assert.equal(report.funnel.length, 14);
  assert.deepEqual(report.funnel[0], {
    day,
    visited: 25,
    members: 24,
    opened: 9,
    claimed: 6,
    missions: 2,
  });
  const heard = async (d) => (await one("SELECT public.fn_sp_digest_attention($1,'{}') r", [d])).r;
  const [fall] = await heard(day);
  assert.equal(fall.rule, 'reward_claims_dropped');
  assert.equal(fall.dispatch, false, 'a line in the daily email, never a message');
  assert.equal(
    fall.title,
    'Daily check-ins fell: 6 of 24 club members who came were paid (25%, usually 75%)'
  );
  assert.deepEqual(await heard(await at(1)), [], 'an ordinary day says nothing');
  assert.deepEqual(await heard(await at(5)), [], 'a first day has nothing to compare with');
  await root.query('ALTER FUNCTION public.fn_sp_digest_reward_claims(date) RENAME TO away');
  assert.equal(
    (await heard(day))[0].rule,
    'reward_claims_unknown',
    'a check that could not run says so'
  );
  await root.query('ALTER FUNCTION public.away(date) RENAME TO fn_sp_digest_reward_claims');

  // One device each: a pair, a pair with a protected account, an exempt player, one shared date only.
  const see = (device, ...people) =>
    Promise.all(
      people.map((m) =>
        root.query(
          'INSERT INTO public.anti_cheat_device_sightings(user_id,device_id) VALUES($1,$2)',
          [m.id, device]
        )
      )
    );
  await see('phone-a', crowd[0], crowd[1]);
  await see('phone-b', crowd[2], crowd[3], staff);
  await root.query('INSERT INTO public.test_protected VALUES($1)', [staff.id]);
  await see('phone-c', crowd[4], crowd[5]);
  await root.query("INSERT INTO public.anti_cheat_exemptions VALUES($1,'multi_account')", [
    crowd[5].id,
  ]);
  await see('phone-d', crowd[6], crowd[20]);
  await see('phone-e', crowd[7]);
  const groups = async () => (await call(staff, 'sp_reward_report_v1')).groups;
  const [only, ...rest] = await groups();
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [only.names, only.dates, only.last, only.review],
    [['Player 00', 'Player 01'], 6, day, null]
  );
  assert.equal(JSON.stringify(only).includes('phone-a'), false, 'the device itself is not shown');
  const review = (input) => call(staff, 'sp_reward_report_v1', 'review', input);
  assert.equal(
    (await review({ group: 'x', outcome: 'fine', note: 'Family' })).error,
    'group_changed'
  );
  assert.equal(
    (await review({ group: only.group, outcome: 'fine', note: 'Family' })).groups[0].review.current,
    true
  );
  await see('phone-a', crowd[8]);
  assert.equal((await groups())[0].review.current, false, 'a new account reopens the question');
  // Being listed changes nothing for the player.
  const same = await one('SELECT is_active FROM public.club_members WHERE user_id=$1', [
    crowd[0].id,
  ]);
  assert.equal(same.is_active, true);
  await release(a, probe, guest, staff);
  connections.splice(1);
  console.log(
    'PASS visit to mission figures, the daily email line, and a device list that only a person acts on'
  );
}

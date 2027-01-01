import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';

/** Missions made from the player's own records, on the real migration. Run last by the streak suite. */
export default async function testPersonalMissions({ root, slurp, person: enroll, day }) {
  await root.query(`
 CREATE TABLE public.ca_hand_facts(hand_id uuid,user_id uuid,played_at timestamptz,game_variant text,players_dealt smallint,
  position text,net numeric,net_bb numeric,returned numeric,vpip boolean,pfr boolean,faced_three_bet boolean,
  folded_to_three_bet boolean,three_bet boolean,three_bet_opportunity boolean,saw_flop boolean,went_to_showdown boolean,
  PRIMARY KEY(hand_id,user_id));
 CREATE TABLE IF NOT EXISTS public.hand_history(id uuid PRIMARY KEY);
 ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS club_id uuid;
 ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS asset text, ADD COLUMN IF NOT EXISTS union_id uuid;
 CREATE TABLE IF NOT EXISTS public.union_clubs(union_id uuid,club_id uuid);
 ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS name text, ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_private boolean, ADD COLUMN IF NOT EXISTS club_id uuid, ADD COLUMN IF NOT EXISTS union_id uuid;
 ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS username text;
 CREATE TABLE public.test_unreadable_events(id uuid);
 CREATE TABLE public.test_closed_players(id uuid);
 CREATE FUNCTION public.fn_ca_can_read_tournament_roster(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
  'SELECT NOT EXISTS(SELECT FROM public.test_unreadable_events WHERE id=p)';
 CREATE FUNCTION public.fn_ca_player_account_is_closed(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
  'SELECT EXISTS(SELECT FROM public.test_closed_players WHERE id=p)';`);
  const one = async (sql, args = []) => (await root.query(sql, args)).rows[0];
  const name = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).find((f) =>
    f.endsWith('_daily_missions_review_the_players_own_hand_statistics_and_cl.sql')
  );
  const migration = await slurp('supabase/migrations/' + name);
  for (const [, signature, hash] of migration.matchAll(
    /^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm
  ))
    assert.equal(
      (await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])).h,
      hash,
      signature
    );
  // Enrolling opens the board once; the date's brief is written then. Records come after, so start it over.
  const person = async (options) => {
    const p = await enroll(options);
    if ((await one("SELECT to_regclass('smarter_private.reward_mission_briefs') t")).t)
      await root.query('DELETE FROM smarter_private.reward_mission_briefs WHERE user_id=$1', [
        p.id,
      ]);
    return p;
  };
  // A mission already under way when this installs is finished as it was started.
  const midway = await person();
  const act = async (m, action = 'sync', index = null, token = null) =>
    (
      await m.c.query("SELECT public.sp_daily_rewards_v1('missions',$1,$2,NULL,$3,$4) s", [
        action,
        day,
        index,
        token,
      ])
    ).rows[0].s;
  const standing = (await act(midway)).practice[0].activity;
  assert.equal((await act(midway, 'step', 0, standing + ':0')).ok, true);

  await root.query(migration);
  for (const [, expression] of migration.matchAll(/^-- @live-proof: (.+)$/gm))
    assert.equal((await one('SELECT (' + expression + ') passed')).passed, true, expression);
  assert.deepEqual(
    await one(
      'SELECT count(*)::int n,min(starts_on-$1::date)::int soon,max(starts_on-$1::date)::int late FROM smarter_private.reward_mission_switches',
      [day]
    ),
    { n: 4, soon: 2, late: 2 }
  );

  const hands = async (user, rows) => {
    for (const row of rows) {
      const r = {
        n: 1,
        variant: 'nlh',
        dealt: 6,
        position: 'BTN',
        net: 0,
        bb: 0,
        returned: 0,
        vpip: false,
        pfr: false,
        faced: false,
        foldedThree: false,
        three: false,
        threeOpp: false,
        flop: false,
        showdown: false,
        ago: '1 day',
        kept: true,
        ...row,
      };
      await root.query(
        `WITH added AS (INSERT INTO public.ca_hand_facts SELECT gen_random_uuid(),$1,now()-$2::interval-i*interval '1 second',
         $3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16 FROM generate_series(1,$17::int) i RETURNING hand_id)
         INSERT INTO public.hand_history SELECT hand_id FROM added WHERE $18`,
        [
          user,
          r.ago,
          r.variant,
          r.dealt,
          r.position,
          r.net,
          r.bb,
          r.returned,
          r.vpip,
          r.pfr,
          r.faced,
          r.foldedThree,
          r.three,
          r.threeOpp,
          r.flop,
          r.showdown,
          r.n,
          r.kept,
        ]
      );
    }
  };
  const played = { vpip: true, flop: true };
  const answers = async (m) =>
    await one(
      'SELECT personal,focus FROM smarter_private.reward_mission_briefs WHERE user_id=$1 AND reward_date=$2',
      [m.id, day]
    );
  const only = (kind) =>
    root.query('UPDATE smarter_private.reward_mission_switches SET enabled=(activity=ANY($1))', [
      [].concat(kind),
    ]);

  // Before the opening date the board is exactly the old one and nothing is written.
  const early = await person();
  await hands(early.id, [{ ...played, position: 'SB', net: -9, bb: -9 }]);
  assert.ok(
    ['replay', 'practice', 'lesson', 'odds'].includes((await act(early)).practice[0].activity)
  );
  assert.equal(
    (await one('SELECT count(*)::int n FROM smarter_private.reward_mission_briefs')).n,
    0
  );
  await root.query('UPDATE smarter_private.reward_mission_switches SET starts_on=$1', [day]);
  assert.equal((await act(midway)).practice[0].activity, standing, 'a started mission stays');

  // No records: the four standing missions, as before.
  const fresh = await person({});
  const plain = await act(fresh);
  assert.equal(new Set(plain.practice.map((t) => t.activity)).size, 3);
  assert.ok(plain.practice.every((t) => !t.brief));
  assert.equal(plain.practice[2].focus, null);

  // ── A hand: the biggest recent swing the player chose to play, and only that ──
  await only('hand');
  const m = await person();
  await hands(m.id, [
    { ...played, position: 'CO', net: 5, bb: 5, returned: 9 },
    { ...played, position: 'SB', net: -40, bb: -40 },
    { ...played, position: 'BB', net: -90, bb: -90, ago: '7 days' },
    { ...played, position: 'BB', net: -80, bb: -80, kept: false },
    { position: 'BB', net: -70, bb: -70, flop: true },
    { ...played, position: 'BB', net: -60, bb: -60, returned: 3 },
  ]);
  const before = await m.balance();
  let s = await act(m);
  let task = s.practice[0];
  assert.equal(task.activity, 'hand');
  assert.equal(task.goal, 2);
  assert.equal(task.brief.question, 'position');
  assert.deepEqual(task.brief.options, ['BTN', 'SB', 'BB', 'other']);
  assert.ok(!JSON.stringify(s.practice).includes('answer'), 'the answer never leaves the server');
  assert.equal((await answers(m)).personal.steps[0].answer, 'SB');
  const step = (token, index = 0) => act(m, 'step', index, token);
  assert.equal((await step('hand:0')).error, 'progress_changed', 'a tap is not an answer');
  assert.equal((await step('hand:0:BB')).error, 'incorrect_answer');
  assert.equal((await step('hand:1:folded')).error, 'progress_changed', 'no question is skipped');
  assert.equal((await step('hand:0:SB', 1)).error, 'progress_changed');
  assert.equal((await act(m)).practice[0].step, 0, 'a wrong answer records nothing');
  s = await step('hand:0:SB');
  assert.equal(s.ok, true);
  assert.equal(s.practice[0].brief.question, 'ending');
  assert.equal((await step('hand:0:SB')).error, 'progress_changed', 'an answer counts once');
  // New play during the day cannot change what was asked.
  await hands(m.id, [{ ...played, position: 'BTN', net: 900, bb: 900, returned: 1800 }]);
  assert.equal((await act(m)).practice[0].brief.ref, task.brief.ref);
  s = await step('hand:1:folded');
  assert.equal(s.practice[0].step, 2);
  assert.equal(s.practice[0].brief.question, undefined);
  assert.equal((await step('hand:2:folded')).error, 'progress_changed');
  assert.equal(s.claimed, false, 'one mission is not two');
  assert.equal(await m.balance(), before);
  task = s.practice[1];
  for (let i = 0; i < task.goal; i++) s = await step(task.activity + ':' + i, 1);
  assert.equal(s.claimed, true);
  assert.equal(s.receipt.diamonds, 5, 'the same two-mission award');
  task = s.practice[2];
  for (let i = 0; i < task.goal; i++) s = await step(task.activity + ':' + i, 2);
  await act(m, 'claim');
  assert.equal(await m.balance(), before + 5);
  await assert.rejects(m.c.query('SELECT smarter_private.reward_brief($1,$2)', [m.id, day]), {
    code: '42501',
  });
  await assert.rejects(m.c.query('SELECT * FROM smarter_private.reward_mission_briefs'), {
    code: '42501',
  });
  // The next date asks about another hand.
  const again = await one('SELECT smarter_private.reward_brief_from_hands($1,$2) b', [m.id, day]);
  assert.notEqual(again.b.hand.ref, (await answers(m)).personal.ref);

  // The one free swap leaves a personal mission, never repeats one, and is still one a day.
  const swapper = await person();
  await hands(swapper.id, [{ ...played, position: 'SB', net: -9, bb: -9 }]);
  await act(swapper);
  s = await act(swapper, 'swap', 0, 'hand:0');
  assert.equal(s.ok, true);
  assert.equal(new Set(s.practice.map((t) => t.activity)).size, 3);
  assert.equal(s.practice[0].swapped, true);
  assert.equal((await act(swapper, 'swap', 1, s.practice[1].activity + ':0')).ok, false);
  const other = await person();
  await hands(other.id, [{ ...played, position: 'SB', net: -9, bb: -9 }]);
  s = await act(other);
  s = await act(other, 'swap', 1, s.practice[1].activity + ':0');
  // The off switch works at once and still leaves three different missions.
  await only('stats');
  s = await act(other);
  assert.equal(new Set(s.practice.map((t) => t.activity)).size, 3);
  assert.ok(!s.practice.some((t) => t.activity === 'hand'));

  // ── Statistics: the player's own table, with one clear answer to each question ──
  const reader = await person();
  await hands(reader.id, [
    { n: 20, position: 'BTN', vpip: true, pfr: true },
    { n: 20, position: 'BTN' },
    { n: 6, position: 'CO', vpip: true },
    { n: 24, position: 'CO' },
    { n: 25, position: 'SB' },
    { n: 19, position: 'UTG', vpip: true, pfr: true },
  ]);
  s = await act(reader);
  assert.equal(s.practice[0].activity, 'stats');
  assert.equal(s.practice[0].brief.hands, 114);
  assert.deepEqual(s.practice[0].brief.table, [
    { position: 'BTN', hands: 40, played: 50, raised: 50 },
    { position: 'CO', hands: 30, played: 20, raised: 0 },
    { position: 'SB', hands: 25, played: 0, raised: 0 },
  ]);
  assert.equal((await act(reader, 'step', 0, 'stats:0:CO')).error, 'incorrect_answer');
  assert.equal((await act(reader, 'step', 0, 'stats:0:BTN')).ok, true);
  assert.equal((await act(reader, 'step', 0, 'stats:1:BTN')).practice[0].step, 2);
  const tied = await person();
  await hands(tied.id, [
    { n: 30, position: 'BTN' },
    { n: 30, position: 'CO' },
    { n: 30, position: 'SB' },
  ]);
  assert.equal((await act(tied)).practice[0].brief, undefined, 'a tie is never asked');

  // ── Club: a finished event of the player's own club or union that the player may read ──
  await only('club');
  const club = randomUUID(),
    union = randomUUID(),
    stranger = randomUUID();
  await root.query('INSERT INTO public.clubs(id,asset,union_id) VALUES($1,$2,$3),($4,$2,NULL)', [
    club,
    'chips',
    union,
    stranger,
  ]);
  const event = async (fields = {}) => {
    const id = randomUUID();
    const f = {
      club,
      union: null,
      status: 'COMPLETED',
      ago: '3 hours',
      isPrivate: false,
      places: 4,
      ...fields,
    };
    await root.query(
      `INSERT INTO public.tournaments(id,name,status,ended_at,is_private,club_id,union_id) VALUES($1,'Evening Event',$2,now()-$3::interval,$4,$5,$6)`,
      [id, f.status, f.ago, f.isPrivate, f.club, f.union]
    );
    const players = Array.from({ length: f.places }, () => randomUUID());
    for (const [i, p] of players.entries())
      await root.query(
        'INSERT INTO public.tournament_players(tournament_id,user_id,position,username) VALUES($1,$2,$3,$4)',
        [id, p, i + 1, 'player' + (i + 1)]
      );
    return { id, players };
  };
  const member = async () => {
    const p = await person();
    await root.query('UPDATE public.club_members SET club_id=$2 WHERE user_id=$1', [p.id, club]);
    return p;
  };
  await event({ club: stranger });
  await event({ isPrivate: true });
  await event({ status: 'RUNNING' });
  await event({ ago: '3 days' });
  await event({ places: 3 });
  const hidden = await event();
  await root.query('INSERT INTO public.test_unreadable_events VALUES($1)', [hidden.id]);
  const closed = await event();
  await root.query('INSERT INTO public.test_closed_players VALUES($1)', [closed.players[2]]);
  assert.equal((await act(await member())).practice[0].brief, undefined, 'none of these qualify');
  const shared = await event({ club: stranger, union, ago: '5 hours' });
  const clubber = await member();
  s = await act(clubber);
  assert.equal(s.practice[0].activity, 'club');
  assert.equal(s.practice[0].brief.ref, shared.id);
  assert.deepEqual([...s.practice[0].brief.options].sort(), [
    'player1',
    'player2',
    'player3',
    'player4',
  ]);
  assert.equal((await act(clubber, 'step', 0, 'club:0:player2')).error, 'incorrect_answer');
  assert.equal((await act(clubber, 'step', 0, 'club:0:player1')).ok, true);
  assert.equal((await act(clubber, 'step', 0, 'club:1:player2')).practice[0].step, 2);

  // ── The drill pick: only from enough hands, only past the HUD's own lines ──
  await only('focus');
  const focus = async (rows) => {
    const p = await person();
    await hands(p.id, rows);
    return { p, focus: (await act(p)).practice[2].focus };
  };
  const loose = (n, more = {}) => [
    { n: Math.round(n * 0.5), vpip: true, pfr: true, ...more },
    { n: n - Math.round(n * 0.5), ...more },
  ];
  assert.equal((await focus(loose(298))).focus, null, 'under 300 hands nothing is claimed');
  assert.equal(
    (await focus(loose(400, { variant: 'plo4' }))).focus,
    null,
    'a Hold’em drill needs Hold’em hands'
  );
  assert.equal(
    (await focus(loose(400, { dealt: 3 }))).focus,
    null,
    'short-handed play is not judged by full-table rates'
  );
  const wide = await focus(loose(300));
  assert.deepEqual(wide.focus, {
    leak: 'vpipHigh',
    game: 'cash-001',
    value: 50,
    typical: 24,
    sample: 300,
  });
  const passive = await focus([{ n: 90, vpip: true }, { n: 210 }]);
  assert.deepEqual(passive.focus, {
    leak: 'passivePreflop',
    game: 'cash-001',
    value: 0,
    typical: 18,
    against: 30,
    sample: 300,
  });
  // Ordinary play has no leak: the normal rotation stands.
  assert.equal((await focus([{ n: 60, vpip: true, pfr: true }, { n: 240 }])).focus, null);
  // A drill used in the last week gives way to the next weakness.
  const twice = await person();
  await hands(twice.id, [...loose(300, { threeOpp: true })]);
  await root.query('SELECT smarter_private.daily_v1_initialize_member($1)', [twice.id]);
  await root.query(
    "INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref) VALUES($1,$2::date-1,2,'training','linked:cash-001:x')",
    [twice.id, day]
  );
  s = await act(twice);
  assert.equal(s.practice[2].focus.leak, 'threeBetLow');
  assert.equal(s.practice[2].focus.game, 'cash-007');

  // Two pages opened together write one brief; a failure leaves the standing missions.
  await only(['hand', 'stats', 'club', 'focus']);
  const pair = await person();
  await hands(pair.id, [{ ...played, position: 'SB', net: -9, bb: -9 }]);
  const both = await Promise.all([
    act(pair, 'status'),
    root
      .query(
        "SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)",
        [JSON.stringify({ role: 'authenticated', sub: pair.id }), pair.id]
      )
      .then(
        async () =>
          (await root.query("SELECT public.sp_daily_rewards_v1('missions','status') s")).rows[0].s
      ),
  ]);
  assert.deepEqual(both[0].practice, both[1].practice);
  const unlucky = await person();
  await root.query('ALTER TABLE public.ca_hand_facts RENAME TO hidden_facts');
  assert.equal((await act(unlucky)).practice.length, 3);
  await root.query('ALTER TABLE public.hidden_facts RENAME TO ca_hand_facts');
  // Reading in a read-only transaction writes nothing and still answers.
  const quiet = await person();
  await quiet.c.query('BEGIN READ ONLY');
  assert.equal(
    (await quiet.c.query("SELECT public.sp_daily_rewards_v1('missions','status') s")).rows[0].s
      .practice.length,
    3
  );
  await quiet.c.query('ROLLBACK');
  console.log(
    'PASS personal missions: own hand, own statistics, club event, checked answers, swap, switches, drill pick, one award'
  );
}

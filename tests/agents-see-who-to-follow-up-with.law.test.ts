/**
 * LAW: EACH AGENT SEES THEIR OWN PLAYERS TO FOLLOW UP WITH, AND NOBODY WHO
 * ASKED TO BE LEFT ALONE (2026-12-25).
 *
 * WHY IT IS A LAW: the list names real players to a person who will message
 * them. A player of another agent, a self-excluded player or one with a limit
 * must never be on it. Every answer is played through the real SQL, and the
 * real promo rules, on a scratch PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

/** The roles are the production bodies: this law is about who may read. */
const WORLD = `
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  alter table ca_club_rake_daily_user add column if not exists day date;
  alter table tournament_players add column if not exists eliminated_at timestamptz;
  create or replace function fn_ca_is_club_staff(p_club_id uuid, p_user_id uuid) returns boolean language sql stable as $$
    select p_user_id is not null and (exists (select 1 from club_members m where m.club_id=p_club_id and m.user_id=p_user_id
      and coalesce(m.is_active,true) and coalesce(m.status,'active') in ('active','approved') and m.role in ('owner','co_owner','admin'))
      or exists (select 1 from clubs c where c.id=p_club_id and c.owner_id=p_user_id))$$;
  create or replace function fn_club_notice_role(uuid, uuid) returns text language sql stable as $$
    select case when c.owner_id=$2 then 'owner' else m.role end from clubs c join club_members m on m.club_id=c.id and m.user_id=$2
     where c.id=$1 and m.is_active and m.status in ('active','approved') and m.membership_lifecycle_status='active'
       and (c.owner_id=$2 or m.role in ('co_owner','admin') or (m.role in ('super_agent','agent','sub_agent')
         and exists (select 1 from agents a where a.club_id=$1 and a.user_id=$2 and a.status='active'))) limit 1$$;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';
  create or replace function fn_notify_display_name(uuid) returns text language sql as 'select username from profiles where id=$1';
  create or replace function fn_ca_is_cert_account(uuid) returns boolean language sql as $$select $1 = lu('cert')$$;
  create or replace function fn_ca_is_fixture_account(uuid) returns boolean language sql as 'select false';
  create table responsible_gaming_limits(user_id uuid, daily_deposit_limit numeric, weekly_deposit_limit numeric,
    monthly_deposit_limit numeric, daily_loss_limit numeric, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table notification_preferences(user_id uuid, mute_all boolean, marketing_enabled boolean);
  create table email_preferences(user_id uuid, unsubscribed_at timestamptz);
  create table user_blocks(blocker_id uuid, blocked_id uuid); create table blocked_users(blocker_id uuid, blocked_id uuid);
  create table social_conversations(id uuid primary key, is_group boolean);
  create table social_conversation_participants(conversation_id uuid, user_id uuid, is_muted boolean);
  create table social_messages(conversation_id uuid, sender_id uuid, created_at timestamptz default now(), is_deleted boolean);
  create or replace function f_person(l text, r text, under text) returns void language sql as $$
    select l_new(l);
    update club_members set role=r, agent_id=lu(under), is_active=true, membership_lifecycle_status='active' where user_id=lu(l);
    insert into agents(id,user_id,club_id,role,status) select gen_random_uuid(),lu(l),cl(),r,'active' where r like '%agent';$$;
  create or replace function f_msg(who text, l text, at timestamptz) returns void language sql as $$
    insert into social_conversations values(md5(who||l)::uuid,false) on conflict do nothing;
    insert into social_conversation_participants select md5(who||l)::uuid, u, false from unnest(array[lu(who),lu(l)]) u;
    insert into social_messages values(md5(who||l)::uuid, lu(who), at, false);$$;
  select f_person('own','owner',null); update clubs set name='Kings', owner_id=lu('own') where id=cl();
  select f_person('boss','super_agent','own'); select f_person('ann','agent','boss'); select f_person('bob','agent','own');
  select f_person('adm','admin','own'); select f_person('gone','agent','own');
  update agents set status='suspended' where user_id=lu('gone');`;

/** One player for every reason, all under Ann. */
const PLAYERS = `
  select f_person(x,'player','ann') from unnest(array['fresh','ends','near','out','low','quiet']) x;
  select l_promo('fresh',20);
  select l_promo('ends',10); select l_buy('ends','small',1); select l_leave('ends','small');
  update ca_promo_play_through_grants set expires_at=now()+interval '3 days', granted_at=granted_at-interval '27 days',
    cycle_started_at=cycle_started_at-interval '27 days' where user_id=lu('ends');
  select l_promo('near',20); select l_buy('near','small',1); select l_leave('near','small'); select l_fee('near',72);
  select l_dep('out',30); select l_promo('out',5); select l_buy('out','small',35); select l_hand('out','small',35,-35); select l_leave('out','small');
  select l_dep('low',30); select l_promo('low',5); select l_buy('low','small',35); select l_hand('low','small',32,-32); select l_leave('low','small');
  select l_promo('quiet',40); select l_buy('quiet','small',1); select l_leave('quiet','small');`;

describe('the follow-up list', () => {
  let s: PromoStory;
  beforeAll(() => {
    s = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
    s.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
    for (const step of [
      '_promo_only_cashouts_are_approved_from_the_15th.sql',
      '_players_and_owners_hear_before_a_promo_deadline.sql',
      '_one_person_has_one_promo_limit.sql',
      '_owners_see_what_promos_cost_and_what_is_due.sql',
      '_every_step_of_the_promo_job_reports_its_own_failure.sql',
      '_each_agent_sees_which_promo_players_to_follow_up_with_today.sql',
    ])
      s.migrate(step);
    s.play(PLAYERS);
  }, 240_000);
  afterAll(() => s?.stop());

  const read = (who: string, agent?: string) => {
    const out = s
      .play(
        `select set_config('lab.me',lu('${who}')::text,false);
         select fn_ca_promo_follow_up_list(cl()${agent ? `,lu('${agent}')` : ''});`
      )
      .split('\n');
    return JSON.parse(out[out.length - 1]);
  };
  const names = (who: string, agent?: string) =>
    read(who, agent).players?.map((p: { name: string }) => p.name);

  it('gives one reason a player, most useful first, with the wallet’s own figures', () => {
    const list = read('ann');
    expect(list.total).toBe(5);
    expect(list.players.map((p: { name: string; kind: string }) => [p.name, p.kind])).toEqual([
      ['ends', 'expiring'],
      ['near', 'close'],
      ['out', 'out'],
      ['low', 'low'],
      ['fresh', 'unplayed'],
    ]);
    const by = Object.fromEntries(list.players.map((p: { name: string }) => [p.name, p]));
    const wallet = JSON.parse(s.play(`select fn_ca_promo_play_through_summary(cl(), lu('near'));`));
    expect(by.near).toMatchObject({
      fees: wallet.fee_remaining,
      chips: wallet.locked,
    });
    expect(by.near.fees).toBeGreaterThan(0);
    expect(by.near.fees).toBeLessThanOrEqual(10);
    // Close to a step is not close: a step can be 5% of a promo.
    s.play(`select f_person('step','player','ann'); select l_promo('step',20); select l_buy('step','small',1);
      select l_leave('step','small'); select l_fee('step',19);`);
    expect(read('ann').players.find((p: { name: string }) => p.name === 'step')?.kind).not.toBe(
      'close'
    );
    s.play(`update club_members set agent_id=lu('boss') where user_id=lu('step');`);
    expect(by.fresh).toMatchObject({ chips: 20, last_played_at: null });
    expect(by.low.chips).toBeGreaterThan(0);
    expect(by.low.chips).toBeLessThan(5);
    expect(by.out.last_played_at).not.toBeNull();
    expect(by.ends.expires_at).not.toBeNull();
  });

  it('answers the agent, a super agent above them and the club’s staff, and nobody else', () => {
    expect(names('ann')).toHaveLength(5);
    for (const who of ['boss', 'own', 'adm']) expect(names(who, 'ann')).toHaveLength(5);
    for (const who of ['bob', 'gone', 'fresh'])
      expect(read(who, 'ann')).toEqual({ ok: false, reason: 'not_authorized' });
    expect(read('ann', 'boss')).toEqual({ ok: false, reason: 'not_authorized' });
    expect(read('fresh')).toEqual({ ok: false, reason: 'not_authorized' });
    expect(read('gone')).toEqual({ ok: false, reason: 'not_authorized' });
    expect(
      s.play(`select set_config('lab.me','',false); select fn_ca_promo_follow_up_list(cl());`)
    ).toContain('not_authorized');
  });

  it('keeps each agent to their own players; a player with no agent is the owner’s', () => {
    s.play(`select f_person('bobs','player','bob'); select l_promo('bobs',20);
      select f_person('loose','player',null); select l_promo('loose',20);`);
    expect(names('bob')).toEqual(['bobs']);
    expect(names('boss')).toEqual([]);
    expect(names('own')).toEqual(['loose']);
    // An admin with no players of their own opens the owner's list.
    expect(names('adm')).toEqual(['loose']);
    expect(names('ann')).not.toContain('bobs');
  });

  it('never returns a phone number or an email address', () => {
    s.play(
      `update profiles set phone='+13125550100', email='near@example.com' where id=lu('near');`
    );
    // Ids are random and times run to the microsecond: either may hold the same digits
    // (a uuid with 555 in it stopped publisher 51903327802).
    const shown = () =>
      JSON.stringify(read('ann')).replace(
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\d[T ][\d:.]+/g,
        'x'
      );
    expect(shown()).not.toMatch(/312555|@/);
    // Nor through a name somebody chose.
    for (const name of ['1 312-555-0100', 'near@example']) {
      s.play(`update profiles set username='${name}' where id=lu('near');`);
      expect(names('ann')).toContain('Player');
      expect(shown()).not.toMatch(/555|@/);
    }
    s.play(`update profiles set username='near' where id=lu('near');`);
    expect(Object.keys(read('ann').players[0]).sort()).toEqual([
      'chips',
      'expires_at',
      'fees',
      'kind',
      'last_played_at',
      'name',
      'user_id',
    ]);
  });

  it.each([
    ['marketing off', `insert into notification_preferences values(lu('fresh'),false,false)`],
    ['everything muted', `insert into notification_preferences values(lu('fresh'),true,true)`],
    ['unsubscribed', `insert into email_preferences values(lu('fresh'),now())`],
    [
      'self-excluded',
      `insert into responsible_gaming_limits(user_id,self_excluded_until) values(lu('fresh'),now()+interval '1 day')`,
    ],
    [
      'cooling off',
      `insert into responsible_gaming_limits(user_id,cooling_off_until) values(lu('fresh'),now()+interval '1 day')`,
    ],
    ...[
      'daily_deposit_limit',
      'weekly_deposit_limit',
      'monthly_deposit_limit',
      'daily_loss_limit',
    ].map((limit) => [
      `a ${limit}`,
      `insert into responsible_gaming_limits(user_id,${limit}) values(lu('fresh'),500)`,
    ]),
    ['the agent blocked', `insert into user_blocks values(lu('fresh'),lu('ann'))`],
    ['a Horse', `update profiles set is_horse=true where id=lu('fresh')`],
    ['suspended here', `update club_members set status='suspended' where user_id=lu('fresh')`],
    [
      'the conversation muted',
      `select f_msg('ann','fresh',now()-interval '3 days'); update social_conversation_participants set is_muted=true where user_id=lu('fresh')`,
    ],
  ])('never lists a player with %s', (_why, change) => {
    const out = s.play(`begin; ${change}; select set_config('lab.me',lu('ann')::text,true);
      select fn_ca_promo_follow_up_list(cl()); rollback;`);
    const list = JSON.parse(out.split('\n').pop() as string);
    expect(list.total).toBe(4);
    expect(JSON.stringify(list)).not.toContain('"fresh"');
  });

  it('drops a player messaged today until tomorrow, and only by this agent', () => {
    s.play(
      `select f_msg('bob','fresh',now()); select f_msg('ann','low',now()-interval '25 hours');`
    );
    expect(names('ann')).toHaveLength(5);
    s.play(`select f_msg('ann','fresh',now());`);
    expect(names('ann')).not.toContain('fresh');
    s.play(
      `update social_messages set created_at=now()-interval '25 hours' where sender_id=lu('ann');`
    );
    expect(names('ann')).toContain('fresh');
  });

  it('shows when a player last got an automatic message, once that table exists', () => {
    s.play(`create table low_chip_notices(user_id uuid, created_at timestamptz);
      insert into low_chip_notices values(lu('out'),'2026-12-01Z'),(lu('out'),'2026-12-20Z');`);
    const by = Object.fromEntries(read('ann').players.map((p: { name: string }) => [p.name, p]));
    expect(Date.parse(by.out.last_auto_message_at)).toBe(Date.parse('2026-12-20Z'));
    expect(by.fresh.last_auto_message_at).toBeNull();
    s.play('drop table low_chip_notices;');
  });

  it('shows at most 20, says how many there are, and asks the wallet at most 25 times', () => {
    const calls = () =>
      Number(
        s.play(`select coalesce(sum(calls),0) from pg_stat_user_functions
          where funcname='fn_ca_promo_play_through_summary';`)
      );
    s.play(
      `select f_person('m'||i,'player','bob'), l_promo('m'||i,20) from generate_series(1,40) i;`
    );
    const before = calls();
    s.play(`set track_functions='all'; select set_config('lab.me',lu('bob')::text,false);
      select fn_ca_promo_follow_up_list(cl());`);
    expect(calls() - before).toBeGreaterThan(0);
    expect(calls() - before).toBeLessThanOrEqual(25);
    const list = read('bob');
    expect(list.players).toHaveLength(20);
    expect(list.total).toBe(41);
  });

  it('tells each owner and agent once a day, 10 AM to 10 PM Chicago, and no player', () => {
    const at = (time: string) =>
      `((date_trunc('day', now() at time zone 'America/Chicago') + interval '${time}') at time zone 'America/Chicago')`;
    const send = (time: string) =>
      Number(s.play(`select fn_ca_promo_send_follow_up_notices(200, ${at(time)});`));
    expect(send('9 hours 59 minutes')).toBe(0);
    expect(send('22 hours')).toBe(0);
    expect(send('10 hours')).toBe(3);
    expect(send('10 hours 15 minutes')).toBe(0);
    expect(
      s.play(`select p.username||'|'||n.title||'|'||n.link from notifications n join profiles p on p.id=n.user_id
        where n.type='promo_follow_up' order by 1;`)
    ).toBe(
      [
        `ann|5 Players To Follow Up With Today|/hub/club-arena/agent-dashboard?club=${s.play('select cl();')}`,
        `bob|41 Players To Follow Up With Today|/hub/club-arena/agent-dashboard?club=${s.play('select cl();')}`,
        `own|1 Player To Follow Up With Today|/hub/club-arena/clubs/${s.play('select cl();')}/agents`,
      ].join('\n')
    );
    expect(send('34 hours')).toBe(3);
  });

  it('rides the promo job, which reports its failure and still sends the rest', () => {
    s.play(`delete from ca_promo_rule_notices; delete from incidents;
      alter function fn_ca_promo_send_follow_up_notices(integer,timestamptz) rename to f_real;
      create function fn_ca_promo_send_follow_up_notices(p_limit integer default 1,p_now timestamptz default now()) returns integer
        language plpgsql as $$begin raise exception 'broken'; end$$;`);
    const ran = JSON.parse(s.play('select fn_ca_promo_expire_principal(50);')).rule_notices;
    expect(ran).toMatchObject({ follow_up: -1, idle: 0 });
    expect(s.play('select source from incidents;')).toBe('promo_job:follow_up_notices');
  });

  it('gives browsers the list and nothing behind it', () => {
    const may = (fn: string) =>
      s.play(`select has_function_privilege('authenticated','${fn}','execute');`);
    expect(may('fn_ca_promo_follow_up_list(uuid,uuid)')).toBe('t');
    expect(may('fn_ca_promo_follow_up_rows(uuid,uuid,uuid[])')).toBe('f');
    expect(may('f_real(integer,timestamptz)')).toBe('f');
  });
});

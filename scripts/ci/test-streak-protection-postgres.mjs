#!/usr/bin/env node
/**
 * A missed check-in date can be forgiven once in seven: the real migration on a disposable local
 * PostgreSQL, over the production bodies it edits. Every check-in and purchase below goes through the
 * installed member RPCs. PGUSER, PGPORT and PGHOST (loopback or a Unix socket) select the scratch
 * cluster. No production URL, password or member identifier is accepted.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { testRewardEvents } from './test-reward-events-postgres.mjs';
import { testConnectedMissions } from './test-connected-missions.mjs';
import { Client } from 'pg';

const host = process.env.PGHOST || '127.0.0.1';
assert.ok(
  ['127.0.0.1', '::1', 'localhost'].includes(host) || host.startsWith('/'),
  'Local Cluster Required'
);
const NAME = '20261223120522_a_missed_check_in_date_can_be_forgiven_once_in_seven';
const slurp = (path) => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const admin = new Client({ host, database: 'postgres' });
const db = 'test_streak_protection_' + randomUUID().replaceAll('-', '');
const connections = [];
const connect = async () => {
  const c = new Client({ host, database: db });
  await c.connect();
  connections.push(c);
  return c;
};
await admin.connect();
try {
  await admin.query('CREATE DATABASE ' + db);
  const root = await connect();
  const one = async (sql, args = []) => (await root.query(sql, args)).rows[0];

  // ── The database as it is when this migration installs ──
  let schema = await slurp('scripts/ci/fixtures/member-daily-rewards/schema.sql');
  for (const role of ['anon', 'authenticated', 'service_role'])
    if ((await one('SELECT exists(SELECT FROM pg_roles WHERE rolname=$1) found', [role])).found)
      schema = schema.replace('CREATE ROLE ' + role + ';', '');
  await root.query(schema);
  const desk = await slurp(
    'supabase/migrations/20260930131500_every_diamond_staff_door_needs_a_live_session.sql'
  );
  await root.query(
    desk.match(
      /CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_adjustment_settle\([\s\S]*?END \$function\$;/
    )[0]
  );
  await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/issuers.sql'));
  for (const file of [
    '20261205234210_member_daily_rewards_share_one_journal',
    '20261206064019_suppress_arena_check_in_entry_prompt',
    '20261207235143_preserve_verified_daily_mission_progress',
  ])
    await root.query(await slurp('supabase/migrations/' + file + '.sql'));
  await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/live-20261222.sql'));
  await root.query(
    await slurp(
      'supabase/migrations/20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder.sql'
    )
  );
  await root.query(await slurp('scripts/ci/fixtures/diamond-activity-cap/live-20261223.sql'));
  await root.query(
    await slurp(
      'supabase/migrations/20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward.sql'
    )
  );
  // The entitlement's own feature list, with the state read from the profile and a table of free weeks.
  const entitlement = await slurp(
    'supabase/migrations/20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql'
  );
  await root.query(
    entitlement.match(
      /CREATE FUNCTION public\.fn_vip_entitlement_features\([\s\S]*?\$function\$;/
    )[0]
  );
  await root.query(await slurp('scripts/ci/fixtures/streak-protection/live-20261223.sql'));

  await root.query(
    await slurp('supabase/migrations/20261223120116_the_free_week_pays_the_daily_double.sql')
  );

  const migration = await slurp('supabase/migrations/' + NAME + '.sql');
  const pins = [...migration.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm)];
  assert.equal(pins.length, 4);
  for (const [, signature, hash] of pins)
    assert.equal(
      (await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])).h,
      hash,
      'the fixture holds the production body of ' + signature
    );
  const bodies = async () =>
    (
      await root.query(`SELECT p.oid::regprocedure::text f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='smarter_private' AND (p.proname LIKE 'daily_v1%' OR p.proname LIKE 'trivia_vip%')`)
    ).rows.map((r) => r.f);
  const existing = new Set(await bodies());

  await root.query(
    "ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-60,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;"
  );
  const terms = (sql) =>
    root.query(`ALTER TABLE smarter_private.daily_v1_reward_terms DISABLE TRIGGER daily_reward_terms_are_versioned; ${sql};
  ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE TRIGGER daily_reward_terms_are_versioned;`);
  await terms(
    "UPDATE smarter_private.daily_v1_reward_terms SET effective_on='2026-01-01' WHERE version=2"
  );
  const day = (await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text d")).d;
  const PRICE = 25;

  let waits = false;

  /** A signed-in member. `ago` lists the dates before today that hold a check-in, 1 for yesterday. */
  const person = async ({
    ago = [],
    vip = false,
    week = false,
    pass = false,
    diamonds = 1000,
    lane = 'hub',
  } = {}) => {
    const id = randomUUID();
    await root.query(
      `INSERT INTO public.profiles(id,is_vip,vip_tier,vip_expires_at) VALUES($1,$2,CASE WHEN $2 THEN 'monthly' END,CASE WHEN $2 THEN now()+interval '20 days' END)`,
      [id, vip]
    );
    await root.query('INSERT INTO auth.users(id) VALUES($1)', [id]);
    await root.query('INSERT INTO public.test_live_staff(user_id,live) VALUES($1,true)', [id]);
    if (week || pass)
      await root.query('INSERT INTO public.test_entitlements VALUES($1,$2)', [
        id,
        week ? 'trial' : 'pass',
      ]);
    await root.query("INSERT INTO public.club_members VALUES($1,true,'active',NULL)", [id]);
    await root.query('SELECT set_config(\'request.jwt.claims\',\'{"role":"service_role"}\',false)');
    if (diamonds)
      await root.query(
        "SELECT public.add_diamonds_to_balance($1,$2::bigint,'adjustment','test funding',$3)",
        [id, diamonds, 'fund:' + id]
      );
    const c = await connect();
    await c.query(
      `SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)`,
      [JSON.stringify({ role: 'authenticated', sub: id }), id]
    );
    await c.query('SET ROLE authenticated');
    const me = {
      id,
      c,
      visit: async () =>
        (await c.query("SELECT public.sp_daily_rewards_v1('hub','visit') s")).rows[0].s,
      ask: async () =>
        (
          await c.query(
            "SELECT public.sp_daily_rewards_v1('hub','visit',NULL,NULL,NULL,'can_ask') s"
          )
        ).rows[0].s,
      status: async () =>
        (await c.query("SELECT public.sp_daily_rewards_v1('arena','status') s")).rows[0].s,
      buy: async (request = randomUUID()) =>
        (await c.query('SELECT public.fn_protect_my_streak($1) s', [request])).rows[0].s,
      checked: async (list) => {
        for (const n of [...list].sort((a, b) => b - a))
          await root.query(
            `INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items)
     VALUES($1,$2,$3::date-$4::int,(SELECT coalesce(max(ordinal),0)+1 FROM smarter_private.daily_v1_days WHERE user_id=$1 AND lane=$2),ARRAY['stamp-1'])`,
            [id, lane, day, n]
          );
      },
      // The calendar moves on by n dates: everything this member did is that much further back.
      later: async (n = 1) => {
        for (const [t, col] of [
          ['daily_v1_days', 'reward_date'],
          ['daily_v1_forgiven_dates', 'missed_on'],
          ['daily_v1_streak_shields', 'bought_on'],
          ['daily_v1_streak_shields', 'used_for'],
          ...(waits ? [['daily_v1_waiting_checkins', 'reward_date']] : []),
        ])
          for (let i = 0; i < n; i++)
            await root
              .query(
                `UPDATE smarter_private.${t} SET ${col}=${col}-1000 WHERE user_id=$1 AND ${col} IS NOT NULL`,
                [id]
              )
              .then(() =>
                root.query(
                  `UPDATE smarter_private.${t} SET ${col}=${col}+999 WHERE user_id=$1 AND ${col} IS NOT NULL`,
                  [id]
                )
              );
      },
      balance: async () =>
        (await one('SELECT diamonds::int n FROM public.profiles WHERE id=$1', [id])).n,
      spent: async () =>
        await one(
          "SELECT coalesce(-sum(amount),0)::int n,count(*)::int c FROM public.diamond_transactions WHERE user_id=$1 AND reference_id LIKE 'streak_shield:%'",
          [id]
        ),
      forgiven: async () =>
        (
          await root.query(
            'SELECT ($2::date-missed_on)::int ago,source FROM smarter_private.daily_v1_forgiven_dates WHERE user_id=$1 ORDER BY 1',
            [id, day]
          )
        ).rows.map((r) => r.ago + ':' + r.source),
    };
    await c.query("SELECT public.sp_daily_rewards_v1('missions','sync')");
    await me.checked(ago);
    return me;
  };

  // Before the migration a missed date starts the week again, for VIP too.
  {
    const old = await person({ ago: [2, 3, 4], vip: true });
    assert.equal((await old.visit()).terms.streakDay, 1);
  }
  await root.query(migration);
  if (process.argv.includes('--post-images')) {
    const out = {};
    for (const [, signature] of pins)
      out[signature] = (
        await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])
      ).h;
    console.log(JSON.stringify(out));
  }
  const proofs = [...migration.matchAll(/^-- @live-proof: (.+)$/gm)].map((m) => m[1]);
  assert.equal(proofs.length, 3);
  for (const expression of proofs)
    assert.equal((await one('SELECT (' + expression + ') passed')).passed, true, expression);
  for (const role of ['anon', 'authenticated', 'service_role'])
    for (const f of (await bodies()).filter((f) => !existing.has(f)))
      assert.equal(
        (await one("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') p", [role, f])).p,
        false,
        role + ' cannot execute ' + f
      );

  // ── Installed, it is off: nothing a member sees or is paid is different ──
  {
    const vip = await person({ ago: [2, 3, 4], vip: true }),
      free = await person({ ago: [2, 3, 4] });
    assert.equal((await vip.status()).protection, null);
    assert.equal((await free.buy()).error, 'not_available');
    const visit = await vip.visit();
    assert.equal(visit.terms.streakDay, 1);
    assert.equal(visit.receipt.diamonds, 10);
    assert.deepEqual(await vip.forgiven(), []);
    assert.equal((await free.spent()).c, 0);
  }
  // A Hub visit that can ask waits only for this question. With protection off it waits for nobody.
  const { readdirSync } = await import('node:fs');
  const asks = await slurp(
    'supabase/migrations/' +
      readdirSync(new URL('../../supabase/migrations/', import.meta.url)).find((f) =>
        f.endsWith('_a_hub_visit_asks_before_it_restarts_a_streak.sql')
      )
  );
  await root.query(asks);
  waits = true;
  if (process.argv.includes('--post-images')) {
    const out = {};
    for (const [, signature] of asks.matchAll(/^-- @replaces-md5: (\S+)=/gm))
      out[signature] = (
        await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])
      ).h;
    console.log(JSON.stringify(out));
  }
  for (const [, expression] of asks.matchAll(/^-- @live-proof: (.+)$/gm))
    assert.equal((await one('SELECT (' + expression + ') passed')).passed, true, expression);
  {
    const off = await person({ ago: [2, 3] });
    const paid = await off.ask();
    assert.equal(paid.receipt.diamonds, 5, 'switched off, a visit that can ask is paid at once');
    assert.equal(paid.waitsForChoice, false);
  }
  // The migration that ships with the screen switches it on, from the next whole Chicago date. That
  // date travels back in this database only.
  const opening = await slurp(
    'supabase/migrations/20261223121648_streak_protection_opens_with_its_price.sql'
  );
  await root.query(opening);
  for (const [, expression] of opening.matchAll(/^-- @live-proof: (.+)$/gm))
    assert.equal((await one('SELECT (' + expression + ') passed')).passed, true);
  const opened = await one(
    'SELECT (effective_on-$1::date)::int days,checkin,streak_shield_price price FROM smarter_private.daily_v1_reward_terms WHERE version=3',
    [day]
  );
  assert.deepEqual(opened, { days: 1, checkin: [5, 5, 10, 10, 15, 15, 40], price: PRICE });
  {
    const early = await person({ ago: [2, 3], vip: true });
    assert.equal((await early.status()).protection, null, 'not before that date');
  }
  await terms(
    "UPDATE smarter_private.daily_v1_reward_terms SET effective_on='2026-01-02' WHERE version=3"
  );

  // ── VIP and the free week: forgiven once, by itself, and the forgiven date pays nothing ──
  for (const who of [{ vip: true }, { week: true }]) {
    const m = await person({ ...who, ago: [2, 3, 4] });
    const before = await m.status();
    assert.equal(before.protection.automatic, true);
    assert.equal(before.protection.canBuy, false);
    assert.equal(before.protection.reason, 'vip_automatic');
    assert.equal(before.terms.streakDay, 4, 'three check-ins, a missed date, then day four');
    const funded = await m.balance(),
      visit = await m.visit();
    assert.equal(visit.terms.streakDay, 4);
    assert.equal(visit.receipt.diamonds, 20, 'the free week pays the VIP double');
    assert.equal(
      (await m.balance()) - funded,
      visit.receipt.diamonds,
      'the forgiven date paid nothing'
    );
    assert.deepEqual(await m.forgiven(), ['1:vip']);
    await m.visit();
    assert.deepEqual(await m.forgiven(), ['1:vip'], 'a second visit forgives nothing more');
    // The second miss inside seven dates starts the week again.
    await m.later(2);
    assert.equal((await m.status()).terms.streakDay, 1);
    const again = await m.visit();
    assert.equal(again.terms.streakDay, 1);
    assert.deepEqual(await m.forgiven(), ['3:vip']);
    assert.equal((await m.buy()).error, 'vip_automatic');
    assert.equal((await m.spent()).c, 0);
  }
  // Two dates missed in a row are not one missed date. A pass and an expired VIP are not VIP here.
  {
    const two = await person({ vip: true, ago: [3, 4, 5] });
    assert.equal((await two.visit()).terms.streakDay, 1);
    assert.deepEqual(await two.forgiven(), []);
    const pass = await person({ pass: true, ago: [2, 3] });
    assert.equal((await pass.status()).protection.automatic, false);
    assert.equal((await pass.visit()).terms.streakDay, 1);
    const lapsed = await person({ vip: true, ago: [2, 3] });
    await root.query(
      "UPDATE public.profiles SET vip_expires_at=now()-interval '1 hour' WHERE id=$1",
      [lapsed.id]
    );
    assert.equal((await lapsed.visit()).terms.streakDay, 1);
    assert.deepEqual(await lapsed.forgiven(), []);
  }
  // The window edge: the seventh date after a forgiven date can be forgiven, the sixth cannot.
  for (const [apart, expected] of [
    [6, 1],
    [7, 6],
  ]) {
    const m = await person({ vip: true });
    // Forgiven date F, check-ins on every date after it but yesterday, which is F + apart.
    await m.checked([...Array(apart - 1).keys()].map((i) => i + 2));
    await root.query(
      "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-1-$3::int,'vip')",
      [m.id, day, apart]
    );
    assert.equal(
      (await m.visit()).terms.streakDay,
      expected === 1 ? 1 : apart,
      'missed ' + apart + ' dates after the last forgiven one'
    );
    assert.equal((await m.forgiven()).length, expected === 1 ? 1 : 2);
  }

  // ── The shield, bought ahead ──
  {
    const m = await person({ ago: [1, 2, 3] });
    const start = await m.balance(),
      request = randomUUID();
    const offer = (await m.status()).protection;
    assert.deepEqual(
      [offer.price, offer.canBuy, offer.covers, offer.held, offer.automatic],
      [PRICE, true, null, false, false]
    );
    const bought = await m.buy(request);
    assert.deepEqual(bought.shield, {
      price: PRICE,
      covers: null,
      diamondsSpent: PRICE,
      replayed: false,
    });
    assert.equal(bought.protection.held, true);
    assert.equal(bought.protection.reason, 'already_protected');
    assert.equal(await m.balance(), start - PRICE);
    // Replay: the same request answers with the purchase and debits nothing. Another request is refused.
    const replay = await m.buy(request);
    assert.equal(replay.shield.replayed, true);
    assert.equal(replay.shield.diamondsSpent, 0);
    assert.equal(replay.ok, true);
    assert.equal((await m.buy()).error, 'already_protected');
    assert.deepEqual(await m.spent(), { n: PRICE, c: 1 });
    // A date is missed. The shield keeps the streak at the next check-in and is used up.
    assert.equal((await m.status()).protection.willProtect, null, 'nothing has been missed yet');
    await m.later(1);
    const held = await m.status();
    assert.equal(held.terms.streakDay, 1 + 3);
    assert.ok(held.protection.willProtect);
    const visit = await m.visit();
    assert.equal(visit.terms.streakDay, 4);
    assert.equal(visit.receipt.diamonds, 10);
    assert.deepEqual(await m.forgiven(), ['1:shield']);
    assert.equal(visit.protection.held, false);
    assert.equal(visit.protection.reason, 'protected_recently');
    assert.equal(visit.protection.dates[0].source, 'shield');
    // At most one in seven: refused until the seventh date, with the date it opens.
    const refused = await m.buy();
    assert.equal(refused.error, 'protected_recently');
    assert.equal(
      refused.protection.availableOn,
      (await one('SELECT ($1::date+6)::text d', [day])).d
    );
    await m.later(5);
    await m.checked([1]);
    assert.equal((await m.buy()).error, 'protected_recently');
    await m.later(1);
    await m.checked([1]);
    assert.equal((await m.buy()).shield.diamondsSpent, PRICE);
    assert.deepEqual(await m.spent(), { n: 2 * PRICE, c: 2 });
    // A streak already broken by two missed dates does not use the shield up.
    await m.later(3);
    assert.equal((await m.visit()).terms.streakDay, 1);
    assert.equal((await m.status()).protection.held, true);
  }
  // ── Bought on the date after the miss, before and after that date's check-in ──
  {
    const m = await person({ ago: [2, 3, 4, 5] });
    const offer = (await m.status()).protection;
    assert.equal(offer.canBuy, true);
    assert.equal(offer.covers, (await one('SELECT ($1::date-1)::text d', [day])).d);
    assert.equal((await m.status()).terms.streakDay, 1);
    const bought = await m.buy();
    assert.equal(bought.shield.covers, offer.covers);
    assert.equal(bought.terms.streakDay, 5);
    assert.equal((await m.visit()).receipt.diamonds, 15);
    assert.deepEqual(await m.forgiven(), ['1:shield']);
    const late = await person({ ago: [2, 3, 4, 5] });
    assert.equal((await late.visit()).receipt.diamonds, 5);
    const after = await late.buy();
    assert.equal(after.shield.diamondsSpent, PRICE);
    assert.equal(after.terms.streakDay, 5);
    assert.equal((await late.visit()).receipt.diamonds, 5, 'the check-in already paid stands');
    await late.later(1);
    assert.equal((await late.status()).terms.streakDay, 6);
  }
  // ── A Hub visit asks before it restarts the streak ──
  {
    const m = await person({ ago: [2, 3, 4, 5] }),
      start = await m.balance();
    const asked = await m.ask();
    assert.equal(asked.waitsForChoice, true);
    assert.equal(asked.claimed, true, 'the visit is stamped');
    assert.equal(asked.receipt.diamonds, 0);
    assert.equal(asked.protection.covers, (await one('SELECT ($1::date-1)::text d', [day])).d);
    assert.equal((await m.ask()).waitsForChoice, true, 'asking again pays nothing');
    assert.equal(await m.balance(), start);
    const kept = await m.buy();
    assert.equal(kept.waitsForChoice, false);
    const settled = await m.ask();
    assert.equal(settled.receipt.diamonds, 15);
    assert.equal(await m.balance(), start - PRICE + 15, 'paid once, at the day the shield kept');
    await m.visit();
    assert.equal(await m.balance(), start - PRICE + 15);
    // "Start Again" is a visit that does not ask. So is any page opened before this shipped.
    const again = await person({ ago: [2, 3, 4, 5] });
    await again.ask();
    const fresh = await again.visit();
    assert.equal(fresh.receipt.diamonds, 5);
    assert.equal(fresh.terms.streakDay, 1);
    assert.equal(fresh.waitsForChoice, false);
    assert.equal((await again.spent()).c, 0);
    // Nobody else waits: no miss, VIP, a held shield, two dates missed, a date forgiven days ago.
    const held = await person({ ago: [1, 2] });
    await held.buy();
    await held.later(1);
    const recent = await person({ ago: [2, 4, 5] });
    await root.query(
      "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-3,'shield')",
      [recent.id, day]
    );
    for (const [other, paid] of [
      [await person({ ago: [1, 2] }), 10],
      [await person(), 5],
      [await person({ ago: [2, 3], vip: true }), 20],
      [held, 10],
      [await person({ ago: [3, 4] }), 5],
      [recent, 5],
    ]) {
      const state = await other.ask();
      assert.equal(state.waitsForChoice, false);
      assert.equal(state.receipt.diamonds, paid);
    }
  }
  // ── A question left unanswered settles by itself, as "Start Again" ──
  {
    // The activity limits have been in force for a month.
    await root.query(
      'ALTER TABLE smarter_private.diamond_activity_terms DISABLE TRIGGER activity_terms_are_versioned; UPDATE smarter_private.diamond_activity_terms SET effective_on=effective_on-30; ALTER TABLE smarter_private.diamond_activity_terms ENABLE TRIGGER activity_terms_are_versioned;'
    );
    const at = async (n) => (await one('SELECT ($1::date-$2::int)::text d', [day, n])).d;
    const credits = async (m) =>
      (
        await root.query(
          "SELECT right(reference_id,10) d,amount::int n FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='daily_v1_checkin' ORDER BY 1",
          [m.id]
        )
      ).rows.map((r) => r.d + '=' + r.n);
    const counted = async (m) =>
      (
        await root.query(
          'SELECT earned_on::text d,sum(awarded)::int n FROM smarter_private.diamond_activity_days WHERE user_id=$1 GROUP BY 1 ORDER BY 1',
          [m.id]
        )
      ).rows.map((r) => r.d + '=' + r.n);
    const device = async (m) => {
      const c = await connect();
      await c.query(
        "SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)",
        [JSON.stringify({ role: 'authenticated', sub: m.id }), m.id]
      );
      await c.query('SET ROLE authenticated');
      return c;
    };
    const unanswered = async (options = {}) => {
      const m = await person({ ago: [2, 3, 4, 5], ...options });
      assert.equal((await m.ask()).waitsForChoice, true);
      await m.later(1);
      return m;
    };
    const yesterday = await at(1);
    const both = [yesterday + '=5', day + '=5'];

    // The next Hub visit pays both dates, each once and each counted on its own date.
    const hub = await unanswered();
    const before = await hub.balance();
    await hub.status();
    assert.equal(await hub.balance(), before, 'looking pays nothing');
    const next = await hub.ask();
    assert.equal(next.terms.streakDay, 2);
    assert.equal(next.receipt.diamonds, 5);
    assert.deepEqual(await credits(hub), both);
    assert.deepEqual(await counted(hub), both);
    await hub.ask();
    await hub.visit();
    assert.equal(await hub.balance(), before + 10, 'a repeat pays nothing');
    const old = next.history.find((h) => h.date === yesterday);
    assert.equal(old.diamonds, 5, 'the history shows the date paid');

    // The next Arena check-in does the same.
    const arena = await unanswered();
    const offered = (await arena.status()).choices[0];
    const claimed = (
      await arena.c.query("SELECT public.sp_daily_rewards_v1('arena','claim',$1,$2) s", [
        day,
        offered,
      ])
    ).rows[0].s;
    assert.equal(claimed.ok, true);
    assert.deepEqual(await credits(arena), both);
    assert.deepEqual(await counted(arena), both);

    // Two devices at once: one payment for each date.
    for (let i = 0; i < 5; i++) {
      const m = await unanswered();
      const two = await Promise.all([device(m), device(m)]);
      await Promise.all([
        two[0].query("SELECT public.sp_daily_rewards_v1('hub','visit',NULL,NULL,NULL,'can_ask')"),
        two[1].query("SELECT public.sp_daily_rewards_v1('arena','claim',$1,$2)", [day, offered]),
        m.ask(),
      ]);
      assert.deepEqual(await credits(m), both);
      assert.deepEqual(await counted(m), both);
    }

    // A visit that is itself being asked still pays the older date.
    const twice = await unanswered();
    await twice.later(1);
    const asked = await twice.ask();
    assert.equal(asked.waitsForChoice, true);
    assert.deepEqual(await credits(twice), [(await at(2)) + '=5']);
    // The shield for the new miss is still for sale, and keeps the streak that restarted on that date.
    assert.equal((await twice.buy()).shield.covers, yesterday);
    assert.equal((await twice.ask()).terms.streakDay, 2);
    assert.deepEqual(await credits(twice), [(await at(2)) + '=5', day + '=5']);

    // A shield bought ahead, or VIP started, after the date does not reach back to it.
    const ahead = await unanswered();
    assert.equal((await ahead.buy()).shield.covers, null);
    await ahead.ask();
    assert.deepEqual(await credits(ahead), both);
    assert.equal((await ahead.status()).protection.held, true);
    const vip = await unanswered();
    await root.query(
      "UPDATE public.profiles SET is_vip=true,vip_tier='monthly',vip_expires_at=now()+interval '20 days' WHERE id=$1",
      [vip.id]
    );
    await vip.ask();
    assert.deepEqual(await credits(vip), [yesterday + '=5', day + '=10']);
    // A shield bought on the date itself, with the answer lost after it, pays the day it kept.
    const kept = await person({ ago: [2, 3, 4, 5] });
    await kept.ask();
    await kept.buy();
    await kept.later(1);
    await kept.ask();
    assert.equal((await credits(kept))[0], yesterday + '=15');

    // The limits are the ones of the date it was earned.
    const fill = (m, on, n) =>
      root.query(
        "INSERT INTO smarter_private.diamond_activity_days(user_id,earned_on,kind,awarded) VALUES($1,$2,'trivia',$3)",
        [m.id, on, n]
      );
    const full = await unanswered();
    await fill(full, yesterday, 298);
    await full.ask();
    await full.visit();
    assert.deepEqual(await credits(full), [day + '=5'], 'no room on that date, none paid for it');
    const busy = await unanswered();
    await fill(busy, day, 300);
    await busy.ask();
    assert.deepEqual(await credits(busy), [yesterday + '=5'], "today's limit is not that date's");

    // An issuer that is frozen is asked again on the visit after.
    const frozen = await unanswered();
    await root.query(
      "INSERT INTO public.ca_payout_freeze(scope,cleared_at) VALUES('diamond_issuance',NULL)"
    );
    await frozen.ask();
    assert.deepEqual(await credits(frozen), []);
    await root.query("DELETE FROM public.ca_payout_freeze WHERE scope='diamond_issuance'");
    await frozen.ask();
    assert.deepEqual(await credits(frozen), both);

    // A date that never waited is never paid late, and no caller can name one.
    const never = await person({ ago: [1, 2] });
    await never.ask();
    assert.deepEqual(await credits(never), [day + '=10']);
    for (const caller of [never, hub]) {
      const answer = await one(
        "SELECT public.award_diamonds_v2($1,'daily_v1_checkin','daily_v1_checkin:'||$1::uuid||':'||$2::text,NULL,'{\"_source\":\"sp_daily_rewards_v1\"}') a",
        [caller.id, yesterday]
      );
      assert.equal(answer.a.success, false);
    }
  }
  // ── Refused cleanly: nothing to protect, no diamonds, paused, no request id, signed out ──
  {
    const none = await person();
    assert.equal((await none.buy()).error, 'nothing_to_protect');
    const gone = await person({ ago: [3, 4] });
    assert.equal((await gone.buy()).error, 'nothing_to_protect');
    const poor = await person({ ago: [1], diamonds: 24 });
    assert.equal((await poor.buy()).error, 'insufficient_diamonds');
    assert.equal(await poor.balance(), 24);
    for (const m of [none, gone, poor])
      assert.equal(
        (
          await one(
            'SELECT count(*)::int n FROM smarter_private.daily_v1_streak_shields WHERE user_id=$1',
            [m.id]
          )
        ).n,
        0
      );
    await assert.rejects(
      () => poor.c.query('SELECT public.fn_protect_my_streak(NULL)'),
      /Request Id Required/
    );
    const horse = await person({ ago: [1] });
    await root.query('UPDATE public.profiles SET is_horse=true WHERE id=$1', [horse.id]);
    assert.equal((await horse.buy()).error, 'not_available');
    const paused = await person({ ago: [1] });
    await root.query("UPDATE smarter_private.daily_v1_rollout SET mode='paused'");
    assert.equal((await paused.buy()).error, 'program_paused');
    assert.equal((await paused.spent()).c, 0);
    await root.query("UPDATE smarter_private.daily_v1_rollout SET mode='active'");
  }
  // Two devices at once: the same request, and two requests. One shield, one debit.
  for (const same of [true, false]) {
    const m = await person({ ago: [1, 2] }),
      other = await connect();
    await other.query(
      `SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)`,
      [JSON.stringify({ role: 'authenticated', sub: m.id }), m.id]
    );
    await other.query('SET ROLE authenticated');
    const a = randomUUID(),
      b = same ? a : randomUUID();
    await Promise.all([m.buy(a), other.query('SELECT public.fn_protect_my_streak($1)', [b])]);
    assert.deepEqual(await m.spent(), { n: PRICE, c: 1 });
  }
  // ── A shield and VIP together: VIP first, the shield is kept, and still one date in seven ──
  {
    const m = await person({ ago: [1, 2] });
    await m.buy();
    await root.query(
      "UPDATE public.profiles SET is_vip=true,vip_tier='monthly',vip_expires_at=now()+interval '20 days' WHERE id=$1",
      [m.id]
    );
    await m.later(1);
    assert.equal((await m.visit()).terms.streakDay, 3);
    assert.deepEqual(await m.forgiven(), ['1:vip']);
    assert.equal((await m.status()).protection.held, true);
    await m.later(2);
    assert.equal(
      (await m.visit()).terms.streakDay,
      1,
      'the shield does not make a second date in the same seven'
    );
    await root.query('UPDATE public.profiles SET is_vip=false WHERE id=$1', [m.id]);
    await m.later(6);
    await m.checked([2, 3, 4, 5]);
    assert.equal((await m.status()).protection.held, true);
    await m.visit();
    assert.deepEqual(await m.forgiven(), ['1:shield', '9:vip'], 'the kept shield works later');
  }

  // ── Month ends, the year end and both clock changes are ordinary dates ──
  for (const [d, label] of [
    ['2027-03-01', 'month end'],
    ['2028-02-29', 'leap day'],
    ['2027-01-01', 'year end'],
    ['2026-11-02', 'clocks back'],
    ['2027-03-15', 'clocks forward'],
  ]) {
    const m = await person({ vip: true });
    for (const n of [2, 3, 4])
      await root.query(
        `INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES($1,'arena',$2::date-$3::int,$4,ARRAY['stamp-1'])`,
        [m.id, d, n, 10 - n]
      );
    await root.query("INSERT INTO public.test_entitlements VALUES($1,'lifetime')", [m.id]);
    const read = async () =>
      (await one('SELECT smarter_private.daily_v1_streak_day($1,$2::date) n', [m.id, d])).n;
    assert.equal(await read(), 4, label);
    await root.query('SELECT smarter_private.daily_v1_protect_streak($1,$2::date)', [m.id, d]);
    assert.equal(
      (
        await one(
          'SELECT count(*)::int n FROM smarter_private.daily_v1_forgiven_dates WHERE user_id=$1 AND missed_on=$2::date-1',
          [m.id, d]
        )
      ).n,
      1
    );
    assert.equal(await read(), 4, label);
  }
  // Seven in a week still pays day seven, and the week after a forgiven date starts at one.
  {
    const m = await person({ vip: true, ago: [2, 3, 4, 5, 6, 7] });
    const seventh = await m.visit();
    assert.equal(seventh.terms.streakDay, 7);
    assert.equal(seventh.receipt.diamonds, 80);
    await m.later(1);
    assert.equal((await m.status()).terms.streakDay, 1);
  }

  // ── Trivia: the bought freeze is unchanged, and VIP has one missed date a week without spending one ──
  {
    const play = async (id, ago) =>
      (
        await one('SELECT public.trivia_streak_apply_daily_v1($1,$2::date-$3::int) r', [
          id,
          day,
          ago,
        ])
      ).r;
    const held = async (id) =>
      (
        await one(
          'SELECT coalesce(max(quantity),0)::int n FROM public.trivia_user_items WHERE user_id=$1',
          [id]
        )
      ).n;
    await root.query('SELECT set_config(\'request.jwt.claims\',\'{"role":"service_role"}\',false)');
    for (const vip of [true, false]) {
      const { id } = await person({ vip });
      await root.query(
        "INSERT INTO public.trivia_user_items(user_id,item_type,quantity) VALUES($1,'streak_shield',1)",
        [id]
      );
      await play(id, 10);
      const first = await play(id, 8);
      assert.deepEqual(
        [first.currentStreak, first.freezeConsumed, await held(id)],
        [2, true, vip ? 1 : 0]
      );
      const second = await play(id, 6);
      assert.deepEqual(
        [second.currentStreak, second.freezeConsumed, await held(id)],
        vip ? [3, true, 0] : [1, false, 0]
      );
      await play(id, 3);
      assert.equal(
        (await play(id, 1)).currentStreak,
        vip ? 2 : 1,
        'seven dates after the VIP one, another'
      );
    }
  }
  console.log(
    'PASS PostgreSQL: installed switched off; VIP and the free week forgive one date in seven; the shield bought ahead, on the day, replayed, raced and refused; shield with VIP; window, month, year and clock-change edges; an unanswered question settled on the next visit or check-in; Trivia'
  );
  {
    await root.query(
      await slurp(
        'supabase/migrations/20261229135912_manual_arena_check_ins_and_verified_daily_mission_rewards.sql'
      )
    );
    await terms(
      "UPDATE smarter_private.daily_v1_reward_terms SET effective_on='2026-01-03' WHERE version=4"
    );
    const claim = async (m, s) =>
      (
        await m.c.query("select public.sp_daily_rewards_v1('arena','claim',$1,$2) s", [
          day,
          s.choices[0],
        ])
      ).rows[0].s;
    for (const vip of [false, true]) {
      const scale = vip ? 2 : 1;
      const sum = await one(
        'select sum(free)::int as f,sum(vip)::int as v,count(*)::int as slots from smarter_private.reward_calendar'
      );
      assert.deepEqual(sum, { f: 450, v: 900, slots: 30 });
      for (const n of [1, 7, 14, 21, 28, 29, 30, 31, 60, 61]) {
        const m = await person({
          vip,
          lane: 'arena',
          ago: Array.from({ length: n - 1 }, (_, i) => i + 1),
        });
        const start = await m.balance();
        await m.visit();
        assert.equal(await m.balance(), start, 'Hub cannot pay on visit');
        const s = await m.status();
        const slot = ((n - 1) % 30) + 1;
        assert.equal(s.calendar.slot, slot);
        assert.equal(s.calendar.items.length, 30);
        assert.equal(s.calendar.streak, n - 1);
        assert.equal(
          s.terms.offer,
          scale * (slot === 30 ? 45 : [5, 5, 10, 10, 15, 15, 40][(slot - 1) % 7])
        );
        const receipt = await claim(m, s);
        assert.equal(receipt.ok, true);
        assert.equal(receipt.calendar.streak, n);
        assert.equal(receipt.receipt.diamonds, s.terms.offer);
        await claim(m, s);
        assert.equal(await m.balance(), start + s.terms.offer);
        if (n === 7 && !vip) assert.equal(receipt.protection.held, true);
        await m.c.end();
      }
      const gap = await person({ vip, lane: 'arena', ago: [2, 3, 4] });
      const before = await gap.status();
      assert.equal(before.calendar.slot, 4);
      const checked = await claim(gap, before);
      assert.equal(checked.calendar.streak, vip ? 4 : 1);
      assert.equal(checked.receipt.diamonds, 10 * scale);
      const two = await person({ vip, lane: 'arena', ago: [3, 4, 5] });
      const after = await claim(two, await two.status());
      assert.equal(after.calendar.streak, 1);
      assert.equal(after.calendar.slot, 4);
    }
    await testConnectedMissions(root, person, day);
    const m = await person();
    const mission = async (a = 'sync', i = null, token = null) =>
      (
        await m.c.query("select public.sp_daily_rewards_v1('missions',$1,$2,NULL,$3,$4) s", [
          a,
          day,
          i,
          token,
        ])
      ).rows[0].s;
    let state = await mission();
    assert.equal(state.practice.length, 3);
    assert.equal((await mission('answer', 0, 'Old answers cannot pay')).ok, false);
    state = await mission('swap', 0, state.practice[0].activity + ':0');
    assert.equal(state.practice[0].swapped, true);
    assert.equal((await mission('swap', 1, state.practice[1].activity + ':0')).ok, false);
    const before = await m.balance();
    for (const task of state.practice.slice(0, 2)) {
      for (let step = 0; step < task.goal; step++) {
        const token = task.activity + ':' + step;
        state = await mission('step', task.index, token);
        assert.equal(state.ok, true);
        assert.equal((await mission('step', task.index, token)).ok, false);
      }
    }
    assert.equal(state.claimed, true);
    assert.equal(state.receipt.diamonds, 5);
    assert.equal(state.weeklyChests, 1);
    await mission();
    assert.equal(await m.balance(), before + 5);
    console.log(
      'PASS calendar, manual payout, replay, missed dates, rollovers, protection, mission steps and swap'
    );

    const extra = state.practice[2];
    const prizeCount = state.receipt.items.length;
    for (let step = 0; step < extra.goal; step++)
      state = await mission('step', extra.index, extra.activity + ':' + step);
    assert.equal(state.receipt.items.length, prizeCount + 1);
    assert.equal(await m.balance(), before + 5);
    const earned = await person({ lane: 'arena', ago: [1, 2, 3, 4, 5, 6] });
    await claim(earned, await earned.status());
    await earned.later(2);
    await root.query(
      'UPDATE smarter_private.reward_freeze SET earned_on=earned_on-2 WHERE user_id=$1',
      [earned.id]
    );
    const kept = await claim(earned, await earned.status());
    assert.equal(kept.calendar.streak, 8);
    assert.equal(kept.protection.held, false);
    assert.equal((await earned.spent()).c, 0);
    console.log('PASS extra item and earned freeze');
    const racer = await person({ lane: 'arena' });
    const otherClient = await connect();
    await otherClient.query(
      "SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)",
      [JSON.stringify({ role: 'authenticated', sub: racer.id }), racer.id]
    );
    await otherClient.query('SET ROLE authenticated');
    const preview = await racer.status(),
      openingBalance = await racer.balance();
    const pair = await Promise.all([claim(racer, preview), claim({ c: otherClient }, preview)]);
    assert.deepEqual(pair[0].receipt, pair[1].receipt);
    assert.equal(await racer.balance(), openingBalance + 5);
    const stale = (
      await racer.c.query("SELECT public.sp_daily_rewards_v1('arena','claim',$1::date-1,$2) s", [
        day,
        preview.choices[0],
      ])
    ).rows[0].s;
    assert.equal(stale.ok, false);
    const oldCount = await one(
      "SELECT count(*)::int n FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='daily_v1_checkin'",
      [racer.id]
    );
    assert.equal(oldCount.n, 1);
    console.log('PASS simultaneous claim, stale date and one wallet entry');
    const outsider = await person({ lane: 'hub', ago: [1, 2] });
    await root.query('UPDATE public.club_members SET is_active=false WHERE user_id=$1', [
      outsider.id,
    ]);
    // Historical automatic Hub payments have a funded receipt. A stamp alone cannot extend the streak.
    await root.query(
      "UPDATE smarter_private.daily_v1_days SET diamonds=5,funding_reason='funded' WHERE user_id=$1 AND lane='hub'",
      [outsider.id]
    );
    const hub = await outsider.visit();
    assert.equal(hub.receipt.diamonds, 10, 'Non-members keep their previous Hub entitlement');
    await root.query('UPDATE public.club_members SET is_active=true WHERE user_id=$1', [
      outsider.id,
    ]);
    const memberPreview = await outsider.status();
    assert.equal(memberPreview.terms.checkIn.diamonds, 10);
    const switchedBalance = await outsider.balance();
    await claim(outsider, memberPreview);
    assert.equal(await outsider.balance(), switchedBalance);
    console.log('PASS Hub-only member and same-day club join');
    await (
      await import('./test-reward-collection-postgres.mjs')
    ).default({ root, slurp, person, claim, day, connect });
    await testRewardEvents({ root, slurp, person, claim, day });
    await (
      await import('./test-reward-center-postgres.mjs')
    ).default({ root, slurp, person, claim, day });
    // Every member above holds a connection. Let them go before the next group arrives.
    for (const c of connections.splice(1)) await c.end();
    await (
      await import('./test-streak-make-good-postgres.mjs')
    ).default({ root, slurp, person, claim, day });
    // Every earlier member is finished with; the scratch cluster allows 100 connections.
    for (const c of connections.splice(1)) await c.end().catch(() => {});
    await (
      await import('./test-personal-missions-postgres.mjs')
    ).default({ root, slurp, person, day });
    for (const c of connections.splice(1)) await c.end().catch(() => {});
    await (
      await import('./test-reward-return-postgres.mjs')
    ).default({ root, slurp, person, claim, day, connections });
  }
} finally {
  for (const c of connections) await c.end().catch(() => {});
  await admin.query('DROP DATABASE IF EXISTS ' + db + ' WITH (FORCE)').catch(() => {});
  await admin.end();
}

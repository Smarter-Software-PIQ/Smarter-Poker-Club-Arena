import { expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const named = (slug: string) =>
  resolve(MIGRATIONS, readdirSync(MIGRATIONS).find((f) => f.endsWith(`_${slug}.sql`))!);
const OFFER = named('the_free_week_ends_with_one_offer_shown_when_due');
const MONTH = named('a_free_month_that_ends_shows_the_one_dollar_card_once');

/**
 * Owner, December 23, 2026: put the $1 card in front of a player when the free week expires, in the
 * app only. Days 5, 6 and 7, once a day; the first visit after it ends; one reminder on the first visit from
 * day 14 to day 21; then nothing. Never to a VIP, never in a seat, never while the free week is off, and the server keeps
 * what was shown.
 *
 * Runs the real migrations on a private PostgreSQL server and moves the player's week, not the clock.
 */
it('shows the card when the week runs out, once each time, and to nobody else', async () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the free week offer proof');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'vip-week-offer-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[]) => {
    const dropRoot = asRoot && cmd !== 'psql';
    const out = spawnSync(
      dropRoot ? 'runuser' : `${bin}/${cmd}`,
      dropRoot ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        encoding: 'utf8',
        stdio: ['ignore', cmd === 'pg_ctl' ? 'ignore' : 'pipe', 'pipe'],
      }
    );
    if (out.status !== 0) throw new Error(`${cmd} failed: ${out.stderr || out.error}`);
    return (out.stdout ?? '').trim();
  };
  const PSQL = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
  const file = (path: string) => run('psql', [...PSQL, '-f', resolve(ROOT, path)]);
  const sql = (text: string) => run('psql', [...PSQL, '-c', text]);

  let made = 0;
  const player = (profile = 'false, NULL, NULL') => {
    made += 1;
    const id = `bbbbbbbb-0000-0000-0000-${String(made).padStart(12, '0')}`;
    sql(
      `INSERT INTO public.profiles (id, is_vip, vip_tier, vip_expires_at) VALUES ('${id}', ${profile})`
    );
    return id;
  };
  /** The player's first seat was this long ago. */
  const since = (id: string, ago: string) =>
    sql(`INSERT INTO public.vip_trials (user_id, started_at, ends_at)
      VALUES ('${id}', now() - interval '${ago}', now() - interval '${ago}' + interval '168 hours')
      ON CONFLICT (user_id) DO UPDATE SET started_at = EXCLUDED.started_at, ends_at = EXCLUDED.ends_at`);
  const due = (id: string) =>
    sql(`SELECT COALESCE(moment, '-') || ' ' || reason FROM public.fn_vip_week_offer_due('${id}')`);
  const show = (id: string, moment: string, price = 'intro') =>
    sql(`SELECT public.fn_vip_week_offer_show('${id}', '${moment}', '${price}')->>'moment'`);
  /** What was shown was shown on an earlier date. */
  const nextDate = (id: string) =>
    sql(
      `UPDATE public.vip_week_offers SET shown_on = shown_on - 1, shown_at = shown_at - interval '1 day' WHERE user_id = '${id}'`
    );

  /** They were shown the ended state two hours after their week, whenever that week was. */
  const endedOnDay8 = (id: string) =>
    sql(`UPDATE public.vip_week_offers o SET shown_at = t.started_at + interval '170 hours'
      FROM public.vip_trials t WHERE t.user_id = o.user_id AND o.user_id = '${id}' AND o.moment = 'ended'`);

  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    file('tests/sql/vip-monthly-allowances/fixture.sql');
    file('tests/sql/vip-monthly-allowances/preimage.sql');
    file(named('vip_monthly_allowances_have_one_server_source'));
    file('tests/sql/vip-entitlement/fixture.sql');
    file('tests/sql/vip-entitlement/preimage.sql');
    file(named('the_first_week_is_free_and_one_function_answers_who_is_vip'));
    sql(`CREATE TABLE public.lightning_pool_session (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid, exited_at timestamptz)`);
    file(OFFER);
    for (const [, proof] of readFileSync(OFFER, 'utf8').matchAll(/^-- @live-proof: (.+)$/gm))
      expect(sql(`SELECT ${proof}`), proof).toBe('t');

    // The free week is off: nothing, even for a week on record.
    const first = player();
    since(first, '100 hours');
    expect(due(first)).toBe('- week_off');
    expect(show(first, 'day_5')).toBe('');
    sql(`UPDATE public.vip_trial_program SET opened_at = now() - interval '60 days'`);

    // Days 1 to 4: nothing. Days 5, 6 and 7 by the player's own clock.
    for (const [ago, answer] of [
      ['1 hour', '- nothing_due'],
      ['95 hours 59 minutes', '- nothing_due'],
      ['96 hours 1 minute', 'day_5 due'],
      ['119 hours 59 minutes', 'day_5 due'],
      ['120 hours 1 minute', 'day_6 due'],
      ['144 hours 1 minute', 'day_7 due'],
      ['167 hours 59 minutes', 'day_7 due'],
      ['168 hours 1 minute', 'ended due'],
      ['60 days', 'ended due'],
    ]) {
      since(first, ago);
      expect(due(first), ago).toBe(answer);
    }

    // The whole run, for one player.
    since(first, '100 hours');
    expect(show(first, 'day_6'), 'only the one that is due').toBe('');
    expect(show(first, 'day_5')).toBe('day_5');
    expect(due(first)).toBe('- shown');
    expect(show(first, 'day_5'), 'once').toBe('');
    since(first, '121 hours');
    expect(due(first), 'day 6 began on the same date: tomorrow').toBe('- shown');
    nextDate(first);
    expect(show(first, 'day_6')).toBe('day_6');
    nextDate(first);
    since(first, '150 hours');
    expect(show(first, 'day_7')).toBe('day_7');
    since(first, '169 hours');
    expect(show(first, 'ended'), 'the first visit after it ended, on any date').toBe('ended');
    expect(due(first)).toBe('- nothing_due');
    nextDate(first);
    since(first, '311 hours');
    expect(due(first), 'day 13').toBe('- nothing_due');
    since(first, '313 hours');
    expect(due(first)).toBe('day_14 due');
    // Missed on day 14: the first visit up to the end of day 21, then never.
    for (const [ago, answer] of [
      ['336 hours 1 minute', 'day_14 due'],
      ['503 hours 59 minutes', 'day_14 due'],
      ['504 hours 1 minute', '- nothing_due'],
    ]) {
      since(first, ago);
      endedOnDay8(first);
      expect(due(first), ago).toBe(answer);
    }
    since(first, '400 hours');
    endedOnDay8(first);
    expect(show(first, 'day_14')).toBe('day_14');
    for (const ago of ['401 hours', '430 hours', '503 hours', '90 days']) {
      nextDate(first);
      since(first, ago);
      expect(due(first), `nothing after day 14: ${ago}`).toBe('- nothing_due');
    }
    expect(sql(`SELECT count(*) FROM public.vip_week_offers WHERE user_id = '${first}'`)).toBe('5');

    // Somebody whose first visit after the week is on day 14 is told once, not twice.
    const late = player();
    since(late, '315 hours');
    expect(show(late, 'ended')).toBe('ended');
    expect(due(late)).toBe('- nothing_due');

    // Never to a VIP of any kind, or to somebody with no week.
    for (const [profile, answer] of [
      [`true, 'lifetime', NULL`, '- has_lifetime'],
      [`true, 'monthly', now() + interval '20 days'`, '- has_vip'],
    ]) {
      const id = player(profile);
      since(id, '100 hours');
      expect(due(id)).toBe(answer);
      expect(show(id, 'day_5')).toBe('');
    }
    expect(due(player())).toBe('- no_week');
    expect(due('bbbbbbbb-0000-0000-0000-999999999999')).toBe('- no_player');
    // A pass covers the features today; the offer waits for it to end.
    const pass = player();
    since(pass, '200 hours');
    sql(`INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
      VALUES ('${pass}', 'daily_unlock_all', now() + interval '3 hours', 150)`);
    expect(due(pass)).toBe('- has_pass');
    sql(`UPDATE public.premium_feature_access SET expires_at = now() WHERE user_id = '${pass}'`);
    expect(due(pass)).toBe('ended due');
    // Paid during the week and was a VIP after it: the week is old news.
    const lapsed = player(`false, 'monthly', now() - interval '1 day'`);
    since(lapsed, '40 days');
    expect(due(lapsed)).toBe('- was_vip_since');
    // Paid, refunded inside the week: the offer comes at the ordinary price the server decided.
    const refunded = player(`false, NULL, now() - interval '3 days'`);
    since(refunded, '169 hours');
    expect(show(refunded, 'ended', 'regular')).toBe('ended');
    expect(sql(`SELECT price FROM public.vip_week_offers WHERE user_id = '${refunded}'`)).toBe(
      'regular'
    );

    // Not now, and not used up: an open or unsettled card, a seat, a Lightning pool.
    const busy = player();
    since(busy, '100 hours');
    for (const status of ['active', 'past_due', 'unpaid', 'incomplete']) {
      sql(`INSERT INTO public.vip_subscriptions (user_id, status) VALUES ('${busy}', '${status}')`);
      expect(due(busy), status).toBe('- billing_open');
      sql(`DELETE FROM public.vip_subscriptions WHERE user_id = '${busy}'`);
    }
    sql(`INSERT INTO public.table_seats (table_id, user_id) VALUES (gen_random_uuid(), '${busy}')`);
    expect(due(busy)).toBe('- seated');
    expect(show(busy, 'day_5')).toBe('');
    sql(`UPDATE public.table_seats SET left_at = now() WHERE user_id = '${busy}'`);
    sql(`INSERT INTO public.lightning_pool_session (player_id) VALUES ('${busy}')`);
    expect(due(busy)).toBe('- seated');
    sql(`UPDATE public.lightning_pool_session SET exited_at = now()`);

    // Two devices at once: one of them shows it.
    const session = () =>
      new Promise<string>((done, fail) => {
        const child = spawn(
          `${bin}/psql`,
          [
            ...PSQL,
            '-c',
            `BEGIN; SELECT public.fn_vip_week_offer_show('${busy}', 'day_5', 'intro')->>'moment'; SELECT pg_sleep(0.5); COMMIT;`,
          ],
          { cwd: scratch, env, stdio: ['ignore', 'pipe', 'pipe'] }
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('close', (code) => (code === 0 ? done(out.trim()) : fail(new Error(err))));
      });
    expect((await Promise.all([session(), session(), session()])).sort()).toEqual([
      '',
      '',
      'day_5',
    ]);

    // What it says: the week, the price and what was used, from the counts the features charge.
    const used = player();
    since(used, '170 hours');
    sql(`INSERT INTO public.vip_feature_usage_monthly (user_id, feature, month, usage_count)
      VALUES ('${used}', 'rabbit_hunt', 'trial', 34), ('${used}', 'time_bank_seconds', 'trial', 410),
             ('${used}', 'rabbit_hunt', '2026-12', 9)`);
    sql(`INSERT INTO public.throw_usage (user_id, throwable_id, created_at)
      VALUES ('${used}', 't', now() - interval '20 hours'), ('${used}', 't', now() - interval '1 minute')`);
    expect(
      JSON.parse(sql(`SELECT public.fn_vip_week_offer_show('${used}', 'ended', 'intro')`))
    ).toMatchObject({
      moment: 'ended',
      price: 'intro',
      recap: { rabbitHunts: 34, timeBanks: 21, throwables: 1 },
    });

    // THE FREE MONTH FROM BEFORE THE WEEK. Everything above ran on the first body; now the second.
    sql(`ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS vip_lifetime_card_purchase_id uuid;
      CREATE TABLE public.vip_diamond_purchase_requests (user_id uuid);
      CREATE TABLE public.diamond_transactions (user_id uuid, transaction_type text, type text)`);
    expect(
      sql(
        `SELECT md5(pg_get_functiondef('public.fn_vip_week_offer_due(uuid,timestamptz)'::regprocedure))`
      ),
      'the body it replaces is the one it names'
    ).toBe(/@replaces-md5: .*=([0-9a-f]{32})/.exec(readFileSync(MONTH, 'utf8'))![1]);
    file(MONTH);
    for (const [, proof] of readFileSync(MONTH, 'utf8').matchAll(/^-- @live-proof: (.+)$/gm))
      expect(sql(`SELECT ${proof}`), proof).toBe('t');
    const LAUNCH = '2026-12-24 00:00 America/Chicago';
    // The moments below are fixed dates, so the free week must have opened before them, not 60 days
    // before whatever day this runs: a year on, it had "not opened yet" and the answer was week_off.
    sql(`UPDATE public.vip_trial_program SET opened_at = '${LAUNCH}'`);
    /** Asked at a moment after launch: this proof must not depend on the day it runs. */
    const dueAt = (id: string, at = '2027-01-10 12:00+00') =>
      sql(
        `SELECT COALESCE(moment, '-') || ' ' || reason FROM public.fn_vip_week_offer_due('${id}', '${at}')`
      );
    const month = (tier = 'NULL') => player(`false, ${tier}, '2027-01-05 18:00+00'`);

    const free = month();
    expect(dueAt(free, '2027-01-05 17:59+00'), 'while it runs').not.toMatch(/due$/);
    expect(dueAt(free, '2027-01-05 18:00+00'), 'the minute it ends').toBe('month_ended due');
    expect(dueAt(month(`'monthly'`))).toBe('month_ended due');
    // is_vip is swept a little later than the date passes; the date decides.
    expect(dueAt(player(`true, NULL, '2027-01-05 18:00+00'`))).toBe('month_ended due');
    expect(dueAt(player(`true, NULL, '2027-01-05 18:00+00'`), '2027-01-05 17:59+00')).toBe(
      '- has_vip'
    );
    // From launch day on, and not before it.
    expect(dueAt(player(`false, NULL, '${LAUNCH}'`))).toBe('month_ended due');
    expect(dueAt(player(`false, NULL, '${LAUNCH}'::timestamptz - interval '1 second'`))).toBe(
      '- no_week'
    );

    // Anybody who ever paid is never shown it.
    for (const paid of [
      `INSERT INTO public.vip_subscriptions (user_id, status) VALUES ('ID', 'canceled')`,
      `INSERT INTO public.vip_subscriptions (user_id, status) VALUES ('ID', 'active')`,
      `INSERT INTO public.vip_signup_promo_awards (user_id) VALUES ('ID')`,
      `INSERT INTO public.vip_paid_invoice_terms (stripe_invoice_id, user_id) VALUES ('in_1', 'ID')`,
      `INSERT INTO public.vip_lifetime_purchases (user_id, entitlement_acquired_at) VALUES ('ID', now())`,
      `INSERT INTO public.vip_gifts (recipient_id, redeemed_at) VALUES ('ID', now())`,
      `INSERT INTO public.vip_diamond_purchase_requests (user_id) VALUES ('ID')`,
      `INSERT INTO public.diamond_transactions (user_id, transaction_type) VALUES ('ID', 'vip_membership')`,
      `INSERT INTO public.diamond_transactions (user_id, type) VALUES ('ID', 'vip_membership')`,
      `UPDATE public.profiles SET lifetime_vip_since = now() WHERE id = 'ID'`,
      `UPDATE public.profiles SET vip_gift_id = gen_random_uuid() WHERE id = 'ID'`,
      `UPDATE public.profiles SET vip_lifetime_card_purchase_id = gen_random_uuid() WHERE id = 'ID'`,
      `UPDATE public.profiles SET is_vip = true, vip_tier = 'lifetime' WHERE id = 'ID'`,
    ]) {
      const id = month();
      sql(paid.replace('ID', id));
      expect(dueAt(id), paid).not.toMatch(/due$/);
    }
    // Paying after the pop-up, or between it falling due and the visit, ends it too.
    const joined = month();
    sql(
      `INSERT INTO public.vip_subscriptions (user_id, status) VALUES ('${joined}', 'incomplete')`
    );
    expect(dueAt(joined), 'a card is open').not.toMatch(/due$/);

    // Not now, and not used up.
    const seated = month();
    sql(
      `INSERT INTO public.table_seats (table_id, user_id) VALUES (gen_random_uuid(), '${seated}')`
    );
    expect(dueAt(seated)).toBe('- seated');
    sql(`UPDATE public.table_seats SET left_at = now() WHERE user_id = '${seated}'`);
    expect(dueAt(seated)).toBe('month_ended due');
    const passed = month();
    sql(`INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
      VALUES ('${passed}', 'daily_unlock_all', '2027-01-11 00:00+00', 150)`);
    expect(dueAt(passed)).toBe('- has_pass');
    expect(dueAt(passed, '2027-01-11 00:01+00')).toBe('month_ended due');

    // Shown once, whatever they pressed, and nothing after it: no reminder, on any day.
    // The one writer reads the clock, so the showing is recorded here the way it records it.
    sql(
      `INSERT INTO public.vip_week_offers (user_id, moment, price) VALUES ('${free}', 'month_ended', 'intro')`
    );
    for (const at of ['2027-01-05 18:01+00', '2027-01-06', '2027-01-19', '2027-06-01'])
      expect(dueAt(free, at), at).toBe('- nothing_due');
    expect(() =>
      sql(
        `INSERT INTO public.vip_week_offers (user_id, moment, price) VALUES ('${free}', 'month_ended', 'intro')`
      )
    ).toThrow(/duplicate key/);

    // The month does not wait on the free week's switch; the week still does.
    sql(`UPDATE public.vip_trial_program SET opened_at = NULL`);
    expect(dueAt(month())).toBe('month_ended due');
    expect(dueAt(late)).toBe('- week_off');
    sql(`UPDATE public.vip_trial_program SET opened_at = now() - interval '60 days'`);
    // And the week is what it was.
    const week = player();
    since(week, '169 hours');
    expect(show(week, 'ended')).toBe('ended');

    // The rows are the server's: no player can read, write or run any of it.
    for (const statement of [
      'SELECT * FROM public.vip_week_offers',
      `SELECT public.fn_vip_week_offer_show('${used}', 'day_14', 'intro')`,
      `SELECT * FROM public.fn_vip_week_offer_due('${used}')`,
      `SELECT public.fn_vip_free_month_end('${used}')`,
    ])
      expect(() => sql(`SET ROLE authenticated; ${statement}`)).toThrow(/permission denied/);
    expect(() => sql(`SET ROLE service_role; DELETE FROM public.vip_week_offers`)).toThrow(
      /permission denied/
    );
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // best-effort shutdown
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);

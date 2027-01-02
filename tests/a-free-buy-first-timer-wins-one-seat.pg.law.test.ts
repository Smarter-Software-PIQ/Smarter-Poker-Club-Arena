/**
 * LAW: THE BEST FIRST-TIMER IN A DAYTIME FREE BUY WINS ONE SEAT, PAID ONCE
 * (2026-12-28).
 *
 * It moves promo chips by itself every day. One seat for one Free Buy, once ever
 * for a player, never outside its hours, never past the reserve, and a Horse on
 * the same terms as a person. The migration is installed on an isolated
 * PostgreSQL and played.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const SEATS = readFileSync(
  'supabase/migrations/20261228154102_the_best_first_timer_in_a_free_buy_wins_a_seat.sql',
  'utf8'
);
const ENTRY_PATCH = SEATS.indexOf(
  "  -- The entry is paid by that grant, not by the holder's own chips."
);
const PLAY_THROUGH_BEFORE = readFileSync(
  'tests/fixtures/union-promo-ticket-play-through-before-20261228154102.sql',
  'utf8'
);
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
/** PostgreSQL refuses to run as root, which is who a cloud session is. */
const NOBODY = 65534;
const as =
  typeof process.getuid === 'function' && process.getuid() === 0
    ? { uid: NOBODY, gid: NOBODY }
    : {};

let dir = '';
let started = false;
let socket = '';
const play = (sql: string) => {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

/** 7:40 PM in Chicago on December 28: both daytime Free Buys are over, the event is at 9 PM. */
const EVENING = '2026-12-29 01:40+00';
const award = (at = EVENING) =>
  Number(play(`select smarter_private.award_mystery_bounty_seats('${at}')`));
const uid = (who: string) => `md5('${who}')::uuid`;
const won = () =>
  play(`select string_agg(p.username||' '||f.name||' '||w.place, ', ' order by f.start_time)
          from smarter_private.mystery_bounty_seats_won w join profiles p on p.id=w.user_id join tournaments f on f.id=w.free_buy_id`);
const promo = () => Number(play(`select promo_wallet from union_wallets`));

const WORLD = `
  create role anon; create role authenticated; create role service_role;
  create schema smarter_private; create schema cron;
  create table cron.job(jobname text, schedule text, command text, active boolean default true);
  create function cron.schedule(text,text,text) returns void language sql as $$insert into cron.job values($1,$2,$3)$$;
  create table profiles(id uuid primary key, username text, is_horse boolean);
  create table club_members(user_id uuid, club_id uuid, status text, is_active boolean);
  create table tournaments(id uuid primary key, name text, union_id uuid, status text, start_time timestamptz,
    is_mystery_bounty boolean, free_buy boolean, guaranteed_prize numeric);
  create table tournament_players(tournament_id uuid, user_id uuid, position integer, club_id uuid);
  create table responsible_gaming_limits(user_id uuid, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table anti_cheat_device_sightings(user_id uuid, device_id text);
  create table union_wallets(union_id uuid primary key, promo_wallet numeric, updated_at timestamptz);
  create table union_wallet_transactions(union_id uuid, club_id uuid, wallet text, direction text, amount numeric,
    balance_after numeric, tx_type text, notes text, created_by uuid);
  create table chip_transactions(club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, notes text, metadata jsonb);
  create table notifications(id uuid primary key, user_id uuid, type text, title text, message text, link text, action_url text, data jsonb);
  create table tournament_tickets(id uuid primary key, club_id uuid, issued_by uuid, holder_id uuid, value numeric, note text,
    redemption_mode text, status text default 'issued');
  create table tournament_ticket_entry_targets(ticket_id uuid primary key, tournament_id uuid, club_id uuid, issued_by uuid, holder_id uuid,
    value numeric, entry_prize numeric, entry_bounty numeric, entry_fee numeric, idempotency_key text unique);
  create table club_invite_promo_offers(ticket_id uuid, offer_type text, union_id uuid);
  create table chip_ledger(id uuid default gen_random_uuid(), club_id uuid, from_type text, from_entity_id uuid, to_type text,
    to_entity_id uuid, category text, amount numeric, created_at timestamptz default now());
  create table grants(user_id uuid, amount numeric, source_ref text, funded_from uuid);
  create table price(price numeric); insert into price values(25);
  create table frozen(yes boolean); insert into frozen values(false);
  create function fn_platform_frozen() returns boolean language sql as $$select yes from frozen$$;
  create function fn_entry_purchases_frozen() returns boolean language sql as $$select false$$;
  create function fn_sp_setting(text, numeric) returns numeric language sql as $$select $2$$;
  create function fn_ca_is_cert_account(p uuid) returns boolean language sql as $$select p = md5('cert')::uuid$$;
  create function fn_ca_is_fixture_account(p uuid) returns boolean language sql as $$select false$$;
  create function smarter_private.bankroll_challenge_has_chip_dumping(p uuid) returns boolean language sql as $$select p = md5('dumper')::uuid$$;
  create function smarter_private.notification_producer_id(text, text) returns uuid language sql as $$select md5('notice:'||$1||':'||$2)::uuid$$;
  create function fn_ca_cashier_ticket_target_in_club(uuid, uuid) returns boolean language sql as $$select true$$;
  create function fn_tournament_club_for_user(uuid, uuid, uuid) returns uuid language sql as $$select $3$$;
  create function fn_ca_cashier_ticket_target_state(p uuid) returns jsonb language sql as $$
    select jsonb_build_object('ok', t.status in ('REGISTERING','RUNNING'), 'price', c.price, 'entry_prize', c.price * 0.4, 'entry_bounty', c.price * 0.5, 'entry_fee', c.price * 0.1) from price c, tournaments t where t.id=p$$;
  create function fn_ca_use_cashier_entry_ticket(uuid, uuid, uuid) returns jsonb language sql as $$select '{"ok":false}'::jsonb$$;
  create function fn_ca_promo_play_through_record_grant(uuid, uuid, numeric, text, text, uuid, text, uuid, numeric) returns uuid language sql as $$
    insert into grants values($2, $3, $5, $8) returning gen_random_uuid()$$;`;

const NIGHT = `
  truncate profiles, club_members, tournaments, tournament_players, responsible_gaming_limits, anti_cheat_device_sightings,
    union_wallets, union_wallet_transactions, chip_transactions, notifications, tournament_tickets, tournament_ticket_entry_targets,
    club_invite_promo_offers, chip_ledger, grants, smarter_private.mystery_bounty_seats_won;
  update frozen set yes=false; update price set price=25;
  insert into union_wallets values(${uid('midway')}, 50000, now());
  insert into tournaments values
    (${uid('event')},'25 Chip Mystery Bounty (NLH)',${uid('midway')},'REGISTERING','2026-12-29 03:00+00',true,false,10000),
    (${uid('before')},'25 Chip Mystery Bounty (NLH)',${uid('midway')},'COMPLETED','2026-12-28 03:00+00',true,false,10000),
    (${uid('morning')},'Morning Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-28 14:30+00',false,true,250),
    (${uid('midday')},'Midday Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-28 18:30+00',false,true,0),
    (${uid('afternoon')},'Afternoon Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-28 22:30+00',false,true,500),
    (${uid('yesterday')},'Afternoon Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-27 22:30+00',false,true,500);
  insert into profiles select md5(x)::uuid, x, x like 'horse%' from unnest(array['veteran','entered','excluded','cooling','cert','dumper','left',
    'ann','bob','cat','horseone']) x;
  insert into club_members select id, ${uid('kings')}, case username when 'left' then 'left' else 'active' end, true from profiles;
  insert into responsible_gaming_limits values(${uid('excluded')},'2027-06-01',null),(${uid('cooling')},null,'2027-06-01');
  insert into tournament_players values(${uid('before')},${uid('veteran')},50,${uid('kings')}),(${uid('event')},${uid('entered')},null,${uid('kings')});
  insert into tournament_players select f.id, p.id, array_position(array['veteran','entered','excluded','cooling','cert','dumper','left','ann','bob','cat','horseone'], p.username), ${uid('kings')}
    from tournaments f, profiles p where f.free_buy;`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  dir = mkdtempSync(join(tmpdir(), 'ca-mb-seat-'));
  if ('uid' in as) chownSync(dir, NOBODY, NOBODY);
  socket = scratchPostgresSocket();
  const data = join(dir, 'd');
  const log = join(dir, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
    cwd: dir,
    ...as,
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        ...['-D', data, '-l', log, '-w'],
        ...['-o', `${scratchPostgresListenOptions(socket)} -c fsync=off`, 'start'],
      ],
      { env, stdio: 'ignore', cwd: dir, ...as }
    )
  );
  started = true;
  play(
    WORLD +
      PLAY_THROUGH_BEFORE +
      `create trigger play_through after update of status on tournament_tickets for each row
         when (old.status = 'issued' and new.status = 'redeemed') execute function fn_ca_union_promo_ticket_play_through();` +
      // The entry door needs the whole of production's schema: it was played there,
      // rolled back, and the install rehearsal patches the real one.
      SEATS.slice(0, ENTRY_PATCH) +
      'END $patch$;' +
      SEATS.slice(SEATS.indexOf('-- @probe-for')).replace(
        /IF EXISTS \(SELECT 1 FROM pg_extension[^\n]*THEN/,
        'IF true THEN'
      )
  );
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], {
      env,
      cwd: dir,
      ...as,
    });
  if (dir) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => void play(NIGHT));

it('gives each daytime Free Buy one seat: the best finish by somebody who never played one and may be told', () => {
  expect(award()).toBe(2);
  expect(won()).toBe('ann Midday Free Buy (NLH) 8, bob Afternoon Free Buy (NLH) 9');
  expect(promo()).toBe(49_950);
});

it('pays a ticket good for that one event and nothing else, and says so once', () => {
  award();
  expect(
    play(`select tk.value||'|'||tk.redemption_mode||'|'||tk.status||'|'||b.entry_prize||'+'||b.entry_bounty||'+'||b.entry_fee||'|'||t.name
            from tournament_tickets tk join tournament_ticket_entry_targets b on b.ticket_id=tk.id and b.holder_id=tk.holder_id
             and b.club_id=tk.club_id and b.issued_by=tk.issued_by and b.value=tk.value
            join tournaments t on t.id=b.tournament_id where tk.holder_id=${uid('ann')}`)
  ).toBe('25|wallet_chips|issued|10.0+12.5+2.5|25 Chip Mystery Bounty (NLH)');
  expect(
    play(`select title||'|'||message||'|'||(link=action_url)||'|'||(link='/hub/club-arena/tournaments/'||${uid('event')})
                 from notifications where user_id=${uid('ann')}`)
  ).toBe(
    "You Won A Seat In Tonight's Mystery Bounty|The Best First-Timer Finish In The Midday Free Buy Was Yours. Your Seat In The 25 Chip Mystery Bounty At 9:00 PM CT Is Paid For. Tap To Register.|true|true"
  );
  // The ticket's own generic notice uses this id, and does nothing when it exists.
  expect(
    play(
      `select count(*) from notifications n join tournament_tickets tk on n.id=smarter_private.notification_producer_id('ticket-received', tk.id::text)`
    )
  ).toBe('2');
  expect(
    play(
      `select sum(amount)||'|'||count(*)||'|'||min(balance_after) from union_wallet_transactions where direction='debit'`
    )
  ).toBe('50|2|49950.00');
  expect(
    play(
      `select count(*) from chip_transactions where transaction_type='tournament_ticket_issue' and metadata->>'play_through_subject'='true'`
    )
  ).toBe('2');
});

it('is paid once, and a player wins one once ever', () => {
  award();
  for (const at of [EVENING, '2026-12-29 02:40+00', '2026-12-29 03:40+00'])
    expect(award(at)).toBe(0);
  expect(promo()).toBe(49_950);
  // The next day the same four finish in the same order.
  play(`insert into tournaments values
      (${uid('event2')},'25 Chip Mystery Bounty (NLH)',${uid('midway')},'REGISTERING','2026-12-30 03:00+00',true,false,10000),
      (${uid('midday2')},'Midday Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-29 18:30+00',false,true,0);
    insert into tournament_players select ${uid('midday2')}, user_id, position, club_id from tournament_players where tournament_id=${uid('midday')};`);
  expect(award('2026-12-30 01:40+00')).toBe(1);
  expect(won()).toContain('cat Midday Free Buy (NLH) 10');
});

it('two runs at the same moment award each seat once', async () => {
  const run = (sql: string) =>
    new Promise<string>((done, fail) => {
      const p = spawn(
        `${PG_BIN}/psql`,
        [
          ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
          ...['-U', 'postgres', '-d', 'postgres', '-c', sql],
        ],
        { env }
      );
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => (code === 0 ? done(out.trim()) : fail(new Error(err))));
    });
  const call = `select smarter_private.award_mystery_bounty_seats('${EVENING}')`;
  // The first holds its transaction open after awarding, so the others really overlap it.
  const first = run(`begin; ${call}; select pg_sleep(1); commit;`);
  await new Promise((r) => setTimeout(r, 300));
  const rest = await Promise.all([run(call), run(call), run(call)]);
  expect((await first).split('\n')[0]).toBe('2');
  expect(rest).toEqual(['0', '0', '0']);
  expect(promo()).toBe(49_950);
  expect(
    play(
      `select (select count(*) from tournament_tickets)||'|'||(select count(*) from notifications)||'|'||(select count(*) from union_wallet_transactions)`
    )
  ).toBe('2|2|2');
});

it('pays the price the event has, and never a third seat in one night', () => {
  play(`update price set price=40; insert into tournaments values
      (${uid('extra')},'Extra Free Buy (NLH)',${uid('midway')},'COMPLETED','2026-12-28 20:30+00',false,true,0);
    insert into tournament_players select ${uid('extra')}, user_id, position, club_id from tournament_players where tournament_id=${uid('midday')};`);
  expect(award()).toBe(2);
  expect(award('2026-12-29 02:40+00')).toBe(0);
  expect(promo()).toBe(49_920);
});

it('sends the winner his own notice and nobody a promotional message', () => {
  award();
  expect(play(`select count(*)||'|'||min(type)||'|'||max(type) from notifications`)).toBe(
    '2|ticket_received|ticket_received'
  );
  expect(SEATS).not.toMatch(/fn_promo_message|low_chip_notices|push_outbox/);
});

it('a Horse wins it on the same terms', () => {
  play(`update tournament_players set position=1 where user_id=${uid('horseone')}`);
  award();
  expect(won()).toBe('horseone Midday Free Buy (NLH) 1, ann Afternoon Free Buy (NLH) 8');
});

it("a second account on a winner's device does not win another", () => {
  play(`insert into anti_cheat_device_sightings values(${uid('ann')},'d1'),(${uid('bob')},'d1')`);
  award();
  expect(won()).toBe('ann Midday Free Buy (NLH) 8, cat Afternoon Free Buy (NLH) 10');
});

it('waits for a Free Buy that is still running and gives its seat at the next hour', () => {
  play(`update tournaments set status='RUNNING' where id=${uid('afternoon')}`);
  expect(award('2026-12-28 21:40+00')).toBe(1); // 3:40 PM
  expect(award()).toBe(0);
  play(
    `update tournaments set status='COMPLETED' where id=${uid('afternoon')}; update tournaments set status='RUNNING' where id=${uid('event')}`
  );
  expect(award('2026-12-29 03:40+00')).toBe(1); // the event is under way and still takes entries
});

it('gives nothing outside its hours, without an open event, frozen, or below the reserve', () => {
  for (const at of [
    '2026-12-28 20:40+00',
    '2026-12-28 22:40+00',
    '2026-12-29 00:40+00',
    '2026-12-29 04:40+00',
  ])
    expect(award(at)).toBe(0);
  play(`update frozen set yes=true`);
  expect(award()).toBe(0);
  play(
    `update frozen set yes=false; update tournaments set status='CANCELLED' where id=${uid('event')}`
  );
  expect(award()).toBe(0);
  play(
    `update tournaments set status='REGISTERING' where id=${uid('event')}; update union_wallets set promo_wallet=5024.99`
  );
  expect(() => award()).toThrow(/cannot fund a Mystery Bounty seat/);
  // Refused whole: no wallet, ticket or winner is left behind.
  expect(promo()).toBe(5024.99);
  expect(
    play(
      `select (select count(*) from tournament_tickets)+(select count(*) from smarter_private.mystery_bounty_seats_won)+(select count(*) from notifications)`
    )
  ).toBe('0');
});

it('a promo ticket carries its play-through, under the name the entry looks for', () => {
  award();
  play(`insert into club_invite_promo_offers values(${uid('ad')},'ticket35',${uid('midway')});
    insert into tournament_tickets(id,club_id,holder_id,value) values(${uid('ad')},${uid('kings')},${uid('cat')},35),(${uid('sent')},${uid('kings')},${uid('cat')},20);
    update tournament_tickets set status='redeemed'`);
  expect(
    play(
      `select string_agg(p.username||' '||g.amount||' '||split_part(g.source_ref,':',1), ', ' order by p.username, g.amount) from grants g join profiles p on p.id=g.user_id`
    )
  ).toBe(
    'ann 25 promo_ticket_redeem, bob 25 promo_ticket_redeem, cat 35 union_promo_ticket_redeem'
  );
  const entry = SEATS.slice(ENTRY_PATCH);
  expect(entry).toContain("g.source_ref = 'promo_ticket_redeem:'||v_tk.id::text");
  expect(entry.match(/v_issue\.id IS NOT NULL OR v_seat_won/g)).toHaveLength(2);
});

it('is scheduled in every hour that can be its own, and no browser can call it', () => {
  expect(play('select jobname, schedule from cron.job')).toBe(
    'mystery-bounty-first-timer-seat|40 0-3,20,21 * * *'
  );
  for (const role of ['anon', 'authenticated'])
    expect(
      play(`select has_function_privilege('${role}','smarter_private.award_mystery_bounty_seats(timestamptz)','execute')
      or has_table_privilege('${role}','smarter_private.mystery_bounty_seats_won','select')`)
    ).toBe('f');
});

it('the events it asks for are found by an index, not by reading every tournament (2027-01-01)', () => {
  // The first live run read a million tournaments and was cancelled at 15 seconds, with no seat given.
  const body = play(
    `select prosrc from pg_proc where oid = 'smarter_private.mystery_bounty_events(timestamptz)'::regprocedure`
  ).replace('p_before', 'now()');
  const plan = () =>
    play(`insert into tournaments select gen_random_uuid(), 'Sit And Go', null, 'COMPLETED', now() - n * interval '1 minute', false, false, 0
            from generate_series(1, 20000) n;
          analyze tournaments;
          explain ${body}`);
  expect(plan()).toContain('Seq Scan on tournaments');
  play(
    readFileSync(
      'supabase/migrations/20270102041331_the_seat_drawing_finds_its_events_by_index.sql',
      'utf8'
    )
  );
  expect(plan()).toContain('idx_tournaments_guaranteed_mystery_bounty');
  expect(plan()).not.toContain('Seq Scan');
});

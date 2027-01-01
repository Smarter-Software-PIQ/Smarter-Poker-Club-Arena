import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postgresBin } from '../helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * CHIPS INSIDE A MESSENGER CHAT, IN EVERY CLUB (2027-01-01), on real isolated PostgreSQL over
 * production's own money doors and the triggers that guard the rows they write
 * (tests/fixtures/messenger-chips-db). The chat calls these doors and no others.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const fixture = (dir: string, names: string[]) =>
  names.map((name) => read(`tests/fixtures/${dir}/${name}.sql`)).join('\n');
const MIGRATION = read(
  'supabase/migrations/20270101163320_messenger_chips_name_the_clubs_a_sender_may_use.sql'
);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, CO_OWNER, ADMIN, AGENT, PLAYER, OTHER, STRANGER] = [1, 2, 3, 4, 5, 6, 7].map(id);
const KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const [ALONE, SIBLING, CLOSED] = [21, 22, 23].map(id);

const bin = postgresBin();
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
let scratch = '';
let socket = '';
let started = false;

const command = (db: string, cmd: string, args: string[]) => {
  const drop = asRoot && cmd !== 'psql';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: db,
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  return {
    file: drop ? 'runuser' : `${bin}/${cmd}`,
    args: drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
    options: { cwd: scratch, env, encoding: 'utf8' as const },
  };
};
const run = (db: string, cmd: string, args: string[], input?: string) => {
  const c = command(db, cmd, args);
  return execFileSync(c.file, c.args, { ...c.options, input, stdio: ['pipe', 'pipe', 'pipe'] });
};
const ONE = ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'];
const on = (name: string) => ({
  sql: (text: string) => run(name, 'psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text),
  one: (text: string) => run(name, 'psql', ONE, text).trim(),
  /** The same as `one` without waiting, so two calls overlap. */
  start: (text: string) =>
    new Promise<string>((done, fail) => {
      const c = command(name, 'psql', ONE);
      const child = execFile(c.file, c.args, c.options, (error, out) =>
        error ? fail(error) : done(out.trim())
      );
      child.stdin?.end(text);
    }),
});
type Db = ReturnType<typeof on>;
type Answer = Record<string, unknown> & { success?: boolean; error?: string };

/** The statements a signed-in browser sends: its own session, its own role. */
const signedIn = (user: string, call: string, session = user) => `
  DO $c$ BEGIN PERFORM set_config('request.jwt.claims',
    '{"sub":"${user}","role":"authenticated","session_id":"${session}"}', false); END $c$;
  SET ROLE authenticated;
  SELECT ${call};`;
const q = (value: unknown) =>
  value === null ? 'NULL' : typeof value === 'number' ? String(value) : `'${value}'`;
const door = (name: string, args: Record<string, unknown>) =>
  `public.${name}(${Object.entries(args)
    .map(([key, value]) => `${key} => ${q(value)}`)
    .join(', ')})`;
const answer = (text: string) => JSON.parse(text) as Answer;
const refusal = (act: () => unknown): string => {
  try {
    act();
  } catch (error) {
    return /ERROR:\s+(.*)/.exec(String((error as { stderr?: string }).stderr ?? error))?.[1] ?? '';
  }
  throw new Error('the door did not refuse');
};

let nextOp = 1000;
const op = () => id((nextOp += 1));
const DOORS = {
  club_bank: 'fn_club_bank_send',
  agent_wallet: 'fn_agent_wallet_send',
  player_wallet: 'fn_cashier_player_wallet_send',
};
const sendCall = (
  club: string,
  to: string,
  amount: number,
  from: keyof typeof DOORS,
  into = 'player_wallet',
  key = op()
) =>
  door(DOORS[from], {
    p_club_id: club,
    p_to_user_id: to,
    p_amount: amount,
    p_destination: into,
    p_reason: 'Club Messenger',
    p_op_id: key,
  });
const claimCall = (
  club: string,
  from: string,
  amount: number,
  over: Record<string, unknown> = {}
) =>
  door('fn_club_wallet_claim_back', {
    p_club_id: club,
    p_from_user_id: from,
    p_amount: amount,
    p_source: 'player_wallet',
    p_destination: 'club_bank',
    p_reason: 'Club Messenger',
    p_op_id: op(),
    p_transaction_id: null,
    ...over,
  });
const ask = (db: Db, user: string, call: string) => answer(db.one(signedIn(user, call)));
const clubs = (db: Db, user: string, peer: string) =>
  (
    JSON.parse(db.one(signedIn(user, `public.fn_messenger_chip_clubs('${peer}')`))) as Array<{
      club_id: string;
      role: string;
      name: string;
    }>
  ).map((club) => [club.name, club.role]);

/** Every chip there is, to the cent, and every chip of one club. */
const chips = (db: Db, club?: string) => {
  const where = club ? `WHERE club_id = '${club}'` : '';
  return db.one(`SELECT
      (SELECT COALESCE(sum(chip_treasury + COALESCE(promo_balance,0)),0) FROM public.clubs ${club ? `WHERE id = '${club}'` : ''})
    + (SELECT COALESCE(sum(chip_balance),0) FROM public.club_members ${where})
    + (SELECT COALESCE(sum(agent_wallet_balance + promo_wallet_balance),0) FROM public.agents ${where})`);
};
const wallet = (db: Db, club: string, user: string) =>
  db.one(
    `SELECT chip_balance FROM public.club_members WHERE club_id='${club}' AND user_id='${user}'`
  );
const float = (db: Db, club: string, user: string) =>
  db.one(
    `SELECT agent_wallet_balance FROM public.agents WHERE club_id='${club}' AND user_id='${user}'`
  );
const bank = (db: Db, club: string) =>
  db.one(`SELECT chip_treasury FROM public.clubs WHERE id='${club}'`);
const moves = (db: Db) =>
  db.one(
    'SELECT (SELECT count(*) FROM public.chip_transactions) || $$|$$ || (SELECT count(*) FROM public.chip_ledger)'
  );
/** Each wallet moved by exactly what the journal says went in and out of it. */
const journalNet = (db: Db, type: string, entity: string, club: string) =>
  db.one(`SELECT COALESCE(sum(CASE WHEN to_type='${type}' AND to_entity_id='${entity}' THEN amount ELSE 0 END)
    - sum(CASE WHEN from_type='${type}' AND from_entity_id='${entity}' THEN amount ELSE 0 END),0)
    FROM public.chip_ledger WHERE club_id='${club}'`);

const people = [OWNER, CO_OWNER, ADMIN, AGENT, PLAYER, OTHER, STRANGER];
const club = (clubId: string, name: string, union: string | null) => `
  INSERT INTO public.clubs(id, name, slug, owner_id, is_union, is_platform, asset, chip_treasury, promo_balance, union_id, lifecycle_status, status, settlement_locked)
    VALUES ('${clubId}','${name}','${name.toLowerCase().replace(/ /g, '-')}','${OWNER}',false,false,'chips',500,0,${q(union)},'active','active',false);
  INSERT INTO public.club_members(club_id, user_id, role, status, is_active, membership_lifecycle_status, chip_balance, agent_id) VALUES
    ('${clubId}','${OWNER}','owner','active',true,'active',50,NULL),
    ('${clubId}','${CO_OWNER}','co_owner','active',true,'active',20,NULL),
    ('${clubId}','${ADMIN}','admin','active',true,'active',0,NULL),
    ('${clubId}','${AGENT}','agent','active',true,'active',10,NULL),
    ('${clubId}','${PLAYER}','player','approved',true,'active',5,'${AGENT}'),
    ('${clubId}','${OTHER}','player','active',true,'active',5,NULL);
  INSERT INTO public.agents(id, club_id, user_id, role, status, agent_wallet_balance, promo_wallet_balance, credit_limit, credit_used, is_prepaid) VALUES
    (gen_random_uuid(),'${clubId}','${AGENT}','agent','active',40,0,0,0,true);`;
const retire = `SELECT set_config('app.club_retirement_maintenance','on',false);
  UPDATE public.clubs SET lifecycle_status='retired' WHERE id='${CLOSED}';
  SELECT set_config('app.club_retirement_maintenance','',false);`;

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the messenger chips proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'messenger-chips-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  run('postgres', 'initdb', ['-D', data, '-A', 'trust']);
  showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
    run('postgres', 'pg_ctl', [
      '-D',
      data,
      '-l',
      resolve(scratch, 'postgres.log'),
      '-o',
      `${scratchPostgresListenOptions(socket)} -c fsync=off`,
      '-w',
      'start',
    ])
  );
  started = true;
  on('postgres').sql('CREATE DATABASE chat');
  const db = on('chat');
  db.sql(fixture('union-crossing-db', ['before', 'schema']));
  // Owned by postgres, as in production: a guard of the freeze asks.
  db.sql(`SET SESSION AUTHORIZATION postgres; SET check_function_bodies = off;
    ${fixture('messenger-chips-db', ['before', 'functions'])}
    GRANT USAGE ON SCHEMA public, auth, smarter_private TO authenticated, anon;`);
  db.sql(`SET SESSION AUTHORIZATION postgres;\n${MIGRATION}`);
  db.sql(`INSERT INTO public.profiles(id, username, is_horse, status) VALUES
      ${people.map((who, i) => `('${who}','p${i}',false,'active')`).join(',')};
    INSERT INTO auth.sessions(id) VALUES ${people.map((who) => `('${who}')`).join(',')};
    ${club(KINGS, 'KINGS CLUB', id(11))}${club(ALONE, 'Alone', null)}${club(SIBLING, 'Sibling', id(11))}${club(CLOSED, 'Closed', null)}
    ${fixture('messenger-chips-db', ['triggers'])}
    ${retire}`);
}, 120_000);

afterAll(() => {
  if (started)
    run('postgres', 'pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop']);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
});

let made = 0;
/** One case, one database, so no case leans on another. */
const world = () => {
  const name = `case_${(made += 1)}`;
  on('postgres').sql(`CREATE DATABASE ${name} TEMPLATE chat`);
  return on(name);
};
const suspend = (db: Db, who: string, clubId = ALONE) =>
  db.sql(
    `UPDATE public.club_members SET status='suspended' WHERE club_id='${clubId}' AND user_id='${who}'`
  );
const depart = (db: Db, who: string, clubId = ALONE) =>
  db.sql(`SELECT set_config('app.club_membership_lifecycle_write','depart',false);
    UPDATE public.club_members SET status='suspended', is_active=false, membership_lifecycle_status='departed'
     WHERE club_id='${clubId}' AND user_id='${who}'`);
const freeze = (db: Db) =>
  db.sql(`INSERT INTO public.engine_maintenance_break(phase, enforce_freeze, announced_at, break_started_at, break_ends_at)
    VALUES ('counting_down', true, now() - interval '2 minutes', now(), now() + interval '5 minutes')`);

describe('which clubs the chat offers', () => {
  it('offers each open club the sender may send in and the other person is in, union or not', () => {
    const db = world();
    const all = (role: string) => [
      ['Alone', role],
      ['KINGS CLUB', role],
      ['Sibling', role],
    ];
    expect(clubs(db, OWNER, PLAYER)).toEqual(all('owner'));
    expect(clubs(db, CO_OWNER, PLAYER)).toEqual(all('co_owner'));
    expect(clubs(db, ADMIN, PLAYER)).toEqual(all('admin'));
    expect(clubs(db, AGENT, PLAYER)).toEqual(all('agent'));
  });

  it('offers nothing to a player, a stranger, an agent for somebody else, or about oneself', () => {
    const db = world();
    expect(clubs(db, PLAYER, OTHER)).toEqual([]);
    expect(clubs(db, PLAYER, OWNER)).toEqual([]);
    expect(clubs(db, STRANGER, PLAYER)).toEqual([]);
    expect(clubs(db, OWNER, STRANGER)).toEqual([]);
    expect(clubs(db, AGENT, OTHER)).toEqual([]);
    expect(clubs(db, OWNER, OWNER)).toEqual([]);
  });

  it('drops a club when either person is suspended or gone, and when the agent is switched off', () => {
    const db = world();
    suspend(db, PLAYER);
    depart(db, PLAYER, SIBLING);
    expect(clubs(db, OWNER, PLAYER)).toEqual([['KINGS CLUB', 'owner']]);
    suspend(db, CO_OWNER, KINGS);
    expect(clubs(db, CO_OWNER, PLAYER)).toEqual([]);
    db.sql(`UPDATE public.agents SET status='suspended' WHERE club_id='${KINGS}'`);
    expect(clubs(db, AGENT, PLAYER)).toEqual([]);
  });

  it('names a club exactly when that person’s record opens there for this viewer', () => {
    const db = world();
    suspend(db, CO_OWNER, SIBLING);
    suspend(db, PLAYER, SIBLING);
    const open = [KINGS, ALONE, SIBLING];
    for (const viewer of people)
      for (const peer of people.filter((one) => one !== viewer)) {
        const access = db.one(
          signedIn(
            viewer,
            `string_agg(public.ca_club_roster_access(c::uuid, '${peer}'), ',' ORDER BY n)
             FROM unnest(ARRAY['${open.join("','")}']) WITH ORDINALITY x(c, n)`
          )
        );
        const named = JSON.parse(
          db.one(signedIn(viewer, `public.fn_messenger_chip_clubs('${peer}')`))
        ) as Array<{ club_id: string }>;
        const records = open.filter((_, i) => /staff|downline/.test(access.split(',')[i]));
        expect(named.map((one) => one.club_id).sort(), `${viewer} about ${peer}`).toEqual(
          records.sort()
        );
      }
  }, 60_000);

  it('answers nobody who is signed out', () => {
    const db = world();
    const call = `public.fn_messenger_chip_clubs('${PLAYER}')`;
    expect(refusal(() => db.one(signedIn(OWNER, call, id(99))))).toContain('SESSION_REVOKED');
    expect(refusal(() => db.one(`SET ROLE anon; SELECT ${call}`))).toContain('permission denied');
  });
});

describe.each([
  ['KINGS CLUB', KINGS],
  ['a club on its own', ALONE],
])('sending and taking back in %s', (_name, clubId) => {
  it('moves chips from the bank and back, to the cent, and leaves every other club alone', () => {
    const db = world();
    const [all, here] = [chips(db), chips(db, clubId)];
    const elsewhere = [KINGS, ALONE, SIBLING, CLOSED].filter((other) => other !== clubId);
    const others = elsewhere.map((other) => chips(db, other));
    expect(ask(db, OWNER, sendCall(clubId, PLAYER, 12.34, 'club_bank'))).toMatchObject({
      success: true,
      amount: 12.34,
      destination: 'player_wallet',
    });
    expect([wallet(db, clubId, PLAYER), bank(db, clubId)]).toEqual(['17.34', '487.66']);
    expect(chips(db)).toBe(all);
    expect(ask(db, OWNER, claimCall(clubId, PLAYER, 12.34))).toMatchObject({
      success: true,
      returned_amount: 12.34,
      credit_repaid: 0,
    });
    expect(Number(wallet(db, clubId, PLAYER))).toBe(5);
    expect(Number(bank(db, clubId))).toBe(500);
    expect([chips(db), chips(db, clubId)]).toEqual([all, here]);
    expect(elsewhere.map((other) => chips(db, other))).toEqual(others);
    expect(Number(journalNet(db, 'player_wallet', PLAYER, clubId))).toBe(0);
    expect(Number(journalNet(db, 'club_treasury', clubId, clubId))).toBe(0);
    expect(moves(db)).toBe('2|2');
  });

  it('an agent pays his own player from his own wallet and takes back that send only', () => {
    const db = world();
    const all = chips(db);
    const sent = ask(db, AGENT, sendCall(clubId, PLAYER, 7.5, 'agent_wallet'));
    expect(sent.success).toBe(true);
    expect([wallet(db, clubId, PLAYER), float(db, clubId, AGENT)].map(Number)).toEqual([
      12.5, 32.5,
    ]);
    const undo = (over: Record<string, unknown> = {}) =>
      claimCall(clubId, PLAYER, 7.5, {
        p_destination: 'agent_wallet',
        p_transaction_id: sent.transaction_id,
        ...over,
      });
    // At will, from the bank, somebody else's player, more than was sent, as somebody else: no.
    expect(ask(db, AGENT, undo({ p_transaction_id: null })).error).toBe(
      'Choose One Of Your Recent Sends'
    );
    expect(ask(db, AGENT, undo({ p_amount: 7.51 })).error).toBe(
      'That Amount Is No Longer Claimable'
    );
    expect(ask(db, OWNER, undo()).error).toMatch(/Your Own Recent Send/);
    expect(ask(db, AGENT, sendCall(clubId, PLAYER, 1, 'club_bank')).error).toMatch(/Only An Owner/);
    expect(ask(db, AGENT, sendCall(clubId, OTHER, 1, 'agent_wallet')).error).toBe(
      'That Member Is Not In Your Downline'
    );
    expect(ask(db, AGENT, undo()).success).toBe(true);
    // The same send is never taken back twice, even under a new key.
    expect(ask(db, AGENT, undo()).success).toBe(false);
    expect([wallet(db, clubId, PLAYER), float(db, clubId, AGENT)].map(Number)).toEqual([5, 40]);
    expect(chips(db)).toBe(all);
  });

  it('a send cannot be taken back from another club', () => {
    const db = world();
    const other = clubId === KINGS ? ALONE : KINGS;
    const sent = ask(db, AGENT, sendCall(clubId, PLAYER, 3, 'agent_wallet'));
    const before = [chips(db, clubId), chips(db, other), moves(db)];
    expect(
      ask(
        db,
        AGENT,
        claimCall(other, PLAYER, 3, {
          p_destination: 'agent_wallet',
          p_transaction_id: sent.transaction_id,
        })
      ).error
    ).toMatch(/Your Own Recent Send/);
    expect([chips(db, clubId), chips(db, other), moves(db)]).toEqual(before);
  });

  it('the same request twice moves the chips once', () => {
    const db = world();
    const key = op();
    const send = sendCall(clubId, PLAYER, 9, 'club_bank', 'player_wallet', key);
    const first = ask(db, OWNER, send);
    const again = ask(db, OWNER, send);
    expect(again).toMatchObject({ replayed: true, transaction_id: first.transaction_id });
    expect(Number(wallet(db, clubId, PLAYER))).toBe(14);
    // The key belongs to that person, club, amount and receiver.
    for (const [who, call] of [
      [CO_OWNER, send],
      [OWNER, sendCall(clubId, PLAYER, 8, 'club_bank', 'player_wallet', key)],
      [OWNER, sendCall(SIBLING, PLAYER, 9, 'club_bank', 'player_wallet', key)],
    ] as const)
      expect(ask(db, who, call).error).toBe(
        'That Retry Key Belongs To A Different Cashier Request'
      );
    const claim = claimCall(clubId, PLAYER, 9);
    expect(ask(db, OWNER, claim).success).toBe(true);
    expect(ask(db, OWNER, claim).replayed).toBe(true);
    expect(Number(wallet(db, clubId, PLAYER))).toBe(5);
    expect(moves(db)).toBe('2|2');
  });

  it('two claims at once never take more than is there', async () => {
    const db = world();
    const all = chips(db);
    const same = claimCall(clubId, PLAYER, 5);
    const both = async (calls: Array<[string, string]>) =>
      (await Promise.all(calls.map(([who, call]) => db.start(signedIn(who, call)))))
        .map((text) => answer(text).success === true)
        .sort();
    // One request sent twice at once is one claim, answered twice.
    expect(
      await both([
        [OWNER, same],
        [OWNER, same],
      ])
    ).toEqual([true, true]);
    expect([wallet(db, clubId, PLAYER), moves(db)]).toEqual(['0.00', '1|1']);
    // Two people claiming the same five chips: one gets them.
    db.one(signedIn(OWNER, sendCall(clubId, PLAYER, 5, 'club_bank')));
    expect(
      await both([
        [OWNER, claimCall(clubId, PLAYER, 5)],
        [CO_OWNER, claimCall(clubId, PLAYER, 5)],
      ])
    ).toEqual([false, true]);
    expect([wallet(db, clubId, PLAYER), moves(db)]).toEqual(['0.00', '3|3']);
    expect(chips(db)).toBe(all);
  });
});

describe('what the server refuses, in a sentence, with nothing moved', () => {
  const refused = (
    prepare: (db: Db) => void,
    who: string,
    call: () => string,
    words: RegExp,
    thrown = false
  ) => {
    const db = world();
    prepare(db);
    const before = [chips(db), moves(db)];
    const text = thrown
      ? refusal(() => db.one(signedIn(who, call())))
      : String(ask(db, who, call()).error);
    expect(text).toMatch(words);
    expect([chips(db), moves(db)]).toEqual(before);
  };
  const toPlayer = (from: keyof typeof DOORS) => () => sendCall(ALONE, PLAYER, 1, from);
  const fromPlayer = () => claimCall(ALONE, PLAYER, 1);

  it.each([
    ['a suspended member', suspend],
    ['a former member', depart],
  ])('a send to %s', (_who, leave) => {
    for (const [who, from] of [
      [OWNER, 'club_bank'],
      [OWNER, 'player_wallet'],
      [AGENT, 'agent_wallet'],
    ] as const)
      refused(
        (db) => leave(db, PLAYER),
        who,
        toPlayer(from),
        /Not An Active Member|Not In Your Downline/
      );
  });

  it('a claim by staff from a suspended member, and by anybody from a former one', () => {
    refused(
      (db) => suspend(db, PLAYER),
      CO_OWNER,
      fromPlayer,
      /^That Person Is Not An Active Member$/
    );
    refused(
      (db) => depart(db, PLAYER),
      CO_OWNER,
      fromPlayer,
      /^That Person Is Not An Active Member$/
    );
    refused((db) => depart(db, PLAYER), OWNER, fromPlayer, /^MEMBERSHIP_DEPARTED/, true);
  });

  it('a suspended sender', () => {
    for (const who of [CO_OWNER, AGENT])
      refused(
        (db) => suspend(db, who),
        who,
        toPlayer('agent_wallet'),
        /^Your Cashier Authority Is No Longer Active$/
      );
    refused(
      (db) => suspend(db, CO_OWNER),
      CO_OWNER,
      fromPlayer,
      /^Your Claim Authority Is Not Active$/
    );
  });

  it('somebody outside the club, and a player', () => {
    for (const who of [STRANGER, OTHER]) {
      refused(() => {}, who, toPlayer('club_bank'), /Only An Owner, Co Owner Or Admin/);
      refused(() => {}, who, toPlayer('agent_wallet'), /Authority Is No Longer Active/);
      refused(() => {}, who, toPlayer('player_wallet'), /Authority Is No Longer Active/);
      refused(() => {}, who, fromPlayer, /^Your Claim Authority Is Not Active$/);
    }
    refused(
      () => {},
      OWNER,
      () => sendCall(ALONE, STRANGER, 1, 'club_bank'),
      /Not An Active Member/
    );
    refused(
      () => {},
      OWNER,
      () => claimCall(ALONE, STRANGER, 1),
      /Not An Active Member/
    );
  });

  it('a retired club', () => {
    for (const from of ['club_bank', 'agent_wallet', 'player_wallet'] as const)
      refused(
        () => {},
        from === 'agent_wallet' ? AGENT : OWNER,
        () => sendCall(CLOSED, PLAYER, 1, from),
        /^CLUB_RETIRED: /,
        true
      );
    refused(
      () => {},
      OWNER,
      () => claimCall(CLOSED, PLAYER, 1),
      /^CLUB_RETIRED: /,
      true
    );
  });

  it('a frozen platform, and the same request goes through once it ends', () => {
    for (const from of ['club_bank', 'agent_wallet', 'player_wallet'] as const)
      refused(
        freeze,
        from === 'agent_wallet' ? AGENT : OWNER,
        toPlayer(from),
        /^PLATFORM_FROZEN: /,
        true
      );
    refused(freeze, OWNER, fromPlayer, /^PLATFORM_FROZEN: /, true);
    const db = world();
    const call = sendCall(ALONE, PLAYER, 1, 'club_bank');
    freeze(db);
    refusal(() => db.one(signedIn(OWNER, call)));
    db.sql('DELETE FROM public.engine_maintenance_break');
    expect(ask(db, OWNER, call)).toMatchObject({ success: true, replayed: false });
  });

  it('more than the wallet holds', () => {
    refused(
      () => {},
      OWNER,
      () => claimCall(ALONE, PLAYER, 5.01),
      /^Insufficient Chips/
    );
    refused(
      () => {},
      OWNER,
      () => sendCall(ALONE, PLAYER, 500.01, 'club_bank'),
      /^Insufficient Club Bank/
    );
  });
});

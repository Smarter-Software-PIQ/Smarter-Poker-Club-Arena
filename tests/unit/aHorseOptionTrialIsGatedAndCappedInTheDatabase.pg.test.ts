import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * THE HORSE OPTION TRIAL IS GATED, CAPPED AND CATCHES HARM IN THE DATABASE (2026-12-03; a harm check since 2026-12-25,
 * migration *_horse_option_trial_catches_harm.sql, engine side server/src/engine/HorseOptionTrial.ts).
 * Installed on a scratch PostgreSQL with the switch's own objects stubbed:
 *  - it ships dark: no row, the effective call answers no trial;
 *  - only the PLO-OWNER lead admits a trial, from the option's whole authority file; the question is hashed over every
 *    term; the set call takes no number; an off option needs its safety bars PASS, an on option its off state stated;
 *  - the caps: 1..2000 bp and 1..21 days, 5000 and 42 only when the admission approves it; ONE running trial; the switch
 *    row in the state the trial flips; only on builds that read harm trials; terms never change, a row is never deleted;
 *  - one receipt per hand, and only for a changed decision;
 *  - the stops need no agent: S1 harm (both grounds, both sides for a turn_off trial), S2 split, S3 chips, S4 expiry,
 *    S5 trips, S6 planned sample, S7 switch changed, S8 the harm check failing; an option worth nothing is stopped in 5% of trials or fewer, on the
 *    installed function itself;
 *  - a good-looking result never stops, passes or is named: a trial claims no gain.
 */
const TRIAL_MIGS = readdirSync(resolve(__dirname, '../../supabase/migrations'))
  .filter(
    (f) =>
      f.endsWith('_horse_option_trial_instrument_ships_dark.sql') ||
      f.endsWith('_horse_option_trial_admission_accepts_side_scoped_declared_ch.sql') ||
      f.endsWith('_horse_option_trial_catches_harm.sql')
  )
  .sort();
const LEAD = 'PLO-OWNER lead-26 (Claude session_test)';
const OPT = 'omahaOpenerFacingThreeBetRealisedPrice';
const LIVE = 'omahaCardImpact';
const SHA40 = 'c'.repeat(40);

const STUB = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE TABLE public.ca_horse_style_switch (option text PRIMARY KEY, state text NOT NULL, updated_by text, updated_at timestamptz, note text);
CREATE FUNCTION public.fn_ca_horse_option_switch_states(p_option text) RETURNS text[] LANGUAGE sql AS $$
  SELECT CASE p_option
    WHEN '${OPT}' THEN ARRAY['off','shadow','on_shadow','on']
    WHEN '${LIVE}' THEN ARRAY['off','shadow','on_shadow','on']
    WHEN 'omahaMathCore' THEN ARRAY['off','shadow','on']
    WHEN 'heldOffOnly' THEN ARRAY['off']
    ELSE NULL END $$;
CREATE TABLE public.horse_brain_flush_receipts (worker_id uuid, source_release text, accepted_at timestamptz, collected_at timestamptz NOT NULL DEFAULT now(), fires jsonb);
-- production's own index on it (horse_brain_flush_receipts_expiry); accepted_at has none there and none here
CREATE INDEX horse_brain_flush_receipts_expiry ON public.horse_brain_flush_receipts (collected_at, worker_id);
INSERT INTO public.ca_horse_style_switch VALUES ('${OPT}', 'off', 'x', now(), null), ('${LIVE}', 'on', 'x', now(), null), ('omahaMathCore', 'off', 'x', now(), null);
`;

type Terms = Record<string, string | undefined>;
const PASS = 'PASS recorded';
/** The terms of a turn_on trial at the plain caps, and of a turn_off trial at the approved ones. */
const TERMS: Record<'turn_on' | 'turn_off', Terms> = {
  turn_on: {
    Question:
      'Does turning the option on cost the Horses chips from the first decision it changes to the end of the hand?',
    Direction: 'turn_on',
    Streets: 'turn, river',
    Share: '2000',
    Days: '21',
    'Harm line': '2.80',
    'Cost cap': '10000',
    'Can see':
      'at 9 hands with a person a day almost nothing against people; 5 bb of harm among Horses in about two weeks',
    'Person sample': '200',
    'Horse sample': '400',
    'False stops': '3.6% of simulated trials of an option worth nothing, the whole rule together',
    'Declared changes': 'call>fold, call>raise',
    Exposure: 'about 9 treated hands with a person a day, 14 chips a day at 1 bb of harm each',
    Rollback: "fn_ca_horse_option_trial_stop(trial_id, 'why', 'who'), about 30 seconds",
    ...Object.fromEntries(['E1', 'E1b', 'E2', 'E3', 'E4', 'E5', 'E6'].map((k) => [k, PASS])),
  },
  turn_off: {},
};
TERMS.turn_off = {
  ...Object.fromEntries(Object.entries(TERMS.turn_on).filter(([k]) => !/^E\d/.test(k))),
  Direction: 'turn_off',
  Share: '5000',
  Days: '42',
  'Extended caps': 'APPROVED',
  'Off state':
    'without it a Horse keeps the check or bet the rest of the brain chose, which is what it did before the option existed',
};
const section = (terms: Terms) =>
  Object.entries(terms)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join('\n');
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
interface Ask {
  option?: string;
  game?: string;
  direction?: 'turn_on' | 'turn_off';
  terms?: Terms;
  status?: string;
  hash?: string;
  actor?: string;
}
const termsOf = (o: Ask): Terms => ({
  ...TERMS[o.direction ?? 'turn_on'],
  ...o.terms,
});
const doc = (o: Ask) => {
  const text = section(termsOf(o));
  const status =
    o.status ??
    `Evidence NOT MET. HARM TRIAL ADMITTED for ${o.game ?? 'plo5'} question ${o.hash ?? sha(text)}.`;
  return `# ${o.option ?? OPT}\n\n${status}\n\n## Harm trial admission\n\n${text}\n\n## Something else\n`;
};
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

let sql: (text: string) => string;
let one: (text: string) => string;
let fails: (text: string) => string;
let stop: () => void = () => {};

beforeAll(() => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the trial instrument law');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'horse-trial-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const server = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && server(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: root,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  one = (text: string) => run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  fails = (text: string) => {
    try {
      one(text);
    } catch (e) {
      return String((e as { stderr?: string }).stderr ?? e);
    }
    throw new Error(`expected a refusal: ${text}`);
  };
  run('initdb', ['-D', data, '-A', 'trust']);
  showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      resolve(scratch, 'postgres.log'),
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  stop = () => {
    try {
      run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } catch {
      /* already stopped */
    }
    rmSync(scratch, { recursive: true, force: true });
  };
  sql(STUB);
  for (const mig of TRIAL_MIGS) {
    sql(readFileSync(resolve(root, 'supabase/migrations', mig), 'utf8'));
  }
}, 120_000);
afterAll(() => stop());

const admit = (o: Ask = {}) => {
  const option = o.option ?? (o.direction === 'turn_off' ? LIVE : OPT);
  return `SELECT public.fn_ca_horse_option_trial_record_admission(${q(option)}, ${q(o.game ?? 'plo5')}, ${q(
    `docs/horse-option-authority.d/${option}.md`
  )}, ${q(doc({ ...o, option }))}, ${q(o.actor ?? LEAD)})`;
};
const set = (o: Ask = {}) =>
  `SELECT public.fn_ca_horse_option_trial_set(${q(
    o.option ?? (o.direction === 'turn_off' ? LIVE : OPT)
  )}, ${q(o.game ?? 'plo5')}, ${q(o.hash ?? sha(section(termsOf(o))))}, ${q(SHA40)}, ${q(
    o.actor ?? LEAD
  )}) ->> 'trial_id'`;
/** Admits and sets one trial; its id. */
const start = (o: Ask = {}) => {
  one(admit(o));
  return one(set(o));
};
const capable = () =>
  sql(
    `INSERT INTO public.horse_brain_flush_receipts (worker_id, source_release, accepted_at, fires) VALUES (gen_random_uuid(), 'rel1', now(), '[{"fires": 1, "feature": "option_trial_harm_capable_seen"}]');`
  );
const running = () =>
  one(
    `SELECT coalesce(string_agg(trial_id::text, ','), '') FROM public.ca_horse_option_trial WHERE status = 'running'`
  );
const effective = () => JSON.parse(one(`SELECT public.fn_ca_horse_option_trial_effective()::text`));
const stopAll = () =>
  sql(
    `SELECT public.fn_ca_horse_option_trial_stop(trial_id, 'test', 'anyone') FROM public.ca_horse_option_trial WHERE status = 'running';`
  );
/** The automatic check, now; what it recorded. */
const check = (id: string) => {
  sql(`UPDATE public.ca_horse_option_trial SET last_checked_at = NULL WHERE trial_id = '${id}';`);
  effective();
  return one(
    `SELECT status || ' ' || coalesce(stop_reason, '-') || coalesce(' ' || (last_check ->> 'ground') || ' ' || (last_check ->> 'harmful'), '') FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`
  );
};
/** n hands of one arm: `bb` big blinds each, plus or minus 10. */
const hands = (
  id: string,
  arm: 'on' | 'off',
  n: number,
  bb: number,
  ground: 'person' | 'horse' = 'person',
  bigBlind = 2
) =>
  sql(`INSERT INTO public.ca_horse_trial_receipts
         (hand_id, trial_id, option, arm, game, ground, action_ordinal, verdict_before, verdict_after, size_changed,
          applied, unread, from_node_chips, luck_free_chips, luck_removed, big_blind)
       SELECT gen_random_uuid(), '${id}', '${OPT}', '${arm}', 'plo5', '${ground}', g, 'call', 'fold', false,
              false, false, 0, (${bb} + CASE WHEN g % 2 = 0 THEN 10 ELSE -10 END) * ${bigBlind}, true, ${bigBlind}
       FROM generate_series(1, ${n}) g;`);

describe('it ships dark', () => {
  it('no trial row, and the effective call answers no trial', () => {
    expect(one('SELECT count(*) FROM public.ca_horse_option_trial')).toBe('0');
    expect(effective()).toEqual({ version: 1, trials: [] });
  });
});

describe('only a complete, hashed admission of the lead is recorded', () => {
  it('a complete one is recorded: the terms, the question hash, the declared changes', () => {
    const r = JSON.parse(one(admit({ direction: 'turn_off', game: 'plo45' })));
    expect(r.question_sha256).toBe(sha(section(TERMS.turn_off)));
    expect(r.declared_changes).toEqual(['call>fold', 'call>raise']);
    expect(r.terms).toMatchObject({
      direction: 'turn_off',
      streets: ['turn', 'river'],
      share_bp: 5000,
      days: 42,
      extended: true,
      harm_line: 2.8,
      sample_person: 200,
      sample_horse: 400,
    });
  });
  it('a term changed after the question was hashed is refused', () => {
    const hash = sha(section(TERMS.turn_on));
    expect(fails(admit({ hash, terms: { Share: '1999' } }))).toMatch(
      'a term changed after the question was hashed'
    );
  });
  for (const key of Object.keys(TERMS.turn_on).filter((k) => k !== 'Declared changes'))
    it(`without "${key}" it is refused`, () => {
      expect(fails(admit({ terms: { [key]: undefined } }))).toMatch(
        /^E\d/.test(key) ? `safety bar ${key} is not recorded PASS` : `has no "- ${key}: ..." line`
      );
    });
  it('a failed safety bar is never routed to a trial', () => {
    expect(fails(admit({ terms: { E4: 'FAIL 3 stack-offs' } }))).toMatch(
      'safety bar E4 is not recorded PASS'
    );
  });
  it('turning an option off needs its off state stated', () => {
    expect(fails(admit({ direction: 'turn_off', terms: { 'Off state': 'fine' } }))).toMatch(
      'Off state'
    );
  });
  it('a rule that would stop more than 5% of harmless trials, or states no rate, is refused', () => {
    for (const rate of ['5.1% simulated', '18% simulated', 'low', '3'])
      expect(fails(admit({ terms: { 'False stops': rate } })), rate).toMatch('5% at most');
  });
  it('the caps: 20% and 21 days; 50% and 42 days only when approved', () => {
    for (const terms of [
      { Share: '2001' },
      { Share: '0' },
      { Days: '22' },
      { Days: '0' },
      { Share: '5001', 'Extended caps': 'APPROVED' },
      { Days: '43', 'Extended caps': 'APPROVED' },
    ] as Terms[])
      expect(fails(admit({ terms })), JSON.stringify(terms)).toMatch('only with "- Extended caps');
    expect(fails(admit({ terms: { 'Extended caps': 'maybe' } }))).toMatch(
      'is APPROVED or left out'
    );
  });
  it("never Hold'em preflop, never PLO6, never a street twice or unknown", () => {
    expect(fails(admit({ game: 'nlh_cash', terms: { Streets: 'preflop, river' } }))).toMatch(
      'owner hold'
    );
    expect(fails(admit({ game: 'plo6' }))).toMatch('a trial game is');
    for (const Streets of ['river, river', 'showdown', 'turn,'])
      expect(fails(admit({ terms: { Streets } })), Streets).toMatch('named once each');
  });
  it('a harm line outside 2.5 to 4, a number that is not one, an unknown direction or change: refused', () => {
    for (const terms of [
      { 'Harm line': '2.0' },
      { 'Harm line': '9.0' },
      { 'Person sample': 'many' },
      { Direction: 'sideways' },
      { 'Declared changes': 'bad:call>fold' },
      { 'Declared changes': 'ip:stackoff' },
    ] as Terms[])
      expect(fails(admit({ terms })), JSON.stringify(terms)).toMatch(/ERROR/);
  });
  it('a term named twice is refused, not read as the last one', () => {
    expect(
      fails(admit({ terms: { Exposure: `${TERMS.turn_on.Exposure}\n- Share: 5000` } }))
    ).toMatch('names "Share" twice');
  });
  it('the status paragraph must admit this game, and the actor be the lead', () => {
    expect(fails(admit({ status: 'Evidence NOT MET.' }))).toMatch('HARM TRIAL ADMITTED');
    expect(fails(admit({ status: `TRIAL ADMITTED for plo5 bars ${'b'.repeat(64)}.` }))).toMatch(
      'HARM TRIAL ADMITTED'
    );
    for (const actor of ['PLO-OWNER lead-26 worker sweepD (Claude session_x)', 'HORSE SWITCH lane'])
      expect(fails(admit({ actor }))).toMatch('only the PLO-OWNER lead');
  });
  it('an off-only option or one a main-thread reader gates on is refused', () => {
    expect(fails(admit({ option: 'heldOffOnly' }))).toMatch('not a registered option');
    expect(fails(admit({ option: 'omahaMathCore' }))).toMatch('a main-thread reader gates on it');
  });
});

describe('the entry rules of set', () => {
  it('a build that only reads version 1 trials, or none at all: refused', () => {
    one(admit());
    expect(fails(set())).toMatch('option_trial_harm_capable_seen');
    sql(
      `INSERT INTO public.horse_brain_flush_receipts (worker_id, source_release, accepted_at, fires) VALUES (gen_random_uuid(), 'old', now(), '[{"fires": 1, "feature": "option_trial_capable_seen"}]');`
    );
    expect(fails(set())).toMatch(
      'release old serves Horse decisions and does not read harm trials'
    );
    capable();
    expect(fails(set())).toMatch('release old');
    sql(`DELETE FROM public.horse_brain_flush_receipts WHERE source_release = 'old';`);
  });
  it('a worker, or a question nobody admitted: refused', () => {
    expect(fails(set({ actor: 'PLO-OWNER lead-26 worker sweepD (Claude session_x)' }))).toMatch(
      'only the PLO-OWNER lead'
    );
    expect(fails(set({ hash: 'd'.repeat(64) }))).toMatch('no harm trial admission');
  });
  it('the switch row must be in the state the trial flips', () => {
    one(admit({ option: LIVE }));
    expect(fails(set({ option: LIVE }))).toMatch('only while its switch row is off (it is on)');
    one(admit({ option: OPT, direction: 'turn_off' }));
    expect(fails(set({ option: OPT, direction: 'turn_off' }))).toMatch(
      'only while its switch row is on (it is off)'
    );
  });
  it('a valid trial runs with the terms of its admission; a second one is refused', () => {
    const id = start({ direction: 'turn_off', game: 'plo45' });
    expect(running()).toBe(id);
    expect(fails(set())).toMatch('one trial at a time');
    const e = effective();
    expect(e.version).toBe(2);
    expect(e.trials).toHaveLength(1);
    // exactly the keys HorseOptionTrial.ts reads: one more or one less and every engine reads no trial
    expect(Object.keys(e.trials[0]).sort().join(',')).toBe(
      'declared_changes,direction,expires_at,extended,game,option,share_bp,starts_at,streets,trial_id'
    );
    expect(e.trials[0]).toMatchObject({
      trial_id: id,
      option: LIVE,
      game: 'plo45',
      direction: 'turn_off',
      streets: ['turn', 'river'],
      share_bp: 5000,
      extended: true,
    });
    expect(
      Date.parse(e.trials[0].expires_at) - Date.parse(e.trials[0].starts_at)
    ).toBeLessThanOrEqual(42 * 86_400_000);
  });
  it('even the table owner cannot write past a cap', () => {
    const adm = one(`SELECT max(id) FROM public.ca_horse_option_trial_admission`);
    const ins = (
      share: number,
      days: string,
      extended: boolean,
      streets = '{turn}',
      game = 'plo5'
    ) =>
      `INSERT INTO public.ca_horse_option_trial (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor, status, stop_reason, stopped_at)
       VALUES ('${OPT}', '${game}', 'turn_on', '${streets}', ${share}, ${extended}, now(), now() + interval '${days}', '${'b'.repeat(64)}', '${'b'.repeat(64)}', ${adm}, '${SHA40}', '{}', -2.8, 50, 100, 200, 400, 'x', 'stopped', 'x', now())`;
    expect(fails(ins(2001, '1 day', false))).toMatch('share_bp_check');
    expect(fails(ins(5001, '1 day', true))).toMatch('share_bp_check');
    expect(fails(ins(2000, '21 days 1 second', false))).toMatch('ca_horse_option_trial_horizon');
    expect(fails(ins(2000, '42 days 1 second', true))).toMatch('ca_horse_option_trial_horizon');
    expect(fails(ins(100, '1 day', false, '{preflop}', 'nlh_cash'))).toMatch('streets_check');
    expect(
      fails(ins(2000, '1 day', false).replace("'stopped', 'x', now())", "'running', NULL, NULL)"))
    ).toMatch('ca_horse_option_trial_one_running');
  });
  it('the terms never change and a row is never deleted', () => {
    for (const edit of ["direction = 'turn_on'", 'sample_person = 201', "streets = '{river}'"])
      expect(
        fails(`UPDATE public.ca_horse_option_trial SET ${edit} WHERE status = 'running'`)
      ).toMatch('fixed once written');
    expect(fails(`DELETE FROM public.ca_horse_option_trial`)).toMatch('never deleted');
  });
  it('a hand has one receipt, and only a changed decision has one', () => {
    const id = running();
    const receipt = (hand: string, after: string, unread = false) =>
      `INSERT INTO public.ca_horse_trial_receipts (hand_id, trial_id, option, arm, game, ground, action_ordinal, verdict_before, verdict_after, size_changed, applied, unread, from_node_chips, luck_free_chips, luck_removed, big_blind)
       VALUES ('${hand}', '${id}', '${LIVE}', 'off', 'plo4', 'person', 3, 'check', '${after}', false, true, ${unread}, 1, 1, true, 2)`;
    const hand = '11111111-1111-4111-8111-111111111111';
    one(receipt(hand, 'bet'));
    expect(fails(receipt(hand, 'bet').replace(', 3, ', ', 9, '))).toMatch('receipts_pkey');
    expect(fails(receipt('11111111-1111-4111-8111-111111111112', 'check'))).toMatch('is_a_change');
    expect(fails(receipt('11111111-1111-4111-8111-111111111112', 'bet', true))).toMatch(
      'is_a_change'
    );
  });
  it('a manual stop needs nothing, and a stopped trial never runs again', () => {
    const id = running();
    expect(
      JSON.parse(one(`SELECT public.fn_ca_horse_option_trial_stop('${id}', 'test', NULL)::text`))
        .stopped
    ).toBe(true);
    expect(effective()).toEqual({ version: 1, trials: [] });
    expect(
      fails(
        `UPDATE public.ca_horse_option_trial SET status = 'running', stop_reason = NULL, stopped_at = NULL WHERE trial_id = '${id}'`
      )
    ).toMatch('never runs again');
  });
});

describe('the automatic stops end a trial with no agent', () => {
  afterEach(() => stopAll());
  const live = { direction: 'turn_off' as const };
  for (const ground of ['person', 'horse'] as const)
    it(`S1: an option that harms is found on ground ${ground}, whichever way the trial flips it`, () => {
      const on = start();
      hands(on, 'on', 50, -10, ground);
      hands(on, 'off', 150, 0, ground);
      expect(check(on)).toBe(`stopped S1 harm ${ground} on`);
      const off = start(live);
      hands(off, 'on', 60, -10, ground);
      hands(off, 'off', 60, 0, ground);
      expect(check(off)).toBe(`stopped S1 harm ${ground} on`);
    });
  it('S1: in a turn_off trial, taking a good option away is the harm, and it stops', () => {
    const id = start(live);
    hands(id, 'on', 60, 10);
    hands(id, 'off', 60, 0);
    expect(check(id)).toBe('stopped S1 harm person off');
  });
  it('a trial claims no gain: the same numbers in a turn_on trial run on, and end as a sample reached', () => {
    const id = start();
    hands(id, 'on', 50, 30);
    hands(id, 'off', 149, 0);
    expect(check(id)).toBe('running -');
    hands(id, 'off', 1, 0);
    expect(check(id)).toBe('expired S6 sample reached');
  });
  it('S1 waits for 50 hands on each side', () => {
    const id = start(live);
    hands(id, 'on', 49, -60);
    hands(id, 'off', 60, 0);
    expect(check(id)).toBe('running -');
  });
  it('the early looks are stricter than the last one', () => {
    // 3 SE below: over the line at the planned sample (2.8), under it at half of it (2.8 x 2^(1/4) = 3.33)
    const se = (n: number) => 10 * Math.sqrt(4 / (n - 2)) * 1.0;
    const half = start(live);
    hands(half, 'on', 50, -3 * se(100));
    hands(half, 'off', 50, 0);
    expect(check(half)).toBe('running -');
    stopAll();
    const full = start(live);
    hands(full, 'on', 100, -3 * se(200));
    hands(full, 'off', 100, 0);
    expect(check(full)).toBe('stopped S1 harm person on');
  });
  it('S2 broken split: treated hands off the share by more than 4 SE', () => {
    const id = start();
    hands(id, 'on', 100, 0, 'horse');
    hands(id, 'off', 100, 0, 'horse');
    expect(check(id)).toBe('stopped S2 split');
  });
  it('S3: a true cap: 10,000 chips behind ends the trial with no verdict, one chip less does not', () => {
    // 60 against 60 at a big blind of 100: well inside the harm line, so only the cost can end it
    const id = start(live);
    hands(id, 'on', 60, 0, 'person', 100);
    hands(id, 'off', 60, -1.66, 'person', 100);
    expect(check(id)).toBe('running -');
    stopAll();
    const over = start(live);
    hands(over, 'on', 60, 0, 'person', 100);
    hands(over, 'off', 60, -1.67, 'person', 100);
    expect(check(over)).toBe('stopped S3 cost');
    expect(
      one(
        `SELECT last_check -> 'figures' ->> 'treated_behind_chips' FROM public.ca_horse_option_trial WHERE trial_id = '${over}'`
      )
    ).toBe('10020.00');
  });
  it('S3 needs no minimum of hands, and does not count what Horses win from Horses', () => {
    const id = start(live);
    hands(id, 'off', 12, -900, 'horse', 2);
    expect(check(id)).toBe('running -');
    hands(id, 'off', 12, -900, 'person', 2);
    expect(check(id)).toBe('stopped S3 cost');
  });
  it('a ground past its planned sample is still watched', () => {
    const id = start(live);
    hands(id, 'on', 300, 0, 'horse');
    hands(id, 'off', 300, 0, 'horse');
    expect(check(id)).toBe('running -');
    hands(id, 'on', 600, -4, 'horse');
    hands(id, 'off', 600, 0, 'horse');
    expect(check(id)).toBe('stopped S1 harm horse on');
  });
  it('S4 expiry: the last day still gets its look', () => {
    const adm = one(`SELECT max(id) FROM public.ca_horse_option_trial_admission`);
    const past = () =>
      one(`WITH x AS (INSERT INTO public.ca_horse_option_trial (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor)
      VALUES ('${LIVE}', 'plo5', 'turn_off', '{turn}', 5000, true, now() - interval '15 days', now() - interval '1 minute', '${'b'.repeat(64)}', '${'b'.repeat(64)}', ${adm}, '${SHA40}', '{}', -2.8, 50, 100, 200, 400, 'x') RETURNING trial_id) SELECT trial_id FROM x`);
    expect(check(past())).toBe('expired S4 expiry');
    const harmed = past();
    hands(harmed, 'on', 60, -30);
    hands(harmed, 'off', 60, 0);
    expect(check(harmed)).toBe('stopped S1 harm person on');
  });
  const trip = (id: string, worker: string, ago: string) =>
    sql(
      `INSERT INTO public.horse_brain_flush_receipts (worker_id, source_release, accepted_at, collected_at, fires)
       VALUES ('${worker}', 'rel1', now() - interval '${ago}', now() - interval '${ago}', '[{"fires": 1, "feature": "option_trial_harm_capable_seen"}, {"fires": 1, "feature": "option_trial_tripped_${id.replace(/-/g, '')}_seen"}]');`
    );
  const worker = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const trips = (id: string) =>
    one(
      `SELECT count(*) FROM public.ca_horse_option_trial t, jsonb_object_keys(t.trips) WHERE t.trial_id = '${id}'`
    );
  it('S5: three workers tripped within a day, found one check at a time', () => {
    const id = start(live);
    trip(id, worker(1), '1 minute');
    expect(check(id)).toBe('running -');
    trip(id, worker(2), '1 minute');
    trip(id, worker(2), '2 minutes');
    expect(check(id)).toBe('running -');
    // both counters leave the short window; the trips stay on the row
    sql(
      `UPDATE public.horse_brain_flush_receipts SET collected_at = now() - interval '5 hours' WHERE fires::text LIKE '%tripped%';`
    );
    expect(check(id)).toBe('running -');
    expect(trips(id)).toBe('2');
    trip(id, worker(3), '1 minute');
    expect(check(id)).toBe('stopped S5 trips');
  });
  it('S5: three unrelated trips in weeks do not end a trial: one counts for a day', () => {
    const id = start(live);
    sql(
      `UPDATE public.ca_horse_option_trial SET trips = jsonb_build_object('${worker(1)}', now() - interval '25 hours', '${worker(2)}', now() - interval '9 days') WHERE trial_id = '${id}';`
    );
    trip(id, worker(3), '1 minute');
    expect(check(id)).toBe('running -');
    expect(trips(id)).toBe('1');
  });
  it('S6: the Horse-only sample alone never ends the trial', () => {
    const id = start(live);
    hands(id, 'on', 300, 0, 'horse');
    hands(id, 'off', 300, 0, 'horse');
    expect(check(id)).toBe('running -');
  });
  it('S7: switching the option ends the trial', () => {
    const id = start(live);
    sql(`UPDATE public.ca_horse_style_switch SET state = 'off' WHERE option = '${LIVE}';`);
    const got = check(id);
    sql(`UPDATE public.ca_horse_style_switch SET state = 'on' WHERE option = '${LIVE}';`);
    expect(got).toBe('stopped S7 switch changed');
  });
  it('the checks run at most every 5 minutes: a fresh check is not repeated', () => {
    const id = start(live);
    effective();
    hands(id, 'on', 60, -60);
    hands(id, 'off', 60, 0);
    expect(effective().trials).toHaveLength(1);
    expect(check(id)).toBe('stopped S1 harm person on');
  });
});

describe('one check that fails silences no other', () => {
  const live = { direction: 'turn_off' as const };
  const FNS = { trips: 'fn_ca_horse_option_trial_trips', harm: 'fn_ca_horse_option_trial_harm' };
  const original: Record<string, string> = {};
  /** Replaces one check by one that fails the way `how` says. */
  const breakCheck = (which: 'trips' | 'harm', how: 'raises' | 'hangs') => {
    original[which] ??= one(
      `SELECT pg_get_functiondef('public.${FNS[which]}(uuid)'::regprocedure)`
    );
    const body = how === 'raises' ? "RAISE EXCEPTION 'broken'" : 'PERFORM pg_sleep(30)';
    sql(
      `CREATE OR REPLACE FUNCTION public.${FNS[which]}(p_trial_id uuid) RETURNS ${which === 'trips' ? 'integer' : 'jsonb'} LANGUAGE plpgsql AS $b$ BEGIN ${body}; RETURN NULL; END $b$;`
    );
  };
  afterEach(() => {
    stopAll();
    for (const [k, def] of Object.entries(original)) {
      sql(`${def};`);
      delete original[k];
    }
  });
  /** As the engines call it: the service role's statement timeout, here 1 second. */
  const look = (id: string) => {
    sql(`UPDATE public.ca_horse_option_trial SET last_checked_at = NULL WHERE trial_id = '${id}';`);
    const t0 = performance.now();
    sql(`SET statement_timeout = '1s'; SELECT public.fn_ca_horse_option_trial_effective();`);
    expect(performance.now() - t0).toBeLessThan(6_000);
    return one(
      `SELECT status || ' ' || coalesce(stop_reason, '-') FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`
    );
  };
  for (const how of ['raises', 'hangs'] as const) {
    it(`the trip check ${how}: harm still stops the trial, and the failure is on the row`, () => {
      breakCheck('trips', how);
      const id = start(live);
      expect(look(id)).toBe('running -');
      expect(
        one(
          `SELECT last_check -> 'failed_checks' ->> 0 FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`
        )
      ).toMatch(/^trips: /);
      hands(id, 'on', 60, -60);
      hands(id, 'off', 60, 0);
      expect(look(id)).toBe('stopped S1 harm');
    });
    it(`the harm check ${how}: a trial past its last day still ends, and a running one ends at the third failure`, () => {
      const adm = one(`SELECT max(id) FROM public.ca_horse_option_trial_admission`);
      const past =
        one(`WITH x AS (INSERT INTO public.ca_horse_option_trial (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor)
      VALUES ('${LIVE}', 'plo5', 'turn_off', '{turn}', 5000, true, now() - interval '15 days', now() - interval '1 minute', '${'b'.repeat(64)}', '${'b'.repeat(64)}', ${adm}, '${SHA40}', '{}', -2.8, 50, 100, 200, 400, 'x') RETURNING trial_id) SELECT trial_id FROM x`);
      breakCheck('harm', how);
      expect(look(past)).toBe('expired S4 expiry');
      const id = start(live);
      expect(look(id)).toBe('running -');
      expect(look(id)).toBe('running -');
      expect(look(id)).toBe('stopped S8 harm check fails');
    }, 60_000);
  }
});

describe('the whole call is bounded by a short window, not by the size of the counters', () => {
  it('335,000 counter rows over 45 days and 30,000 receipts, as production will hold: under a second and few blocks', () => {
    sql(`INSERT INTO public.horse_brain_flush_receipts (worker_id, source_release, accepted_at, collected_at, fires)
         SELECT gen_random_uuid(), 'rel1', x.at, x.at,
                '[{"fires": 1, "feature": "option_trial_harm_capable_seen"}, {"fires": 3, "feature": "v44_second_look_flipped"}, {"fires": 12, "feature": "omaha_card_impact_changed"}]'
           FROM generate_series(1, 335000) g, LATERAL (SELECT now() - g * interval '11.6 seconds' AS at) x;
         ANALYZE public.horse_brain_flush_receipts;`);
    const id = start({ direction: 'turn_off' });
    sql(
      `UPDATE public.ca_horse_option_trial SET last_checked_at = now() WHERE trial_id = '${id}';`
    );
    hands(id, 'on', 14_900, 0, 'horse');
    hands(id, 'off', 14_900, 0, 'horse');
    hands(id, 'on', 99, 0);
    hands(id, 'off', 99, 0);
    sql(
      `ANALYZE public.ca_horse_trial_receipts; UPDATE public.ca_horse_option_trial SET last_checked_at = NULL WHERE trial_id = '${id}';`
    );
    const blocks = () =>
      Number(
        one(
          `SELECT pg_stat_force_next_flush(); SELECT heap_blks_hit + heap_blks_read FROM pg_statio_user_tables WHERE relname = 'horse_brain_flush_receipts'`
        )
          .split('\n')
          .pop()
      );
    const all = Number(
      one(`SELECT relpages FROM pg_class WHERE relname = 'horse_brain_flush_receipts'`)
    );
    const before = blocks();
    const ms = Number(
      one(
        `CREATE TEMP TABLE t AS SELECT clock_timestamp() AS a; SELECT public.fn_ca_horse_option_trial_effective(); SELECT extract(epoch FROM clock_timestamp() - a) * 1000 FROM t`
      )
        .split('\n')
        .pop()
    );
    const read = blocks() - before;
    expect(running()).toBe(id);
    expect(ms).toBeLessThan(1_000);
    // the size of the table is what broke the first version: the call may touch one block in fifty of it, not all
    expect(all).toBeGreaterThan(5_000);
    expect(read).toBeLessThan(all / 50);
    // and the set call's own look at the serving builds is bounded the same way
    stopAll();
    one(admit());
    const beforeSet = blocks();
    one(set());
    expect(blocks() - beforeSet).toBeLessThan(all / 50);
    stopAll();
    sql(`TRUNCATE public.horse_brain_flush_receipts;`);
    capable();
  }, 120_000);
});

describe('retention', () => {
  it("a trial's receipts go 180 days after its end, in batches; its last check stays", () => {
    const id = start({ direction: 'turn_off' });
    hands(id, 'on', 1_250, 0, 'horse');
    hands(id, 'off', 1_250, 0, 'horse');
    stopAll();
    const left = () =>
      one(`SELECT count(*) FROM public.ca_horse_trial_receipts WHERE trial_id = '${id}'`);
    const age = (days: number) =>
      sql(`ALTER TABLE public.ca_horse_option_trial DISABLE TRIGGER ca_horse_option_trial_terms_are_fixed;
           UPDATE public.ca_horse_option_trial SET receipts_deleted_at = CASE WHEN trial_id = '${id}' THEN NULL ELSE now() END,
                  stopped_at = CASE WHEN trial_id = '${id}' THEN now() - interval '${days} days' ELSE stopped_at END WHERE status <> 'running';
           ALTER TABLE public.ca_horse_option_trial ENABLE TRIGGER ca_horse_option_trial_terms_are_fixed;`);
    age(179);
    effective();
    expect(left()).toBe('2500');
    age(181);
    effective();
    expect(left()).toBe('500');
    effective();
    expect(left()).toBe('0');
    expect(
      one(
        `SELECT receipts_deleted_at IS NOT NULL FROM public.ca_horse_option_trial WHERE trial_id = '${id}'`
      )
    ).toBe('t');
  });
});

describe('the rule stops an option worth nothing in 5% of trials or fewer', () => {
  it('400 whole trials, twenty looks each, on the installed function', () => {
    // Heavy-tailed outcomes with the spread of the recorded ones (248 chips a hand) and the first admission's terms, cost
    // cap included, drawn from a fixed seed inside PostgreSQL; nothing is kept.
    const out = one(`
      CREATE FUNCTION pg_temp.false_stops(p_trials integer) RETURNS integer LANGUAGE plpgsql AS $f$
      DECLARE v_id uuid; v_adm bigint; v_hits integer := 0; k integer; look integer; v_stop jsonb;
      BEGIN
        PERFORM setseed(0.26);
        SELECT max(id) INTO v_adm FROM public.ca_horse_option_trial_admission;
        FOR k IN 1..p_trials LOOP
          BEGIN
            INSERT INTO public.ca_horse_option_trial (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor)
            VALUES ('${LIVE}', 'plo5', 'turn_off', '{turn}', 5000, true, now(), now() + interval '1 day', repeat('b', 64), repeat('b', 64), v_adm, '${SHA40}', '{}', -2.9, 50, 10000, 300, 800, 'x') RETURNING trial_id INTO v_id;
            FOR look IN 1..20 LOOP
              INSERT INTO public.ca_horse_trial_receipts (hand_id, trial_id, option, arm, game, ground, action_ordinal, verdict_before, verdict_after, size_changed, applied, unread, from_node_chips, luck_free_chips, luck_removed, big_blind)
              SELECT gen_random_uuid(), v_id, '${LIVE}', CASE WHEN random() < 0.5 THEN 'on' ELSE 'off' END, 'plo5',
                     CASE WHEN g <= 19 THEN 'person' ELSE 'horse' END, 1, 'check', 'bet', false, false, false, 0,
                     (random() - 0.5) * CASE WHEN random() < 0.1 THEN 2610 ELSE 261 END, true, 2
                FROM generate_series(1, 57) g;
              v_stop := public.fn_ca_horse_option_trial_stop_reason(v_id);
              EXIT WHEN v_stop ->> 'stop' = 'S6 sample reached';
              IF v_stop ->> 'stop' IS NOT NULL THEN v_hits := v_hits + 1; EXIT; END IF;
            END LOOP;
            RAISE EXCEPTION 'undo';
          EXCEPTION WHEN raise_exception THEN
            IF SQLERRM <> 'undo' THEN RAISE; END IF;
          END;
        END LOOP;
        RETURN v_hits;
      END $f$;
      SELECT pg_temp.false_stops(400)`);
    const hits = Number(out.split('\n').pop());
    expect(hits).toBeGreaterThanOrEqual(1); // a rule that never fires proves nothing
    expect(hits / 400).toBeLessThanOrEqual(0.05);
  }, 120_000);
});

describe('an authority file that admits a harm trial is one the database will take', () => {
  it('its status paragraph carries the hash of its own section', () => {
    const dir = resolve(__dirname, '../../docs/horse-option-authority.d');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      const text = readFileSync(resolve(dir, f), 'utf8');
      const said = /HARM TRIAL ADMITTED for (\w+) question ([0-9a-f]{64})/.exec(text);
      if (!said) continue;
      const option = f.replace(/\.md$/, '');
      const sqlText = `SELECT public.fn_ca_horse_option_trial_record_admission(${q(option)}, ${q(said[1]!)}, ${q(`docs/horse-option-authority.d/${f}`)}, ${q(text)}, ${q(LEAD)}) ->> 'question_sha256'`;
      if (option === LIVE || option === OPT) expect(one(sqlText), f).toBe(said[2]);
      else {
        const body = text
          .split(/^## Harm trial admission\s*$/m)[1]!
          .split(/^## /m)[0]!
          .trim();
        expect(sha(body), f).toBe(said[2]);
      }
    }
  });
});

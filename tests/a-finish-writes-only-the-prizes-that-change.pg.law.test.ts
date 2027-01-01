/**
 * LAW: a finish writes only the prizes that change (2027-01-01).
 *
 * fn_settle_tournament_places set every player's prize to 0 and wrote each paid place again, about
 * 3 ms a write, while it held rows other players waited for. In a 545 player event that was 726
 * writes of values that were already right. This runs the block the migrations leave, and the one
 * before the fix, on real PostgreSQL: the same prizes and the same refusals, without the writes.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyEdit, definitionIn, editsIn } from './helpers/newestFunctionText';
import { postgresBin } from './helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const NAME = 'fn_settle_tournament_places';
const FIX = '20270101200013_a_finish_writes_only_the_prizes_that_change.sql';
/** The last file that writes the function whole. Edits between it and the fix leave this block alone. */
const DEFINED = '20260927005812_first_archived_spin_canonical_terminal.sql';
const read = (file: string) => readFileSync(join(DIR, file), 'utf8');

const before = definitionIn(read(DEFINED), NAME);
if (!before) throw new Error(`${DEFINED} no longer defines ${NAME}`);
const now = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= FIX)
  .sort()
  .reduce((text, file) => {
    const sql = read(file);
    if (!sql.includes(NAME)) return text;
    const whole = definitionIn(sql, NAME);
    const rest = whole ? sql.slice(sql.lastIndexOf(whole) + whole.length) : sql;
    return editsIn(rest, NAME).reduce((t, edit) => applyEdit(t, edit, NAME), whole ?? text);
  }, before);

/** From the comment that opens the block to the bubble line after it. */
function stampBlock(text: string): string {
  const from = text.indexOf('-- tournament_players.prize is presentation cache');
  const to = text.indexOf('IF v_bubble_amount > 0 THEN', from);
  if (from < 0 || to < 0) throw new Error(`${NAME} no longer stamps the prize cache here`);
  return text.slice(from, to);
}
const asFunction = (name: string, text: string) => `
  CREATE FUNCTION public.${name}(p_tournament_id uuid, v_ladder jsonb) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE v_row record; v_rows integer;
  BEGIN ${stampBlock(text)} END $f$;`;

const BIN = postgresBin();
const asRoot = process.getuid?.() === 0;
const socket = BIN ? scratchPostgresSocket() : '';
const scratch = mkdtempSync(resolve(tmpdir(), 'finish-prizes-'));
if (asRoot) chmodSync(scratch, 0o777);
const data = resolve(scratch, 'data');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LC_ALL: 'C',
  PGHOST: socket,
  PGPORT: SCRATCH_POSTGRES_PORT,
  PGDATABASE: 'postgres',
  PGUSER: 'postgres',
  PGSSLMODE: 'disable',
};
const server = (cmd: string, args: string[]) =>
  execFileSync(
    asRoot ? 'runuser' : `${BIN}/${cmd}`,
    asRoot ? ['-u', 'nobody', '--', `${BIN}/${cmd}`, ...args] : args,
    { cwd: scratch, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
const sql = (text: string) =>
  execFileSync(`${BIN}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env,
    input: text,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

const EVENT = '00000000-0000-0000-0000-000000000001';
const OTHER = '00000000-0000-0000-0000-000000000002';
const FIXTURE = `
  CREATE TABLE public.tournament_players(id int PRIMARY KEY, tournament_id uuid, position int, prize numeric DEFAULT 0);
  CREATE UNIQUE INDEX ON public.tournament_players(tournament_id, position) WHERE position IS NOT NULL;
  CREATE TABLE public.writes(id int);
  CREATE FUNCTION public.note() RETURNS trigger LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO public.writes VALUES (NEW.id); RETURN NEW; END $f$;
  CREATE TRIGGER note AFTER UPDATE ON public.tournament_players FOR EACH ROW EXECUTE FUNCTION public.note();`;

/** 545 players and 181 paid places, as in the Midnight Free Buy of January 1. Place n pays 1000 - n. */
const LADDER = `(SELECT jsonb_agg(jsonb_build_object('place', n, 'amount', (1000 - n)::numeric(12,2)))
  FROM generate_series(1, 181) n)`;
const roster = (prize: string) => `
  TRUNCATE public.tournament_players, public.writes;
  INSERT INTO public.tournament_players SELECT n, '${EVENT}', n, ${prize} FROM generate_series(1, 545) n;
  INSERT INTO public.tournament_players VALUES (9001, '${EVENT}', NULL, 7), (9002, '${OTHER}', 1, 55);
  TRUNCATE public.writes;`;
/** What the block leaves, and how many rows it wrote. */
function stamp(fn: string, prize: string) {
  const out = sql(`${roster(prize)}
    SELECT public.${fn}('${EVENT}', ${LADDER});
    SELECT md5(string_agg(id || '=' || coalesce(prize::numeric(12,2)::text, 'null'), ',' ORDER BY id))
      FROM public.tournament_players;
    SELECT count(*) FROM public.writes;
    SELECT count(*) FROM public.tournament_players WHERE tournament_id = '${EVENT}'
      AND prize IS DISTINCT FROM CASE WHEN position <= 181 THEN 1000 - position ELSE 0 END;
    SELECT prize FROM public.tournament_players WHERE id = 9002;`)
    .split('\n')
    .filter(Boolean);
  return { prizes: out[0], writes: Number(out[1]), wrong: Number(out[2]), otherEvent: out[3] };
}
const refusal = (fn: string, setup: string) => {
  try {
    sql(`${roster('0')} ${setup} SELECT public.${fn}('${EVENT}', ${LADDER});`);
    return 'accepted';
  } catch (e) {
    return /ERROR: {2}(.*)/.exec(String((e as { stderr?: string }).stderr))?.[1] ?? 'unread';
  }
};

const SETTLED = 'CASE WHEN n <= 181 THEN 1000 - n ELSE 0 END';

describe.skipIf(!BIN)('a finish writes only the prizes that change', () => {
  beforeAll(() => {
    server('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'log'), () =>
      server('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    sql(FIXTURE + asFunction('stamp_before', before) + asFunction('stamp_now', now));
  }, 60_000);
  afterAll(() => {
    try {
      server('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  });

  it('an event whose paid places were stamped at the bust writes nothing for them', () => {
    const old = stamp('stamp_before', SETTLED);
    const fixed = stamp('stamp_now', SETTLED);
    expect(old.writes, 'the body before the fix writes the whole field').toBe(546 + 181);
    // Only the player without a place, who held 7.
    expect(fixed).toEqual({ prizes: old.prizes, writes: 1, wrong: 0, otherEvent: '55' });
  });

  it.each([
    ['nothing is stamped yet', '0', 181],
    ['no prize is known', 'NULL', 545],
    ['the winner is the one not stamped', `CASE WHEN n = 1 THEN 0 ELSE ${SETTLED} END`, 1],
    [
      'a player outside the money holds an old prize',
      `CASE WHEN n = 300 THEN 12.5 ELSE ${SETTLED} END`,
      1,
    ],
    ['every value is wrong', '(n * 3 + 1)', 545],
  ])('when %s, the prizes are the same as before', (_case, prize, changed) => {
    const fixed = stamp('stamp_now', prize);
    expect(fixed.prizes).toBe(stamp('stamp_before', prize).prizes);
    expect(fixed).toMatchObject({ wrong: 0, writes: changed + 1, otherEvent: '55' });
  });

  it('a paid place with no player is still refused, in the same words', () => {
    const gone = `DELETE FROM public.tournament_players WHERE id = 40;`;
    const said = refusal('stamp_now', gone);
    expect(said).toBe(`could not stamp one prize cache for tournament ${EVENT}, place 40`);
    expect(refusal('stamp_before', gone)).toBe(said);
    expect(refusal('stamp_now', '')).toBe('accepted');
  });

  it('a paid place with two players is still refused', () => {
    const twice = `DROP INDEX public.tournament_players_tournament_id_position_idx;
      UPDATE public.tournament_players SET position = 40 WHERE id = 300;`;
    const said = refusal('stamp_now', `BEGIN; ${twice}`);
    expect(said).toBe(`could not stamp one prize cache for tournament ${EVENT}, place 40`);
  });
});

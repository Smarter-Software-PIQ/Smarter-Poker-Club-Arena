import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  branchesIn,
  judge,
  newSqlQuestions,
  read,
  readRegister,
  unionOnlyRoutes,
} from '../scripts/ci/standalone-parity.mjs';

/**
 * Dan 2026-12-31: a standalone club is "TRULY A 1:1 CLONE OF WHAT THE CLUBS CAN DO INSIDE THE
 * MIDWAY UNION". docs/laws.d/a-standalone-club-does-whatever-a-union-club-does.md
 */
type Tree = ReturnType<typeof read>;
const tree: Tree = read(process.cwd());
const MIDWAY = 'fade0000-0000-0000-0000-000000000001';
const NEXT = '20991231000000_a_new_rule.sql';
const migration = (part: string) =>
  readFileSync(
    `supabase/migrations/${tree.migrations.find(([n]) => n.includes(part))![0]}`,
    'utf8'
  );
/** Only what the change adds: the tree as it stands is judged once, in the first test. */
const refusedWith = (change: Partial<Tree>) => {
  const before = new Set(judge(tree));
  return judge({ ...tree, ...change }).filter((line) => !before.has(line));
};
const edited = (path: string, edit: (text: string) => string) => ({
  files: tree.files.map(([p, text]) => [p, p === path ? edit(text) : text]) as Tree['files'],
});
const fn = (body: string) =>
  `CREATE OR REPLACE FUNCTION public.fn_new_rule(p_club uuid) RETURNS boolean LANGUAGE plpgsql AS $f$\n${body}\n$f$;`;
const withMigration = (sql: string) => ({
  migrations: [...tree.migrations, [NEXT, sql]] as Tree['migrations'],
});

describe('a standalone club does whatever a club in the Midway Union does', () => {
  it('has no rule in the tree that gives it less and is not written down', () => {
    expect(judge(tree)).toEqual([]);
  }, 60_000);

  it('refuses the first gap: only union screens could switch a recurring tournament off', () => {
    // The shared list, or whatever carries the switch, taken off every club screen.
    const files = tree.files.map(([path, text]) => [
      path,
      /\/union\/|\/Union/.test(path) ? text : text.replace(/import .*RecurringSchedules'.*/g, ''),
    ]) as Tree['files'];
    expect(files).not.toEqual(tree.files);
    expect(refusedWith({ files }).join('\n')).toContain('tournamentScheduleService.setActive');
  }, 60_000);

  it('refuses the second gap: a cash stake ceiling that lets Midway through by its id', () => {
    const [before] = newSqlQuestions([[NEXT, migration('20261028223500')]]);
    expect(before).toMatchObject({
      rule: 'fn_cash_game_max_stake_guard',
      question: 'id: Midway Union',
    });
    // The same body written over a version that named nobody.
    const clean = fn('BEGIN RETURN true; END').replace(
      'fn_new_rule',
      'fn_cash_game_max_stake_guard'
    );
    expect(
      newSqlQuestions([
        ['20261231155528_clean.sql', clean],
        [NEXT, migration('20261028223500')],
      ]).length
    ).toBeGreaterThan(0);
  });

  it('refuses the third gap: 0.50/1 as its own Lightning game in Midway alone', () => {
    const [before] = newSqlQuestions([[NEXT, migration('20261020204148')]]);
    expect(before).toMatchObject({ question: 'id: Midway Union' });
    const client = `const MIDWAY_CASH_HOST_ID = '${MIDWAY}';
      export const key = (clubId: string, sb: number) =>
        clubId === MIDWAY_CASH_HOST_ID && sb === 0.5 ? 'half_one' : 'band';`;
    expect([...branchesIn('src/config/cashGames.ts', client).keys()].sort()).toEqual([
      'clubId === MIDWAY_CASH_HOST_ID',
      'id: Midway Union',
    ]);
  });

  it('stops excusing the third gap the moment the migration that closes it is here', () => {
    const entry = {
      path: 'a.ts',
      untilMigration: '20261231155528',
      asks: { x: 1 },
      why: 'a known gap',
      standaloneGets: 'nothing until then',
    };
    expect(readRegister([['a.json', entry]], []).paths.size).toBe(1);
    expect(readRegister([['a.json', entry]], [['20261231155528_x.sql', '']]).paths.size).toBe(0);
  });

  it.each([
    ['{isInUnion && <Upload />}', 'isInUnion'],
    ['{club.union_id && <Upload />}', 'club.union_id'],
    ['<button disabled={!inUnion}>Go</button>', 'inUnion'],
    ['{club.id === KINGS_CLUB_UUID && <Upload />}', 'club.id === KINGS_CLUB_UUID'],
  ])(
    'refuses a screen that asks: %s',
    (jsx, question) => {
      const path = 'src/pages/ClubMembersPage.tsx';
      const added = refusedWith(
        edited(path, (t) => `${t}\nexport const Extra = () => <>${jsx}</>;`)
      );
      expect(added).toEqual([`${path}: \`${question}\` asks whether a club is in a union`]);
    },
    60_000
  );

  it('refuses a union page a club has no twin of', () => {
    const app = `${tree.app}\npath="unions/:unionId/skins"`;
    expect(unionOnlyRoutes(app)).toContain('route /skins');
    expect(refusedWith({ app })).toEqual([`route /skins: only a union's screens can do this`]);
  }, 60_000);

  it('refuses a new database rule that turns a standalone club away', () => {
    const turned = (condition: string) =>
      newSqlQuestions([
        [NEXT, fn(`BEGIN IF ${condition} THEN RAISE EXCEPTION 'No'; END IF; RETURN true; END`)],
      ]).map((q) => q.question);
    expect(turned('v_union_id IS NULL')).toEqual(['v_union_id is null']);
    expect(
      turned('NOT EXISTS (SELECT 1 FROM public.union_clubs u WHERE u.club_id = p_club)')
    ).toEqual(['not exists in union_clubs']);
    expect(refusedWith(withMigration(fn(`BEGIN RETURN p_club = '${MIDWAY}'; END`)))).toEqual([
      `supabase/migrations/${NEXT}: fn_new_rule now names Midway Union by its id`,
    ]);
    const policy = `CREATE POLICY art_upload ON storage.objects FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.union_clubs));`;
    expect(newSqlQuestions([[NEXT, policy]])).toHaveLength(1);
  }, 60_000);

  it('is quiet about everything that gives nobody less', () => {
    const quiet = (sql: string) => expect(newSqlQuestions([[NEXT, sql]])).toEqual([]);
    // Choosing whose bank to read, checking an argument, a comment, repairing Midway's own rows.
    quiet(fn('BEGIN IF v_union_id IS NULL THEN v_bank := p_club; END IF; RETURN true; END'));
    quiet(fn("BEGIN IF p_union_id IS NULL THEN RAISE EXCEPTION 'Which Union?'; END IF; END"));
    quiet(fn(`BEGIN -- ${MIDWAY}\n RETURN true; END`));
    quiet(`UPDATE public.tournament_schedules SET active = false WHERE club_id = '${MIDWAY}';`);
    // A rule rewritten without asking anything new, and one that says why in its own header.
    const asks = fn(`BEGIN IF v_union IS NULL THEN RAISE EXCEPTION 'No'; END IF; END`);
    expect(
      newSqlQuestions([
        ['20260101000000_first.sql', asks],
        [NEXT, asks.replace("'No'", "'Not Yet'")],
      ])
    ).toEqual([]);
    quiet(
      `-- @standalone-clubs: a union closes its own week; a club closes its own books\n${asks}`
    );
    // Code that moved, an installed app, and a value that is only passed on.
    const page = 'src/pages/ClubSettingsPage.tsx';
    expect(refusedWith(edited(page, (t) => `\n\n${t}`))).toEqual([]);
    expect(
      branchesIn('src/a.tsx', 'const x = isIosStandalonePwa() ? <A unionId={unionId} /> : null;')
        .size
    ).toBe(0);
  }, 60_000);

  it('accepts a difference only with its reason and what a standalone club gets instead', () => {
    const say = 'a reason long enough to read';
    expect(readRegister([['a.json', { path: 'a.ts', asks: {}, why: say }]]).problems).toHaveLength(
      1
    );
    expect(
      readRegister([['a.json', { path: 'a.ts', asks: {}, why: say, standaloneGets: say }]]).problems
    ).toEqual([]);
    expect(tree.register.problems).toEqual([]);
  });

  it('refuses two entries a Mac keeps as one file, and still reads all four of 2026-12-31', () => {
    const say = 'a reason long enough to read';
    const entry = { path: 'a.ts', asks: {}, why: say, standaloneGets: say };
    const problems = (...names: string[]) =>
      readRegister(names.map((name) => [name, { ...entry, path: name }])).problems;
    expect(problems('whole.Horseany.json', 'whole.horseany.json')).toHaveLength(1);
    expect(problems('whole.Horseany.json', 'whole.lowercase-horseany.json')).toEqual([]);
    const paths = tree.entries.map(([, e]) => e.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'server/src/engine/Horse*',
        'server/src/engine/horse*',
        'src/services/Union*',
        'src/services/union*',
      ])
    );
  });

  it('runs on every pull request, whatever it changes', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const job = ci.slice(
      ci.indexOf('\n  typecheck_compile:'),
      ci.indexOf('\n  typecheck_chip_journal:')
    );
    expect(job).toMatch(
      /- name: A standalone club does whatever a union club does\n\s+run: node scripts\/ci\/standalone-parity\.mjs/
    );
  });
});

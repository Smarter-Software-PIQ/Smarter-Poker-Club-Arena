// tests/unit/gradedCodeTouch.test.ts
// THE EARLY SIGNAL ON GRADED CODE (scripts/ci/graded-code-touch.mjs, 2026-12-24). #14042 added one line to a graded file
// of an option that was ON and learned it from a late client-shard law that named neither the option's state nor a way
// out. These hold the step that says so in the compile job: it names the option, its switch state, the files and the
// choices; it passes a touched file whose code is unchanged; and it fails only where the law itself would.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHOICES,
  authorityDocsOf,
  AUTHORITY_DIR,
  formatGradedCodeTouch,
  gradedCodeTouchReport,
  switchStatesOf,
} from '../../scripts/ci/graded-code-touch.mjs';
import {
  firstLineOutOfLayout,
  gradedCodeHash,
  gradedCodeStatus,
  parseGradedCode,
  repoReader,
} from '../../scripts/ops/horse-option-graded-code-lib.mjs';
import { parseAuthorityDocEvidence } from '../../scripts/ops/horse-option-switch-lib.mjs';

const ROOT = resolve(__dirname, '..', '..');
const A = 'server/src/engine/FixtureHead.ts';
const B = 'server/src/services/FixtureContext.ts';
const TREE: Record<string, string> = {
  [A]: '// the head\nexport const head = 1;\n',
  [B]: [
    'export const before = 1;',
    '// graded-region:fixture:begin',
    'export const priced = 2;',
    '// graded-region:fixture:end',
    'export const after = 3;',
    '',
  ].join('\n'),
};
const reader = (tree: Record<string, string>) => (p: string) => {
  if (!(p in tree)) throw new Error(`no ${p}`);
  return tree[p];
};
const doc = (items: string[], status = '**State: OFF.** **Evidence MET** (fixture).') =>
  `# fixtureOption\n\n${status}\n\n- Graded-Code: sha256 ${gradedCodeHash(items, reader(TREE))}; files ${items.join(', ')}; graded 2026-12-23 on abcdef1\n`;
const run = (
  tree: Record<string, string>,
  changedPaths: string[] | null,
  {
    items = [A, B],
    state = 'on',
    status,
  }: { items?: string[]; state?: string; status?: string } = {}
) =>
  gradedCodeTouchReport({
    docs: {
      fixtureOption: doc(items, status),
      otherOption: '# otherOption\n\n**Evidence NOT MET**\n',
    },
    read: reader(tree),
    changedPaths,
    states: { known: true, states: { fixtureOption: state } },
  });

describe('a change to the graded code of an option is named early', () => {
  it('a pull request that touches no graded file passes and says how many files it read', () => {
    const r = run(TREE, ['src/App.tsx', 'docs/x.md']);
    expect(r).toMatchObject({ ok: true, touched: [], checked: 1 });
    expect(formatGradedCodeTouch(r)).toEqual([
      'No graded code touched (1 authority file(s) claim "Evidence MET" with a Graded-Code line).',
    ]);
  });

  it('one added line of code in a graded file of an ON option stops, naming the option, that it is live, the file and the choices', () => {
    const r = run({ ...TREE, [A]: `${TREE[A]}export const unitCents = 100;\n` }, [
      A,
      'src/App.tsx',
    ]);
    expect(r.ok).toBe(false);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({
      option: 'fixtureOption',
      state: 'on',
      files: [A],
      status: 'stale',
    });
    const text = formatGradedCodeTouch(r).join('\n');
    expect(text).toContain(
      'STOP  fixtureOption [LIVE: switch state on; graded 2026-12-23 on abcdef1]'
    );
    expect(text).toContain(`this change touches ${A} and the graded code no longer matches`);
    expect(text).toContain('deciding hands in production');
    for (const c of CHOICES) expect(text).toContain(c);
    expect(CHOICES).toHaveLength(5);
    expect(CHOICES[0]).toContain('its own module');
    expect(CHOICES[4]).toContain('Never reprint');
    // the same change on an option that is MET and not on: named, not called live
    const off = formatGradedCodeTouch(
      run({ ...TREE, [A]: `${TREE[A]}export const x = 1;\n` }, [A], { state: 'off' })
    ).join('\n');
    expect(off).toContain('STOP  fixtureOption [switch state off;');
    expect(off).not.toContain('deciding hands in production');
  });

  it('a touched graded file whose code is unchanged passes and is reported: a comment, formatting', () => {
    const r = run({ ...TREE, [A]: `// a new comment\n${TREE[A]}\n\n` }, [A]);
    expect(r.ok).toBe(true);
    expect(r.touched).toHaveLength(1);
    expect(formatGradedCodeTouch(r)[0]).toContain('ok    fixtureOption [LIVE: switch state on');
    expect(formatGradedCodeTouch(r)[0]).toContain('the graded code is unchanged');
  });

  it('with a graded region, code added outside the region passes and code changed inside it stops', () => {
    const items = [A, `${B}#fixture`];
    const outside = run(
      {
        ...TREE,
        [B]: TREE[B].replace(
          'export const after = 3;',
          'export const after = 3;\nexport const added = 4;'
        ),
      },
      [B],
      { items }
    );
    expect(outside.ok).toBe(true);
    expect(outside.touched[0]).toMatchObject({ status: 'pinned', regions: [`${B}#fixture`] });
    const inside = run({ ...TREE, [B]: TREE[B].replace('priced = 2', 'priced = 3') }, [B], {
      items,
    });
    expect(inside.ok).toBe(false);
    // the whole-file line of the same file stales on the outside addition: what a region is for
    const whole = run(
      {
        ...TREE,
        [B]: TREE[B].replace(
          'export const after = 3;',
          'export const after = 3;\nexport const added = 4;'
        ),
      },
      [B]
    );
    expect(whole.ok).toBe(false);
  });

  it("it fails only where the law will: a stale file this change did not touch is not this change's failure", () => {
    const stale = { ...TREE, [A]: `${TREE[A]}export const y = 1;\n` };
    expect(run(stale, ['src/App.tsx']).ok).toBe(true);
    // unless the changed files could not be read: then every stale file is reported
    const unknown = run(stale, null);
    expect(unknown.ok).toBe(false);
    expect(formatGradedCodeTouch(unknown, { changedKnown: false })[0]).toContain(
      'could not be read'
    );
    expect(run(TREE, null)).toMatchObject({ ok: true, touched: [] });
    // a pull request that changes the authority file itself is read too (a line edited by hand)
    const edited = gradedCodeTouchReport({
      docs: { fixtureOption: doc([A, B]).replace(/sha256 [0-9a-f]{8}/, 'sha256 00000000') },
      read: reader(TREE),
      changedPaths: ['docs/horse-option-authority.d/fixtureOption.md'],
      states: { known: false, states: {} },
    });
    expect(edited.ok).toBe(false);
    expect(edited.failures[0]).toMatchObject({ state: 'unknown' });
    // a file that does not claim the grade is not held
    expect(
      run(stale, [A], { status: '**State: OFF.** **Evidence NOT MET** (re-grade owed).' })
    ).toMatchObject({ ok: true, checked: 0 });
  });
});

/** Every way to change a graded table: [what, the changed text or null for a file that is gone]. */
const tableChanges = (table: string): [string, string | null][] => {
  const digit = /(\d)(?=[,\n\]}])/.exec(table);
  if (!digit) throw new Error('a graded table holds no number');
  const at = digit.index;
  return [
    ['one number', `${table.slice(0, at)}${(Number(digit[1]) + 1) % 10}${table.slice(at + 1)}`],
    ['an added line of code', `${table}\nexport const addedByAPullRequest = 1;\n`],
    ['an added comment line', `${table}\n// a note added by a pull request\n`],
    ['an added empty line', `${table}\n`],
    ['a line indented once more', table.replace('\n  ', '\n   ')],
    ['the final line feed gone', table.slice(0, -1)],
    ['other line ends', table.replace(/\n/g, '\r\n')],
    ['one line feed made a carriage return', table.replace('\n  ', '\r  ')],
    ['all of it on one line', `${JSON.stringify(JSON.parse(table))}\n`],
    ['a file that was emptied', ''],
    ['a file that was deleted or renamed', null],
  ];
};
type Report = typeof gradedCodeTouchReport;
/** The changes of a graded table that a guard lets through: [] is a guard that holds every byte. */
function letThrough(
  report: Report,
  option: string,
  path: string,
  tree: Omit<Parameters<Report>[0], 'changedPaths'>
): string[] {
  const table = tree.read(path);
  return tableChanges(table)
    .filter(([, text]) => {
      const r = report({
        ...tree,
        read: (p: string) => {
          if (p !== path) return tree.read(p);
          if (text === null) throw new Error(`no ${p}`);
          return text;
        },
        changedPaths: [path],
      });
      return !r.failures.map((f: { option: string }) => f.option).includes(option);
    })
    .map(([what]) => what);
}

describe('a graded table: every byte is held (2026-12-28)', () => {
  const T = 'server/src/engine/FixtureTable.json';
  const table = `${JSON.stringify({ note: 'a } in a string, and "[" too', rows: [[1, 2], []], p: { x: 0.25 } }, null, 2)}\n`;
  const files: Record<string, string> = { ...TREE, [T]: table };
  const items = [A, T];
  const tree = {
    docs: {
      fixtureOption: `# fixtureOption\n\n**State: OFF.** **Evidence MET** (fixture).\n\n- Graded-Code: sha256 ${gradedCodeHash(items, reader(files))}; files ${items.join(', ')}; graded 2026-12-28 on abcdef1\n`,
    },
    read: reader(files),
    states: { known: true, states: {} },
  };
  it('any changed byte stops, a comment line included; the table as graded passes', () => {
    expect(gradedCodeTouchReport({ ...tree, changedPaths: [T] })).toMatchObject({
      ok: true,
      checked: 1,
    });
    expect(letThrough(gradedCodeTouchReport, 'fixtureOption', T, tree)).toEqual([]);
  });
  it('this is red on a guard that lets a changed number through', () => {
    // a guard that reads the table as it was graded, whatever the pull request made of it
    const blind: Report = (input) =>
      gradedCodeTouchReport({
        ...input,
        read: (p: string) => (p.endsWith('.json') ? tree.read(p) : input.read(p)),
      });
    expect(letThrough(blind, 'fixtureOption', T, tree)).toContain('one number');
    // and on the guard as it was: white space alone passed
    const trims: Report = (input) =>
      gradedCodeTouchReport({
        ...input,
        read: (p: string) => {
          const text = input.read(p);
          if (!p.endsWith('.json')) return text;
          try {
            const lines = text.split(/\r?\n/).filter((l: string) => l.trim() !== '');
            const same = lines.map((l: string) => l.trim()).join('\n');
            const graded = tree.read(p).trimEnd().split('\n');
            return same === graded.map((l: string) => l.trim()).join('\n') ? tree.read(p) : text;
          } catch {
            return text;
          }
        },
      });
    expect(letThrough(trims, 'fixtureOption', T, tree)).toEqual([
      'an added empty line',
      'a line indented once more',
      'the final line feed gone',
      'other line ends',
    ]);
  });
  it('the layout is the one Prettier writes, brackets inside strings are text, and no recorded hash moved', () => {
    expect(firstLineOutOfLayout(table)).toBeNull();
    expect(firstLineOutOfLayout('[]\n')).toBeNull();
    expect(firstLineOutOfLayout(table.replace('\n  "p"', '\n\n  "p"'))).toBeGreaterThan(1);
    // the hash of the one table a line on main names, as the tool computed it before this rule
    const real = 'server/src/engine/HorseHoldemRiverRaisePeopleTables.json';
    expect(gradedCodeHash([real], repoReader(ROOT))).toMatch(/^38b0f11dcb2c/);
  });
});

describe('on the real tree', () => {
  const docs = authorityDocsOf(ROOT);
  const read = repoReader(ROOT);
  const states = switchStatesOf(ROOT);
  const pinned = Object.entries(docs).filter(
    ([, text]) =>
      parseAuthorityDocEvidence(text) === 'met' &&
      gradedCodeStatus({ evidence: 'met', text, read }).status === 'pinned'
  );

  it('agrees with the law today: nothing is stale, whatever a pull request touches', () => {
    expect(states.known).toBe(true);
    expect(gradedCodeTouchReport({ docs, read, changedPaths: null, states }).ok).toBe(true);
  });

  it('every graded file of every pinned option is guarded: one added line of code stops, one comment does not; of a table no byte may change', () => {
    expect(pinned.length).toBeGreaterThan(0);
    for (const [option, text] of pinned) {
      const paths = [...new Set(parseGradedCode(text)!.items.map((i: string) => i.split('#')[0]))];
      for (const path of paths) {
        // a table has no comments: every byte of it is held
        if (path.endsWith('.json')) {
          expect(letThrough(gradedCodeTouchReport, option, path, { docs, read, states })).toEqual(
            []
          );
          continue;
        }
        const code = gradedCodeTouchReport({
          docs,
          read: (p: string) =>
            p === path ? `${read(p)}\nexport const addedByAPullRequest = 1;\n` : read(p),
          changedPaths: [path],
          states,
        });
        // a whole-file item stales on any added code; a region-only file may pass, and then says so
        const whole = parseGradedCode(text)!.items.includes(path);
        if (whole) {
          expect(code.failures.map((f: { option: string }) => f.option)).toContain(option);
          expect(formatGradedCodeTouch(code).join('\n')).toContain(`STOP  ${option} [`);
        }
        const comment = gradedCodeTouchReport({
          docs,
          read: (p: string) =>
            p === path ? `${read(p)}\n// a note added by a pull request\n` : read(p),
          changedPaths: [path],
          states,
        });
        expect(comment.ok).toBe(true);
        expect(comment.touched.map((t: { option: string }) => t.option)).toContain(option);
      }
    }
  });

  it('the compile job runs the step, with the base and head of the change', () => {
    const ci = readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const at = ci.indexOf('- name: A change to the graded code of an option is named early');
    expect(at).toBeGreaterThan(0);
    const step = ci.slice(at, ci.indexOf('\n      - name:', at + 10));
    expect(step).toContain('run: node scripts/ci/graded-code-touch.mjs');
    expect(step).toContain('CI_BASE_SHA:');
    expect(step).toContain('CI_HEAD_SHA: ${{ github.sha }}');
    expect(step).not.toMatch(/\n\s+if:/);
    // the same job as the step that runs the readers of a docs change: ungated, behind the required TypeScript Check
    const readers = ci.indexOf('run: node scripts/ci/run-docs-readers.mjs');
    expect(readers).toBeGreaterThan(0);
    expect(ci.slice(readers, at)).not.toMatch(/\n {2}[a-z_]+:\n/);
  });
  it('refuses what the line-end law refuses: a lone CR, U+2028 or U+2029 in a graded file (n08)', () => {
    for (const end of ['\r', '\u2028', '\u2029']) {
      const tree = { ...TREE, [A]: `// the head${end}// and more\nexport const head = 1;\n` };
      // the hash does not move (the character sits in a comment); the early check still stops
      const r = run(tree, [A]);
      expect(r.ok, JSON.stringify(end)).toBe(false);
      expect(r.failures.map((f) => f.kind)).toEqual(['line_end']);
      expect(r.failures[0].why).toContain(A);
      expect(formatGradedCodeTouch(r).join('\n')).toContain('a line end the hash law refuses');
      // every line is read, whether or not its doc still claims the grade
      expect(run(tree, [A], { status: '**State: OFF.** **Evidence NOT MET**' }).ok).toBe(false);
      // a file this change did not touch is not its failure; unreadable changes report it, as the law would
      expect(run(tree, [B]).ok).toBe(true);
      expect(run(tree, null).ok).toBe(false);
    }
    expect(run({ ...TREE, [A]: TREE[A].replace(/\n/g, '\r\n') }, [A]).ok).toBe(true);
  });

  it('refuses a doc that says MET and carries two Graded-Code lines (n08)', () => {
    const one = doc([A, B]);
    const two = `${one}- Graded-Code: sha256 ${'f'.repeat(64)}; files ${A}; graded 2026-12-23 on abcdef012345\n`;
    const report = (changedPaths: string[] | null) =>
      gradedCodeTouchReport({
        docs: { fixtureOption: two },
        read: reader(TREE),
        changedPaths,
        states: { known: true, states: { fixtureOption: 'on' } },
      });
    const r = report([`${AUTHORITY_DIR}/fixtureOption.md`]);
    expect(r.ok).toBe(false);
    expect(r.failures[0].kind).toBe('two_lines');
    expect(formatGradedCodeTouch(r).join('\n')).toContain('more than one Graded-Code line');
    expect(report(null).ok).toBe(false);
    // a change that does not touch the doc is not told about it here (the law is)
    expect(report([A]).ok).toBe(true);
  });
});

/**
 * LAW: code changed after the grade => the evidence is stale (PLO lead-16 worker holdem-regrade, 2026-12-08;
 * docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md).
 *
 * holdemPremiumFourBetIsOneSize and horseSlowplayIsPriced were graded on 2026-12-05. #12873 (2026-12-07) changed the
 * decision code of both, their authority docs kept saying "Evidence MET", and both were switched on on 2026-12-08.
 * Nothing compared the code a doc's grade ran on with the code in the tree.
 *
 * An authority doc whose status paragraph says "Evidence MET" now names its graded source on one line
 * (`- Graded-Code: sha256 <hash>; files <path>[#<region>], ...; graded <date> on <commit>`,
 * scripts/ops/horse-option-graded-code-lib.mjs). This law recomputes the hash from the tree. When the graded source
 * has changed and the doc still says MET, the build fails: re-grade and write the new line, or say NOT MET.
 * Docs that said MET before the line existed are a closed list (docs/horse-option-graded-code-unpinned.json) that
 * may only shrink; a new or re-graded MET doc must carry the line.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as preflight from '../scripts/ops/horse-option-preflight-lib.mjs';
import { parseAuthorityDocEvidence } from '../scripts/ops/horse-option-switch-lib.mjs';
import {
  GRADED_CODE_UNPINNED_FILE,
  UNUSUAL_LINE_END,
  gradedCodeHash,
  gradedCodeStatus,
  gradedCodeLineCount,
  gradedItem,
  gradedItemPath,
  gradedItemText,
  gradedSingleItemHash,
  gradedSourceLines,
  normaliseGradedSource,
  parseGradedCode,
  parseGradedItemSpec,
  repoReader,
} from '../scripts/ops/horse-option-graded-code-lib.mjs';

const ROOT = resolve(__dirname, '..');
const AUTH_DIR = join(ROOT, 'docs/horse-option-authority.d');
/** The closed list held 28 names when the law was written (2026-12-08); 4 are left since 2026-12-26 (four were pinned, eighteen say NOT MET). NEVER raise it. */
const UNPINNED_CEILING = 4;

function authorityDocs(): Record<string, string> {
  const docs: Record<string, string> = {};
  for (const f of readdirSync(AUTH_DIR)) {
    if (!f.endsWith('.md')) continue;
    const name = f.slice(0, -3);
    if (name.includes('.')) continue; // <option>.UNREGISTERED.md and other suffixed files are not live docs
    docs[name] = readFileSync(join(AUTH_DIR, f), 'utf8');
  }
  return docs;
}

const REPAIR =
  'Repair: re-grade the option on this code (bars written and hashed first, one grade) and replace the line with the output of `node scripts/ops/horse-option-graded-code.mjs <files>`, or change the status paragraph to "Evidence NOT MET". Never edit the hash by hand without a grade.';

describe('an authority doc grade is not older than its code', () => {
  const docs = authorityDocs();
  const unpinned = JSON.parse(readFileSync(join(ROOT, GRADED_CODE_UNPINNED_FILE), 'utf8')) as {
    schema: string;
    unpinned: Record<string, string>;
  };
  const read = repoReader(ROOT);
  const status = Object.fromEntries(
    Object.entries(docs).map(([option, text]) => [
      option,
      gradedCodeStatus({ evidence: parseAuthorityDocEvidence(text), text, read }),
    ])
  );

  it('no doc says Evidence MET while its graded source differs from the tree', () => {
    const stale = Object.entries(status)
      .filter(([, s]) => s.status === 'stale')
      .map(([option, s]) => `${option}: ${(s as { why: string }).why}`);
    expect(stale, `${stale.join('\n')}\n${REPAIR}`).toEqual([]);
  });

  it('every doc that says Evidence MET carries a Graded-Code line, or is on the closed list', () => {
    const missing = Object.entries(status)
      .filter(([option, s]) => s.status === 'unpinned' && !(option in unpinned.unpinned))
      .map(([option]) => option);
    expect(
      missing,
      `these docs say Evidence MET and name no graded source: ${missing.join(', ')}. Add the line printed by node scripts/ops/horse-option-graded-code.mjs <files> (the option's decision module(s) and marked call-site regions). The closed list is not for new docs.`
    ).toEqual([]);
  });

  it('the closed list only shrinks', () => {
    expect(unpinned.schema).toBe('horse-option-graded-code-unpinned/v1');
    const names = Object.keys(unpinned.unpinned);
    expect(names).toEqual([...names].sort());
    const gone = names.filter((o) => status[o]?.status !== 'unpinned');
    expect(
      gone,
      'these docs no longer say Evidence MET without a Graded-Code line (pinned, NOT MET or removed): remove them from the list'
    ).toEqual([]);
    for (const [option, reason] of Object.entries(unpinned.unpinned))
      expect(String(reason).length, option).toBeGreaterThan(20);
    expect(names.length).toBeLessThanOrEqual(UNPINNED_CEILING);
  });

  it('no file named on a Graded-Code line holds a lone carriage return, U+2028 or U+2029', () => {
    // The language ends a line (and a `//` comment) at each of them; an editor and a diff show none of them as a line
    // end. The hash splits lines the way the language does; this keeps the question from arising at all. Every line
    // is read, whether or not its doc still claims the grade. A file a stale line names and the tree no longer has is
    // not this law's subject.
    const found: string[] = [];
    const files = new Set<string>();
    for (const text of Object.values(docs))
      for (const item of parseGradedCode(text)?.items ?? []) files.add(gradedItemPath(item));
    expect(files.size).toBeGreaterThan(20);
    for (const file of [...files].sort()) {
      let source: string;
      try {
        source = read(file);
      } catch {
        continue;
      }
      const at = UNUSUAL_LINE_END.exec(source);
      if (at)
        found.push(
          `${file}: U+${at[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} at character ${at.index}`
        );
    }
    expect(
      found,
      'a graded file holds a line end that is not LF or CR LF: replace it with a line feed (a comment could end there unseen)'
    ).toEqual([]);
  });

  describe('the check itself', () => {
    const files: Record<string, string> = {
      'a.ts': [
        '// a comment',
        'export const x = 1;',
        '',
        '  // graded-region:site:begin',
        '  if (opts.o === true) act();',
        '  // graded-region:site:end',
        'export const y = 2;',
      ].join('\n'),
    };
    const reader =
      (over: Record<string, string> = {}) =>
      (p: string) => {
        const t = { ...files, ...over }[p];
        if (t === undefined) throw new Error(`no such file ${p}`);
        return t;
      };
    const lineFor = (items: string[], r = reader()) =>
      `- Graded-Code: sha256 ${gradedCodeHash(items, r)}; files ${items.join(', ')}; graded 2026-12-08 on 0123456789ab`;

    it('a MET doc whose graded file changed is stale; a comment or blank-line edit is not', () => {
      const text = `# o\n\n**State: OFF** Evidence MET.\n\n${lineFor(['a.ts'])}\n`;
      expect(gradedCodeStatus({ evidence: 'met', text, read: reader() }).status).toBe('pinned');
      const commentOnly = files['a.ts'].replace('// a comment', '// another comment\n\n');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': commentOnly }) }).status
      ).toBe('pinned');
      const changed = files['a.ts'].replace('x = 1', 'x = 2');
      const s = gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': changed }) });
      expect(s.status).toBe('stale');
      expect((s as { why: string }).why).toContain('changed after the grade');
    });

    it('a region item sees a change inside the region and none outside it', () => {
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts#site'])}\n`;
      const outside = files['a.ts'].replace('y = 2', 'y = 3');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': outside }) }).status
      ).toBe('pinned');
      const inside = files['a.ts'].replace('act();', 'actTwice();');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': inside }) }).status
      ).toBe('stale');
      const unmarked = files['a.ts'].replace('  // graded-region:site:end\n', '');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': unmarked }) }).status
      ).toBe('stale');
      expect(gradedItemText('a.ts#site', reader())).toBe('if (opts.o === true) act();');
    });

    it('code behind a comment token is code: it stales the grade (review29 M1, 2026-12-26)', () => {
      // Until 2026-12-26 a line was dropped whenever it STARTED with a comment token, so each of these could be added
      // to a graded file of an option that is ON and the hash did not move.
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts'])}\n`;
      const withLine = (line: string) =>
        gradedCodeStatus({
          evidence: 'met',
          text,
          read: reader({
            'a.ts': files['a.ts'].replace('export const y = 2;', `${line}\nexport const y = 2;`),
          }),
        }).status;
      for (const hidden of [
        '/**/ playersLeft = 1;',
        '/* note */ playersLeft = 1;',
        '/* a */ /* b */ playersLeft = 1;',
        '/* note\n*/ playersLeft = 1;',
        '/** doc\n * more */ playersLeft = 1;',
        '* (playersLeft = 1);',
        '*/ playersLeft = 1;',
      ])
        expect(withLine(hidden), hidden).toBe('stale');
      // a comment is still a comment, however it is written
      for (const comment of [
        '// c',
        '/* c */',
        '/* c */ // d',
        '/** doc\n * more\n */',
        '/* a */ /* b */',
        '/* open\n * text\n */',
      ])
        expect(withLine(comment), comment).toBe('pinned');
      expect(normaliseGradedSource('a\n/**/ b\n/* c */\n/* d\n * e\n */ f\n* g\n// h')).toBe(
        'a\n/**/ b\n*/ f\n* g'
      );
      // everything inside a block comment is comment, whatever a line starts with (changed 2026-12-26, n08: until
      // then prose without a leading star was hashed, which is what let graded code be commented out unseen)
      expect(normaliseGradedSource('/*\nprose line\n*/\nx')).toBe('x');
    });

    it('a line comment ends at a lone CR, U+2028 and U+2029: code behind one stales the grade (review29 N06, N07)', () => {
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts'])}\n`;
      const status = (source: string) =>
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': source }) }).status;
      const regionText = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts#site'])}\n`;
      for (const end of ['\r', '\u2028', '\u2029']) {
        expect(UNUSUAL_LINE_END.test(`a${end}b`)).toBe(true);
        expect(
          status(
            files['a.ts'].replace(
              'export const y = 2;',
              `// note${end}playersLeft = 1;\nexport const y = 2;`
            )
          ),
          JSON.stringify(end)
        ).toBe('stale');
        // inside a region too
        expect(
          gradedCodeStatus({
            evidence: 'met',
            text: regionText,
            read: reader({
              'a.ts': files['a.ts'].replace(
                '  if (opts.o === true) act();',
                `  // n${end}  x();\n  if (opts.o === true) act();`
              ),
            }),
          }).status
        ).toBe('stale');
      }
      // CR LF line ends are the same source (N09): no code changed, nothing is stale
      expect(status(files['a.ts'].replace(/\n/g, '\r\n'))).toBe('pinned');
      expect(UNUSUAL_LINE_END.test('a\r\nb\nc')).toBe(false);
      expect(normaliseGradedSource('a\r\n// c\rb\u2028// d\u2029e')).toBe('a\nb\ne');
    });

    describe('the hash covers what the compiler treats as code (n08, 2026-12-26)', () => {
      const graded = [
        'export function derive(n: number, pending: number) {',
        '  let playersLeft = n;',
        '  const settled = playersLeft - pending;',
        '  if (pending > 0) playersLeft = settled;',
        '  /**',
        '   * what the label does',
        '   */',
        '  const label = `players',
        '  left`;',
        '  return { playersLeft, label };',
        '}',
        '',
      ].join('\n');
      const text = (items = ['g.ts']) =>
        `# o\n\nEvidence MET.\n\n- Graded-Code: sha256 ${gradedCodeHash(items, (p: string) => {
          if (p !== 'g.ts') throw new Error(`no such file ${p}`);
          return graded;
        })}; files ${items.join(', ')}; graded 2026-12-26 on 0123456789ab\n`;
      const statusOf = (source: string) =>
        gradedCodeStatus({ evidence: 'met', text: text(), read: () => source }).status;
      const LOWERS = '  if (pending > 0) playersLeft = settled;\n';

      it('the control: the graded source is pinned, and so is a comment edit', () => {
        expect(statusOf(graded)).toBe('pinned');
        expect(statusOf(graded.replace('what the label does', 'what the label really does'))).toBe(
          'pinned'
        );
        expect(statusOf(graded.replace(LOWERS, `  // a note\n${LOWERS}  /* another */\n`))).toBe(
          'pinned'
        );
      });

      it('graded code that is commented out stales the grade (review29 N08, review31 V1, V2, V3)', () => {
        const commentedOut: Record<string, string> = {
          'N08 a bare /* line before and a bare */ line after': graded.replace(
            LOWERS,
            `  /*\n${LOWERS}  */\n`
          ),
          'V1 an opener with words and a closer with words': graded.replace(
            LOWERS,
            `  /* TODO lead-27: revisit\n${LOWERS}  */ // end\n`
          ),
          'V2 ONE added line, no closer: the next JSDoc block closes it': graded.replace(
            LOWERS,
            `  /* TODO lead-27: revisit\n${LOWERS}`
          ),
          'V3 ONE added line that looks like a JSDoc opener': graded.replace(
            LOWERS,
            `  /**\n${LOWERS}`
          ),
          'a block opened at the end of the code line before': graded.replace(
            '  const settled = playersLeft - pending;\n' + LOWERS,
            `  const settled = playersLeft - pending; /*\n${LOWERS}  */\n`
          ),
        };
        for (const [name, source] of Object.entries(commentedOut)) {
          // each of them still compiles: the line is gone from the program, not broken
          expect(() => gradedSourceLines(source, 'g.ts'), name).not.toThrow();
          expect(statusOf(source), name).toBe('stale');
        }
      });

      it('a // line added inside a template literal changes the string, and stales the grade', () => {
        const source = graded.replace('`players\n  left`', '`players\n// not a comment\n  left`');
        expect(statusOf(source)).toBe('stale');
        // white space inside the literal is part of the string too: a continued line is hashed as written
        expect(statusOf(graded.replace('`players\n  left`', '`players\n      left`'))).toBe(
          'stale'
        );
        expect(statusOf(graded.replace('`players\n  left`', '`players\n\n  left`'))).toBe('stale');
        expect(normaliseGradedSource('const s = `a\n  // b\n\n  c`;\nd();')).toBe(
          'const s = `a\n  // b\n\n  c`;\nd();'
        );
      });

      it('code between two comments on a line inside a block that opened mid-line stales the grade', () => {
        // `// */ playersLeft = 0; /*` looks like a line comment; the block that opened on the line before makes
        // `playersLeft = 0;` the only code on it
        const source = graded.replace(
          LOWERS,
          `${LOWERS}  const settledAgain = settled; /* note\n  // */ playersLeft = 0; /*\n  end of note */\n`
        );
        expect(() => gradedSourceLines(source, 'g.ts')).not.toThrow();
        const without = graded.replace(LOWERS, `${LOWERS}  const settledAgain = settled;\n`);
        expect(normaliseGradedSource(source, 'g.ts')).not.toBe(
          normaliseGradedSource(without, 'g.ts')
        );
        expect(normaliseGradedSource(source, 'g.ts')).toContain('// */ playersLeft = 0; /*');
      });

      it('a regular expression, a string and a template that hold comment tokens are code, and open no comment', () => {
        expect(
          normaliseGradedSource(
            [
              'const re = /[/*]/;',
              'x = 1;',
              "const s = '/*';",
              'y = 2;',
              'const t = `/*`;',
              'z = 3;',
              'const u = a /b/ 2; // a division, then a comment',
              '/* a real comment',
              ' x = 9;',
              '*/',
            ].join('\n')
          )
        ).toBe(
          [
            'const re = /[/*]/;',
            'x = 1;',
            "const s = '/*';",
            'y = 2;',
            'const t = `/*`;',
            'z = 3;',
            'const u = a /b/ 2; // a division, then a comment',
          ].join('\n')
        );
      });

      it('a file the compiler refuses, or of a type the hash cannot read, is never pinned', () => {
        expect(statusOf(`${graded}\n*/ playersLeft = 1;\n`)).toBe('stale');
        expect(statusOf(graded.replace('return {', 'return {{'))).toBe('stale');
        expect(() => normaliseGradedSource('x = 1;', 'a.sql')).toThrow(/only TypeScript/);
        expect(() => normaliseGradedSource('{ "a": 1 }', 'a.json')).not.toThrow();
        expect(normaliseGradedSource('{\n  "a": 1,\n\n  "b": [2]\n}', 'a.json')).toBe(
          '{\n"a": 1,\n"b": [2]\n}'
        );
        expect(() => normaliseGradedSource('{ "a": }', 'a.json')).toThrow(/does not parse/);
      });

      it('a region marker is a line comment of its own: not a line of a block comment, not text in a string', () => {
        const marked = [
          'export const before = 1;',
          '// graded-region:site:begin',
          'export const priced = 2;',
          '// graded-region:site:end',
          'export const after = 3;',
          '',
        ].join('\n');
        const reader2 = (source: string) => () => source;
        expect(gradedItemText('m.ts#site', reader2(marked))).toBe('export const priced = 2;');
        // the real end marker swallowed by a block comment, and a decoy end marker placed earlier inside it
        const swallowed = marked.replace(
          '// graded-region:site:end',
          '/*\n// graded-region:site:end\n*/'
        );
        expect(() => gradedItemText('m.ts#site', reader2(swallowed))).toThrow(/not found/);
        const inString = marked.replace(
          '// graded-region:site:end',
          'const s = `\n// graded-region:site:end\n`;'
        );
        expect(() => gradedItemText('m.ts#site', reader2(inString))).toThrow(/not found/);
        // commenting out the code of a region is a change inside the region
        const emptied = marked.replace(
          'export const priced = 2;',
          '/*\nexport const priced = 2;\n*/'
        );
        expect(() => gradedItemText('m.ts#site', reader2(emptied))).toThrow(/holds no code/);
      });

      it('a doc with two Graded-Code lines has no readable line: MET over it is stale (review31)', () => {
        const one = text();
        const second =
          '- Graded-Code: sha256 ' +
          'f'.repeat(64) +
          '; files other.ts; graded 2026-12-26 on 0123456789ab';
        for (const two of [
          `${one}${second}\n`,
          `# o\n\nEvidence MET.\n\n${second}\n${one.split('\n\n').pop()}`,
        ]) {
          expect(gradedCodeLineCount(two)).toBe(2);
          expect(parseGradedCode(two)).toBeNull();
          const verdict = gradedCodeStatus({ evidence: 'met', text: two, read: () => graded });
          expect(verdict.status).toBe('stale');
          expect((verdict as { why: string }).why).toContain('2 Graded-Code lines');
        }
        // the same line twice is two lines as well
        expect(
          gradedCodeStatus({
            evidence: 'met',
            text: `${one}${one.split('\n\n').pop()}`,
            read: () => graded,
          }).status
        ).toBe('stale');
        expect(gradedCodeLineCount(one)).toBe(1);
      });

      it('a line that keeps a token is not the same line when a comment takes half of it (review31 A1, A4, B1)', () => {
        const hash = (source: string) => gradedCodeHash(['h.ts'], () => source);
        const pairs: Record<string, [string, string]> = {
          'A1 one added /* line takes the front half of the next line': [
            'let x = 1;\nx = 2; /* note */ out.push(x);\n',
            'let x = 1;\n/*\nx = 2; /* note */ out.push(x);\n',
          ],
          'A4 one added /* line wakes code that was commented out': [
            'out.push(1); // */ out.push(2);\n',
            '/*\nout.push(1); // */ out.push(2);\n',
          ],
          'B1 spaces at the end of the first line of a template literal': [
            'const s = `a\nb`;\n',
            'const s = `a   \nb`;\n',
          ],
        };
        for (const [name, [before, after]] of Object.entries(pairs)) {
          expect(() => gradedSourceLines(after, 'h.ts'), name).not.toThrow();
          expect(hash(after), name).not.toBe(hash(before));
        }
        // the name of the next item, written as a code line, does not move the border between two items
        const two = (a: string, b: string) =>
          gradedCodeHash(['a.ts', 'b.ts'], (p: string) => (p === 'a.ts' ? a : b));
        expect(two('x;\nb.ts\ny;', 'z;')).not.toBe(two('x;', 'y;\nb.ts\nz;'));
        // JSON is read by JSON.parse in the engine: a comment there is not JSON
        expect(() => normaliseGradedSource('{\n// c\n"a": 1}', 'a.json')).toThrow(/does not parse/);
      });

      /**
       * THE PROPERTY, TRIED (review31, 2026-12-26): two versions of a file that parse and have the same hash have the
       * same tokens. Three rounds of cases each missed the next shape; this one looks for shapes itself. It edits a
       * small corpus everywhere and real graded files at seeded places, reads the tokens before and after with its
       * OWN walk of the syntax tree, and any edit that changed them and kept the hash is a hole.
       */
      describe('property: the same hash means the same tokens', () => {
        const MARKS = ['/*', '*/', '/**', '//', '`', '${', "'", '"', '\n', '   '];
        const EDITS = [...MARKS, ...MARKS.filter((m) => m !== '\n').map((m) => `${m}\n`), '\n*/\n'];
        /** Kind and text of every token, and whether a line ends before it; null when the source does not parse. */
        const tokensOf = (source: string, from = 0, to = Infinity): string | null => {
          const sf = ts.createSourceFile(
            'p.ts',
            source,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS
          );
          if ((sf as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length > 0)
            return null;
          const out: string[] = [];
          let last = -1;
          const walk = (node: ts.Node) => {
            if (
              node.kind >= ts.SyntaxKind.FirstJSDocNode &&
              node.kind <= ts.SyntaxKind.LastJSDocNode
            )
              return;
            const children = node.getChildren(sf);
            if (children.length > 0) return children.forEach(walk);
            const start = node.getStart(sf);
            if (node.end <= start || start < from || node.end > to) return;
            const lineBefore = last >= 0 && /[\n\r\u2028\u2029]/.test(source.slice(last, start));
            out.push(`${node.kind} ${lineBefore} ${JSON.stringify(source.slice(start, node.end))}`);
            last = node.end;
          };
          walk(sf);
          return out.join('\n');
        };
        const hashOf = (source: string, item: string): string | null => {
          try {
            return gradedCodeHash([item], () => source);
          } catch {
            return null; // not a hash at all: a doc that says MET over it is stale
          }
        };
        const BEGIN = '// graded-region:r:begin';
        const END = '// graded-region:r:end';
        const regionTokens = (source: string) =>
          tokensOf(source, source.indexOf(BEGIN) + BEGIN.length, source.indexOf(END));
        type Tally = { tried: number; changed: number; kept: number; holes: string[] };
        const tally = (): Tally => ({ tried: 0, changed: 0, kept: 0, holes: [] });
        const judge = (before: string, after: string, item: string, t: Tally) => {
          const read = item.includes('#') ? regionTokens : tokensOf;
          const was = read(before);
          t.tried++;
          const hash = hashOf(after, item);
          if (hash === null) return;
          const now = tokensOf(after) === null ? null : read(after);
          if (now === null) return;
          const same = hash === hashOf(before, item);
          if (now === was) t.kept += same ? 1 : 0;
          else {
            t.changed++;
            if (same) t.holes.push(JSON.stringify(after));
          }
        };
        const edit = (s: string, at: number, mark: string) => s.slice(0, at) + mark + s.slice(at);
        /** mulberry32: the same places every run. */
        const random = (seed: number) => () => {
          seed = (seed + 0x6d2b79f5) | 0;
          let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
          r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
          return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
        };
        const CORPUS = [
          'let a = 1;\na = 2; /* why */ f(a);\ng(a, /* second */ 3);\n',
          "f(1); // a note */ f(2);\nconst s = '*/'; f(s);\n",
          'const t = `one\n  two ${a} three\nfour`;\nconst u = `x\n${`y\nz`} w`;\n',
          '/**\n * doc\n */\nfunction h(n: Map<string, Array<number>>) {\n  return n; // end\n}\n',
          'const r = /[/*]/g.test(a) ? a / 2 : a! / b;\nif (a >= b >>> 1) f({ a, b: `/*` });\n',
          'function k() {\n  return /* c\n  */ 1;\n}\nlet z = k()\n;[z].map(f)\n',
        ];

        it('on a small corpus, at every place', () => {
          const t = tally();
          for (const before of CORPUS)
            for (let at = 0; at <= before.length; at++) {
              for (const mark of EDITS) judge(before, edit(before, at, mark), 'p.ts', t);
              for (const mark of MARKS)
                if (before.startsWith(mark, at))
                  judge(before, before.slice(0, at) + before.slice(at + mark.length), 'p.ts', t);
            }
          expect(t.holes.slice(0, 5), `${t.holes.length} holes`).toEqual([]);
          // it tried something: edits that changed the program, and edits that only touched comments and stayed pinned
          expect(t.changed).toBeGreaterThan(1000);
          expect(t.kept).toBeGreaterThan(300);
        });

        it('inside a region, edited inside it and around it', () => {
          const t = tally();
          for (const body of CORPUS) {
            const before = `const first = 1; /* x */\n${BEGIN}\n${body}${END}\nconst last = 2; /* y */\n`;
            for (let at = 0; at <= before.length; at++)
              for (const mark of EDITS) judge(before, edit(before, at, mark), 'p.ts#r', t);
          }
          expect(t.holes.slice(0, 5), `${t.holes.length} holes`).toEqual([]);
          expect(t.changed).toBeGreaterThan(1000);
          expect(t.kept).toBeGreaterThan(300);
        });

        it('with two edits at a time, at seeded places', () => {
          const t = tally();
          const next = random(20261226);
          const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)];
          for (let i = 0; i < 6000; i++) {
            const before = pick(CORPUS);
            const once = edit(before, Math.floor(next() * (before.length + 1)), pick(EDITS));
            judge(
              before,
              edit(once, Math.floor(next() * (once.length + 1)), pick(EDITS)),
              'p.ts',
              t
            );
          }
          expect(t.holes.slice(0, 5), `${t.holes.length} holes`).toEqual([]);
          expect(t.changed).toBeGreaterThan(200);
        });

        it('on real graded files, at seeded places', () => {
          const t = tally();
          const next = random(31);
          for (const file of [
            'server/src/engine/HorseTournamentCommittedPool.ts',
            'server/src/engine/HorseTokenCallNodeKeyedEquity.ts',
            'server/src/engine/HorseHoldemRiverFullHouseValue.ts',
          ]) {
            const before = read(file);
            const lineStarts = [...before.matchAll(/^/gm)].map((m) => m.index);
            for (let i = 0; i < 300; i++) {
              // half at the start of a line, where a comment is opened by hand; half anywhere
              const at =
                i % 2 === 0
                  ? lineStarts[Math.floor(next() * lineStarts.length)]
                  : Math.floor(next() * (before.length + 1));
              judge(before, edit(before, at, EDITS[Math.floor(next() * EDITS.length)]), file, t);
            }
          }
          expect(t.holes.slice(0, 5), `${t.holes.length} holes`).toEqual([]);
          expect(t.changed).toBeGreaterThan(30);
          expect(t.kept).toBeGreaterThan(30);
        });

        it('every graded file today is hashed as its text: the tokens are not needed', () => {
          const needed: string[] = [];
          for (const [option, text] of Object.entries(docs)) {
            if (status[option].status !== 'pinned') continue;
            for (const item of parseGradedCode(text)!.items)
              if (gradedItem(item, read).tokens !== null) needed.push(`${option}: ${item}`);
          }
          expect(
            needed,
            'the text of this item does not give its tokens back, so its tokens are hashed: sound, but the line was issued on the text; see gradedItem'
          ).toEqual([]);
        });
      });

      it('the option preflight reads a grade with the same function, not a copy of an older rule', () => {
        const read = (source: string) => (p: string) => (p === 'g.ts' ? source : null);
        const recorded = preflight.gradedCodeHash(['g.ts'], read(graded));
        expect(recorded).toBe(gradedCodeHash(['g.ts'], () => graded));
        expect(
          preflight.gradedCodeHash(['g.ts'], read(graded.replace(LOWERS, `  /*\n${LOWERS}  */\n`)))
        ).not.toBe(recorded);
        expect(() => preflight.gradedCodeHash(['gone.ts'], read(graded))).toThrow(/does not exist/);
        expect(preflight.normaliseGradedSource).toBe(normaliseGradedSource);
      });
    });

    it('a deleted file, a malformed line and a missing line are never a pass', () => {
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts'])}\n`;
      expect(
        gradedCodeStatus({
          evidence: 'met',
          text,
          read: () => {
            throw new Error('gone');
          },
        }).status
      ).toBe('stale');
      expect(
        gradedCodeStatus({
          evidence: 'met',
          text: '# o\n\nEvidence MET.\n\n- Graded-Code: trust me\n',
          read: reader(),
        }).status
      ).toBe('stale');
      expect(
        gradedCodeStatus({ evidence: 'met', text: '# o\n\nEvidence MET.\n', read: reader() }).status
      ).toBe('unpinned');
      expect(gradedCodeStatus({ evidence: 'not_met', text, read: reader() }).status).toBe(
        'not_claimed'
      );
      expect(parseGradedCode(text)?.items).toEqual(['a.ts']);
      expect(normaliseGradedSource(' a \n\n // c\n b ')).toBe('a\nb');
    });

    it('supports region-scoped AST symbol items (path.ts#symbolName) and @sha256_prefix pins without marker comments', () => {
      const sharedSource = [
        '// Top-level unrelated constant',
        'export const OTHER_CONST = 10;',
        '',
        'export function applyLightningVpipFloor(vpip: number, floor: number): boolean {',
        '  // comment inside symbol does not move the hash',
        '  return vpip < floor;',
        '}',
        '',
        'export class SampleEngine {',
        '  static computeEdge(ev: number, bar: number): number {',
        '    return ev - bar;',
        '  }',
        '}',
        '',
        'export const TABLE_WEIGHTS = Object.freeze({ a: 1, b: 2 });',
        '',
      ].join('\n');
      const r =
        (over = sharedSource) =>
        (p: string) => {
          if (p !== 'shared.ts') throw new Error(`no such file ${p}`);
          return over;
        };
      const fnHash = gradedSingleItemHash('shared.ts#applyLightningVpipFloor', r());
      const methodHash = gradedSingleItemHash('shared.ts#SampleEngine.computeEdge', r());
      const constHash = gradedSingleItemHash('shared.ts#TABLE_WEIGHTS', r());
      const wholeHash = gradedSingleItemHash('shared.ts', r());
      expect(fnHash).toMatch(/^[0-9a-f]{64}$/);
      expect(fnHash).not.toBe(methodHash);
      expect(fnHash).not.toBe(constHash);

      // Canonical line with AST symbol + @prefix pin, plus whole-file @prefix backward compatibility
      const pinnedItems = [
        `shared.ts#applyLightningVpipFloor@${fnHash.slice(0, 12)}`,
        `shared.ts#SampleEngine.computeEdge@${methodHash.slice(0, 12)}`,
        `shared.ts#TABLE_WEIGHTS@${constHash.slice(0, 12)}`,
      ];
      const docText = `# o\n\n**State: OFF** Evidence MET.\n\n- Graded-Code: sha256 ${gradedCodeHash(pinnedItems, r())}; files ${pinnedItems.join(', ')}; graded 2026-12-30 on 0123456789ab\n`;
      expect(gradedCodeStatus({ evidence: 'met', text: docText, read: r() }).status).toBe('pinned');

      // Changing code OUTSIDE the pinned symbols (OTHER_CONST) leaves the grade pinned!
      const outsideEdit = sharedSource.replace('OTHER_CONST = 10', 'OTHER_CONST = 999');
      expect(
        gradedCodeStatus({ evidence: 'met', text: docText, read: r(outsideEdit) }).status
      ).toBe('pinned');

      // Changing a comment INSIDE applyLightningVpipFloor leaves the grade pinned!
      const commentEdit = sharedSource.replace(
        '// comment inside symbol does not move the hash',
        '// updated explanatory comment'
      );
      expect(
        gradedCodeStatus({ evidence: 'met', text: docText, read: r(commentEdit) }).status
      ).toBe('pinned');

      // Changing executable code INSIDE applyLightningVpipFloor stales the grade!
      const insideEdit = sharedSource.replace('return vpip < floor;', 'return vpip <= floor;');
      const staleVerdict = gradedCodeStatus({
        evidence: 'met',
        text: docText,
        read: r(insideEdit),
      });
      expect(staleVerdict.status).toBe('stale');

      // Whole-file @sha256_prefix pin works identically
      const wholePinDoc = `# o\n\nEvidence MET.\n\n- Graded-Code: files shared.ts@${wholeHash.slice(0, 16)}; graded 2026-12-30 on 0123456789ab\n`;
      expect(gradedCodeStatus({ evidence: 'met', text: wholePinDoc, read: r() }).status).toBe(
        'pinned'
      );
      expect(
        gradedCodeStatus({ evidence: 'met', text: wholePinDoc, read: r(outsideEdit) }).status
      ).toBe('stale');

      // Real HorseLogic.ts symbol extraction works without touching HorseLogic.ts
      const realFnHash = gradedSingleItemHash(
        'server/src/engine/HorseLogic.ts#lightningVpipFloorLimpOnlyInputs',
        read
      );
      expect(realFnHash).toMatch(/^[0-9a-f]{64}$/);
      expect(
        parseGradedItemSpec('server/src/engine/HorseLogic.ts#applyLightningVpipFloor@abcdef123456')
      ).toEqual({
        raw: 'server/src/engine/HorseLogic.ts#applyLightningVpipFloor@abcdef123456',
        baseItem: 'server/src/engine/HorseLogic.ts#applyLightningVpipFloor',
        path: 'server/src/engine/HorseLogic.ts',
        region: 'applyLightningVpipFloor',
        sha256Prefix: 'abcdef123456',
      });
    });
  });
});

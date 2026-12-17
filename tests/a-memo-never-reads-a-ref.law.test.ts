/**
 * LAW - A MEMO NEVER READS A REF WHILE IT COMPUTES (2026-12-17)
 *
 * #13456 (commit 09c9d2dc7, "render hygiene") folded the Lightning deal gate,
 * which read `dealPresentationHandRef.current`, into a useMemo in
 * src/pages/TablePage.tsx. A ref write re-runs no memo, so the gate kept the
 * value it computed before the deal timer wrote the ref and no cards flew.
 * #13504 fixed that one site; eslint-rules/no-ref-current-in-memo.js refuses
 * the whole class in CI (client-lint-ratchet.yml fails on any error). This
 * law keeps the rule switched on as an error and pins what it catches.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RuleTester } from 'eslint';
import rule from '../eslint-rules/no-ref-current-in-memo.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const inComponent = (body: string) =>
  `import { useMemo, useCallback, useEffect, useRef } from 'react';\nfunction C(props) {\n${body}\n}`;

tester.run('no-ref-current-in-memo', rule, {
  valid: [
    // Read at render time: always current.
    inComponent(`const r = useRef(0); const v = r.current + 1;`),
    // useCallback runs when called and reads the latest value.
    inComponent(`const r = useRef(0); const f = useCallback(() => r.current, []);`),
    // A function returned from a memo reads the ref when it is called.
    inComponent(`const r = useRef(0); const f = useMemo(() => () => r.current, []);`),
    // A write inside a memo is not a read.
    inComponent(`const r = useRef(0); const v = useMemo(() => { r.current = 1; return 1; }, []);`),
    // An effect body may read refs.
    inComponent(`const fooRef = useRef(0); useEffect(() => { void fooRef.current; }, []);`),
    // A non-ref object called current is not a ref.
    inComponent(`const page = { current: 2 }; const v = useMemo(() => page.current, [page]);`),
    // Deliberate read, marked with a reason, on the line above the read.
    inComponent(`const r = useRef(0);\n// ref-read-in-memo: captured once on purpose at mount\nconst v = useMemo(() => r.current, []);`),
    // Deliberate memo, marked above the statement, covers every read in it.
    inComponent(
      `const aRef = useRef(0);\n// ref-read-in-memo: every write to aRef also sets state the memo depends on\nconst v = useMemo(() => {\n  const x = aRef.current;\n  return x + aRef.current;\n}, [props.tick]);`
    ),
  ],
  invalid: [
    // The exact Lightning shape #13456 shipped and #13504 removed.
    {
      code: inComponent(
        `const dealPresentationHandRef = useRef(0);\nconst dealActiveSeats = useMemo(\n  () => props.lightningRoom && Number(props.snap.hand_number) !== dealPresentationHandRef.current ? [] : props.seats,\n  [props.lightningRoom, props.snap, props.seats]\n);`
      ),
      errors: [{ messageId: 'readInMemo' }],
    },
    // A ref that arrives as a prop or from a hook is recognised by its name.
    {
      code: inComponent(`const v = useMemo(() => props.heroSeatRef.current, [props]);`),
      errors: [{ messageId: 'readInMemo' }],
    },
    // A ref from useRef under any name.
    {
      code: inComponent(`const latest = useRef(0); const v = useMemo(() => latest.current * 2, []);`),
      errors: [{ messageId: 'readInMemo' }],
    },
    // React.useMemo is the same hook.
    {
      code: inComponent(`const r = useRef(0); const v = React.useMemo(() => r.current, []);`),
      errors: [{ messageId: 'readInMemo' }],
    },
    // ref.current in a dependency list never changes when the ref is written.
    {
      code: inComponent(`const r = useRef(0); useEffect(() => {}, [r.current]);`),
      errors: [{ messageId: 'inDeps' }],
    },
    {
      code: inComponent(`const fooRef = useRef(0); const f = useCallback(() => 1, [fooRef.current]);`),
      errors: [{ messageId: 'inDeps' }],
    },
    // The escape needs a reason.
    {
      code: inComponent(`const r = useRef(0);\nconst v = useMemo(() => r.current, []); // ref-read-in-memo:`),
      errors: [{ messageId: 'escapeWithoutReason' }],
    },
  ],
});

describe('LAW: a memo never reads a ref while it computes', () => {
  it('the rule is on, as an error, for all of src', () => {
    const config = readFileSync(join(__dirname, '..', 'eslint.config.js'), 'utf8');
    expect(config).toMatch(/import noRefCurrentInMemo from '\.\/eslint-rules\/no-ref-current-in-memo\.js'/);
    expect(config).toMatch(/'no-ref-current-in-memo': noRefCurrentInMemo/);
    expect(config).toMatch(/'local\/no-ref-current-in-memo': 'error'/);
  });

  it('the Lightning deal gate is read at render time, not inside a memo', () => {
    const page = readFileSync(join(__dirname, '..', 'src', 'pages', 'TablePage.tsx'), 'utf8');
    expect(page).toMatch(/const dealActiveSeats = lightningDealAwaitsItsRoster\(/);
  });
});

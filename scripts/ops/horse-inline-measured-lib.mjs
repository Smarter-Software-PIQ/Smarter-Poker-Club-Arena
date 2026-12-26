// A MEASURED NUMBER TYPED INTO SOURCE IS ON RECORD (PLO lane worker sweepD, 2026-12-25;
// docs/horse-root-causes.d/a-measured-number-typed-into-source-had-no-record.md).
//
// A measured table in a .json or .data.ts file must say when it was fitted, whose play it measures and whether pooling
// Horses with people holds (docs/horse-measured-tables.json, docs/horse-fitted-shades.json). A measured number typed
// into a .ts file said none of it to anything a check can read: RESPONSE_READ_PRIOR and SCOPED_SHRINK_PRIOR pull an
// opponent's read toward fold rates people do not play, and the switch tool could not see them.
//
// This module finds such numbers in the engine sources a Horse decision reaches, and checks each one's record in
// docs/horse-inline-measured-numbers.d/<Source>.json: `measured` (somebody's play or a league run was counted),
// `assumed` (a rate about how players act with no measurement on record) or `rules` (a bound, a tolerance, a size, a
// design choice). Pure: it reads only what it is handed. The TypeScript module is passed in by the caller.
//
// WHAT IT FINDS: a const (or class property) whose value holds a decimal, or a ratio of two counts, AND whose comment
// speaks of a measurement or whose NAME is a rate, prior, fit, share, fold, frequency; any const holding a number
// written to three or more decimals that is not a tolerance; and a decimal handed to hudStat as the prior.
// WHAT IT CANNOT FIND: a number inside an expression with no name of its own (x * 0.62), a rate typed as a whole
// number, a measured value with a plain name, no such comment and two decimals. Those need a reader.
export const INLINE_RECORDS_DIR = 'docs/horse-inline-measured-numbers.d';
export const INLINE_FROZEN_FILE = 'docs/horse-inline-measured-numbers.frozen.json';
export const INLINE_WHOSE = Object.freeze([
  'people',
  'horses',
  'pooled',
  'mixed',
  'league',
  'cards',
]);
const VOCABULARY =
  /\bmeasur|\bfitted\b|\bfit on\b|\bcalibrat|\+\/-|±|\bn[ =]\d|\bpopulation\b|\bhands\b.*\b\d{2,}|\breplay\b|\bobserved\b|\bBrier\b|\bSE\b|\bbacktest|\bempiric/i;
const RATE_NAME =
  /(RATE|PRIOR|_FIT|SHARE|REALIZ|POPULATION|PEOPLE|PERSON|EMPIRICAL|MEASURED|CALIBRAT|_POP\b|ENVELOPE|BASELINE|FREQ|_FOLD|RESPONSE)/;
const isTolerance = (x) => /^0?\.0*[15]0*$/.test(x) || /e-/i.test(x) || /^0?\.9{3,}/.test(x);

/** The numbers of one source file that need a record: [{ name, line, kind: 'const' | 'local' | 'hudStat' }]. */
export function inlineCandidates(ts, file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const add = (name, node, kind) => {
    if (!found.has(name))
      found.set(name, {
        name,
        line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        kind,
      });
  };
  const numbers = (node) => {
    const out = { decimals: 0, precise: 0, ratios: 0 };
    const walk = (n) => {
      if (ts.isNumericLiteral(n)) {
        if (/\.\d/.test(n.text)) out.decimals++;
        if (/\.\d{3,}$/.test(n.text) && !isTolerance(n.text)) out.precise++;
      }
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.SlashToken &&
        ts.isNumericLiteral(n.left) &&
        ts.isNumericLiteral(n.right) &&
        Number(n.right.text) >= 20
      )
        out.ratios++;
      ts.forEachChild(n, (c) => {
        if (!ts.isFunctionLike(c)) walk(c);
      });
    };
    walk(node);
    return out;
  };
  const visit = (n, depth) => {
    const isVar = ts.isVariableDeclaration(n) && (n.parent.flags & ts.NodeFlags.Const) !== 0;
    if (
      (isVar || ts.isPropertyDeclaration(n)) &&
      n.initializer &&
      !ts.isFunctionLike(n.initializer)
    ) {
      const { decimals, precise, ratios } = numbers(n.initializer);
      if (decimals || ratios) {
        const st = isVar ? n.parent.parent : n;
        const lead = (ts.getLeadingCommentRanges(text, st.getFullStart()) ?? [])
          .map((r) => text.slice(r.pos, r.end))
          .join('\n');
        const end = text.indexOf('\n', st.getEnd());
        const inside = text
          .slice(st.getStart(), end < 0 ? text.length : end)
          .split('\n')
          .map((l) => /(\/\/.*|\/\*.*)$/.exec(l)?.[0] ?? '')
          .join('\n');
        const spoken = VOCABULARY.test(`${lead}\n${inside}`);
        const name = n.name.getText(sf);
        if (depth === 0) {
          if (spoken || RATE_NAME.test(name) || precise) add(name, st, 'const');
        } else if (spoken && lead) add(name, st, 'local');
      }
    }
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'hudStat' &&
      n.arguments[3] &&
      ts.isNumericLiteral(n.arguments[3])
    )
      add(
        `hudStat ${n.arguments[2].getText(sf).replace(/^['"`]|['"`]$/g, '')} = ${n.arguments[3].text}`,
        n,
        'hudStat'
      );
    ts.forEachChild(n, (c) => visit(c, depth + (ts.isFunctionLike(n) ? 1 : 0)));
  };
  visit(sf, 0);
  return [...found.values()];
}

/** The runtime imports of a source file (type-only ones left out): module specifiers as written. */
export function runtimeImports(ts, file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return sf.statements.flatMap((st) =>
    ((ts.isImportDeclaration(st) && !st.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(st) && !st.isTypeOnly)) &&
    st.moduleSpecifier
      ? [st.moduleSpecifier.text]
      : []
  );
}

const isText = (v, min = 24) => typeof v === 'string' && v.trim().length >= min;
export const inlineKey = (source, name) => `${source}#${name}`;

/**
 * What is wrong with the records of one source: a candidate with no record, a record of nothing, a malformed record.
 * `frozen`: the keys on main when the law came (their fit window and population test may be missing; no new one).
 * `refuted`: the keys on record as refuted against people in docs/horse-fitted-shades.json.
 */
export function inlineRecordProblems(source, candidates, record, { frozen, refuted }) {
  const out = [];
  const kinds = ['measured', 'assumed', 'rules'];
  const at = (n) => `${source} ${n}`;
  const where = new Map();
  for (const k of kinds)
    for (const n of Object.keys(record?.[k] ?? {})) {
      if (where.has(n)) out.push(`${at(n)}: recorded twice (${where.get(n)} and ${k})`);
      where.set(n, k);
    }
  const names = new Set(candidates.map((c) => c.name));
  for (const c of candidates)
    if (!where.has(c.name))
      out.push(
        `${at(c.name)} (line ${c.line}): a number that looks measured and has no record. Add it to ${INLINE_RECORDS_DIR}/ as measured (whose play, what, the window), assumed, or rules (why it is not a measurement)`
      );
  for (const n of where.keys())
    if (!names.has(n)) out.push(`${at(n)}: recorded, and the source holds no such number`);
  for (const [n, r] of Object.entries(record?.measured ?? {})) {
    const key = inlineKey(source, n);
    if (!INLINE_WHOSE.includes(r?.whose))
      out.push(`${at(n)}: whose is one of ${INLINE_WHOSE.join(', ')}`);
    if (!isText(r?.measures)) out.push(`${at(n)}: measures says what was counted`);
    if (r?.populations === 'refuted' && !refuted.has(key))
      out.push(
        `${at(n)}: refuted here and not in docs/horse-fitted-shades.json (the switch tool reads that)`
      );
    if (refuted.has(key) && r?.populations !== 'refuted')
      out.push(`${at(n)}: refuted in docs/horse-fitted-shades.json and its record does not say so`);
    if (frozen.has(key)) continue;
    if (!isText(r?.window, 10)) out.push(`${at(n)}: a new measured number names its window`);
    if (!Array.isArray(r?.options))
      out.push(`${at(n)}: a new measured number names the options that read it`);
    if (
      ['pooled', 'mixed'].includes(r?.whose) &&
      r?.populations !== 'refuted' &&
      !isText(r?.populations)
    )
      out.push(
        `${at(n)}: Horses and people counted together: populations names the test that they play alike there`
      );
  }
  // an assumed number is a sentence, or { why, populations: 'refuted' } once people were measured and it is wrong
  for (const [n, r] of Object.entries(record?.assumed ?? {})) {
    const key = inlineKey(source, n);
    const said = typeof r === 'object' && r !== null;
    if (!isText(said ? r.why : r)) out.push(`${at(n)}: says what is assumed about players`);
    if (said && r.populations !== 'refuted')
      out.push(`${at(n)}: an assumed number is a sentence, or it is refuted and says so`);
    if (said && r.populations === 'refuted' && !refuted.has(key))
      out.push(
        `${at(n)}: refuted here and not in docs/horse-fitted-shades.json (the switch tool reads that)`
      );
    if (!said && refuted.has(key))
      out.push(`${at(n)}: refuted in docs/horse-fitted-shades.json and its record does not say so`);
    if (!frozen.has(inlineKey(source, n)))
      out.push(`${at(n)}: a new rate about how players act is measured, not assumed`);
  }
  for (const [n, why] of Object.entries(record?.rules ?? {}))
    if (!isText(why)) out.push(`${at(n)}: says why it is a rule and not a measurement`);
  return out;
}

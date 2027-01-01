/**
 * Where does the app refuse a server's answer because of a number the app typed itself?
 * Used by tests/the-app-takes-the-servers-limits.law.test.ts, which says why.
 */
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const K = ts.SyntaxKind;

const COMPARES = new Set([
  K.GreaterThanToken,
  K.GreaterThanEqualsToken,
  K.LessThanToken,
  K.LessThanEqualsToken,
  K.ExclamationEqualsEqualsToken,
  K.EqualsEqualsEqualsToken,
]);
/** `// server-limit-ok: why` on the same line, or in the comment directly above it. */
export const ESCAPE = /\/\/ server-limit-ok: (\S.{14,})/;

const bare = (n) => {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isNonNullExpression(n) ||
    (ts.isCallExpression(n) &&
      n.arguments.length === 1 &&
      ts.isIdentifier(n.expression) &&
      ['Number', 'String'].includes(n.expression.text))
  )
    n = ts.isCallExpression(n) ? n.arguments[0] : n.expression;
  return n;
};
const member = (n) => {
  n = bare(n);
  if (ts.isPropertyAccessExpression(n)) return n.name.text;
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression))
    return n.argumentExpression.text;
  return null;
};
const readFrom = (id) => {
  for (let up = id.parent; up; up = up.parent) {
    if (!ts.isBlock(up) && !ts.isSourceFile(up)) continue;
    for (const s of up.statements) {
      if (!ts.isVariableStatement(s)) continue;
      const d = s.declarationList.declarations.find((x) => x.name.getText() === id.text);
      if (!d) continue;
      let at = d.initializer && bare(d.initializer);
      if (at && ts.isCallExpression(at)) at = at.arguments[0];
      return !!at && member(at) === id.text;
    }
  }
  return false;
};
/** A database column or key, by its spelling (daily_cap), or the length of a list in an answer. */
const field = (n) => {
  n = bare(n);
  if (ts.isPropertyAccessExpression(n) && n.name.text === 'length') {
    const list = member(n.expression);
    return list && /^(rows|items|days|[a-z]+(_[a-z0-9]+)+)$/.test(list) ? `${list}.length` : null;
  }
  // const daysLeft = readCount(row.daysLeft, ...): the field under its own name.
  if (ts.isIdentifier(n)) return readFrom(n) ? n.text : null;
  const name = member(n);
  return name && /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(name) ? name : null;
};
/** A number as typed, or a constant of this same file that is one. Returns where it was typed. */
const number = (n) => {
  n = bare(n);
  if (ts.isNumericLiteral(n)) return { value: Number(n.text), typedAt: n };
  // replayed ? 0 : 5000
  if (ts.isConditionalExpression(n)) {
    const [a, b] = [number(n.whenTrue), number(n.whenFalse)];
    return a && b ? (a.value > b.value ? a : b) : null;
  }
  if (!ts.isIdentifier(n)) return null;
  for (const s of n.getSourceFile().statements) {
    if (!ts.isVariableStatement(s)) continue;
    const d = s.declarationList.declarations.find((x) => x.name.getText() === n.text);
    if (d?.initializer && ts.isNumericLiteral(bare(d.initializer)))
      return { value: Number(bare(d.initializer).text), typedAt: s };
  }
  return null;
};
/** Bounds that are arithmetic or a wire format, not a setting somebody can change. */
const fixed = (name, value) =>
  value <= 1 ||
  // An HTTP answer, and a size on the screen.
  /^(status|width|height)$/.test(name) ||
  /(^|_)version$/.test(name) ||
  (/(percent|pct|equity)$/.test(name) && value === 100) ||
  (/_bps$/.test(name) && value === 10000);

const refuses = (s) =>
  ts.isBlock(s)
    ? s.statements.some(refuses)
    : ts.isThrowStatement(s) ||
      (ts.isReturnStatement(s) &&
        (!s.expression || /^(null|false|undefined)$/.test(s.expression.getText()))) ||
      (ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        /^(reject|fail|bad|invalid)/i.test(s.expression.expression.getText())) ||
      (ts.isReturnStatement(s) &&
        !!s.expression &&
        ts.isCallExpression(s.expression) &&
        /^(reject|fail|bad|invalid)/i.test(s.expression.expression.getText()));

/** The comparison decides whether the answer is accepted at all. */
function decides(node) {
  let n = node;
  for (let up = n.parent; up; n = up, up = up.parent) {
    if (ts.isIfStatement(up)) return up.expression === n && refuses(up.thenStatement);
    // A validator written as one expression: return a && b && c.
    if (ts.isReturnStatement(up)) return /\b(typeof|Number\.is|Array\.isArray)/.test(n.getText());
    if (ts.isArrowFunction(up)) {
      if (up.body !== n) return false;
      continue;
    }
    if (ts.isConditionalExpression(up) || ts.isCallExpression(up)) continue;
    if (
      ts.isParenthesizedExpression(up) ||
      ts.isPrefixUnaryExpression(up) ||
      (ts.isBinaryExpression(up) &&
        [K.BarBarToken, K.AmpersandAmpersandToken].includes(up.operatorToken.kind))
    )
      continue;
    return false;
  }
  return false;
}

export function typedServerLimits(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lines = text.split('\n');
  const found = [];
  const excused = (node) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line;
    let above = line;
    while (above > 0 && /^\s*\/\//.test(lines[above - 1])) above -= 1;
    return lines.slice(above, line + 1).some((l) => ESCAPE.test(l));
  };
  const report = (node, name, typedAt = node) => {
    if (excused(node) || excused(typedAt)) return;
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line;
    found.push({ file, line: line + 1, name, text: node.getText().replace(/\s+/g, ' ') });
  };
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && COMPARES.has(node.operatorToken.kind)) {
      for (const [a, b] of [
        [node.left, node.right],
        [node.right, node.left],
      ]) {
        const name = field(a);
        const limit = name && number(b);
        if (limit && !fixed(name, limit.value) && decides(node)) report(node, name, limit.typedAt);
      }
    }
    // [5, 10, 25].includes(row.spins)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'includes' &&
      ts.isArrayLiteralExpression(node.expression.expression) &&
      node.expression.expression.elements.some((e) => (number(e)?.value ?? 0) > 1) &&
      node.arguments[0]
    ) {
      const name = member(node.arguments[0]);
      // A list's length and a data- attribute of the page are the app's own.
      const own =
        !name || name === 'length' || /version$/.test(name) || /\.dataset\b/.test(node.getText());
      if (!own && decides(node)) report(node, name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

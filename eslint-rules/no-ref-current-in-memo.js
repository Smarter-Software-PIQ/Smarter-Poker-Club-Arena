/**
 * local/no-ref-current-in-memo
 *
 * A useMemo callback runs only when its dependency list changes. Writing a
 * ref (`someRef.current = x`) changes no dependency, so a memo that READS
 * `someRef.current` while it computes keeps the value the ref held at the
 * last recompute and silently ignores every later write. On 2026-12-17 that
 * is exactly how Lightning deals stopped flying: #13456 ("render hygiene",
 * commit 09c9d2dc7) folded a gate that read `dealPresentationHandRef.current`
 * into a useMemo in src/pages/TablePage.tsx, and #13504 had to move it back
 * to render time.
 *
 * Reported:
 *   - a read of `<ref>.current` that executes while a useMemo callback runs
 *     (reads inside a function the memo returns run later and are fine);
 *   - `<ref>.current` inside the dependency array of useMemo, useCallback,
 *     useEffect or useLayoutEffect (a ref write never changes that entry).
 * Not reported: useCallback bodies. They run when the callback is CALLED, so
 * they read the ref's latest value; that is the standard latest-value pattern.
 *
 * A ref is a variable initialised from useRef/createRef in this file, or any
 * identifier or property whose name ends in `Ref` (refs passed in as props or
 * returned from custom hooks).
 *
 * Escape, for a read that deliberately wants the value at recompute time:
 * put `ref-read-in-memo: <reason>` in a comment on the same line as the read,
 * the line directly above it, or the line directly above the statement that
 * holds the hook call (one marker then covers that one memo). The reason is
 * required.
 */

const MEMO_HOOKS = new Set(['useMemo']);
const DEP_HOOKS = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect']);
const REF_FACTORIES = new Set(['useRef', 'createRef']);
const ESCAPE = /ref-read-in-memo:(.*)$/;

function hookName(callee) {
  if (!callee) return null;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

function isFunction(node) {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  );
}

function nameOf(obj) {
  if (obj.type === 'Identifier') return obj.name;
  if (obj.type === 'MemberExpression' && !obj.computed && obj.property.type === 'Identifier') {
    return obj.property.name;
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reading ref.current while a useMemo computes, and ref.current in hook dependency arrays',
    },
    schema: [],
    messages: {
      readInMemo:
        "'{{name}}.current' is read while useMemo computes; a later ref write never recomputes it. " +
        "Read it at render time or in the callback that uses it, or mark a deliberate read with 'ref-read-in-memo: <reason>'.",
      inDeps:
        "'{{name}}.current' in a {{hook}} dependency list never changes when the ref is written. " +
        'Depend on state, or read the ref inside the callback.',
      escapeWithoutReason: "'ref-read-in-memo:' needs a one-line reason after the colon.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;

    function isRef(obj, node) {
      const name = nameOf(obj);
      if (!name) return false;
      if (/Ref$/.test(name)) return true;
      if (obj.type !== 'Identifier') return false;
      let scope = sourceCode.getScope(node);
      while (scope) {
        const v = scope.set.get(name);
        if (v) {
          return v.defs.some(
            (d) =>
              d.node.type === 'VariableDeclarator' &&
              d.node.init &&
              d.node.init.type === 'CallExpression' &&
              REF_FACTORIES.has(hookName(d.node.init.callee))
          );
        }
        scope = scope.upper;
      }
      return false;
    }

    function statementOf(call) {
      let n = call;
      while (n.parent && n.parent.type !== 'Program' && n.parent.type !== 'BlockStatement') n = n.parent;
      return n;
    }

    function escaped(node, call) {
      const line = node.loc.start.line;
      const stmtLine = statementOf(call).loc.start.line;
      const lines = new Set([line, line - 1, stmtLine, stmtLine - 1]);
      for (const c of sourceCode.getAllComments()) {
        if (!lines.has(c.loc.end.line)) continue;
        const m = ESCAPE.exec(c.value);
        if (!m) continue;
        if (m[1].replace(/\*\/?$/, '').trim().length < 8) {
          context.report({ node: c, messageId: 'escapeWithoutReason' });
        }
        return true;
      }
      return false;
    }

    return {
      MemberExpression(node) {
        if (node.computed || node.property.type !== 'Identifier' || node.property.name !== 'current') return;
        const parent = node.parent;
        if (parent.type === 'AssignmentExpression' && parent.left === node) return;
        if (parent.type === 'UpdateExpression') return;
        if (!isRef(node.object, node)) return;

        const ancestors = sourceCode.getAncestors(node);
        let child = node;
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const a = ancestors[i];
          if (a.type === 'ArrayExpression' && a.parent && a.parent.type === 'CallExpression' && a.parent.arguments[1] === a) {
            const hook = hookName(a.parent.callee);
            if (DEP_HOOKS.has(hook) && a.elements.includes(child)) {
              if (!escaped(node, a.parent)) {
                context.report({ node, messageId: 'inDeps', data: { name: nameOf(node.object), hook } });
              }
              return;
            }
          }
          if (isFunction(a)) {
            const call = a.parent;
            if (
              call &&
              call.type === 'CallExpression' &&
              call.arguments[0] === a &&
              MEMO_HOOKS.has(hookName(call.callee)) &&
              !escaped(node, call)
            ) {
              context.report({ node, messageId: 'readInMemo', data: { name: nameOf(node.object) } });
            }
            // The nearest enclosing function decides: a read inside a nested
            // function runs when that function is called, not at memo time.
            return;
          }
          child = a;
        }
      },
    };
  },
};

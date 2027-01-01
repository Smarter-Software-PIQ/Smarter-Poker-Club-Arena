// THE CODE AN OPTION WAS GRADED ON (PLO lead-16 worker holdem-regrade, 2026-12-08).
//
// An authority doc that says "Evidence MET" names the decision source its grade ran on, as ONE line:
//
//   - Graded-Code: sha256 <64 hex>; files <path>[#<region>], <path>[#<region>] ...; graded <YYYY-MM-DD> on <commit>
//
// <path> is a repository path. `#<region>` limits the item to the lines between the markers
// `// graded-region:<region>:begin` and `// graded-region:<region>:end` in that file (for a call site inside a large
// shared file). The hash is over the listed items in the order written: for each item its name, a newline, its
// normalised text and a newline. Normalised = the lines the compiler holds code on (the file is parsed with the
// repository's TypeScript: see gradedSourceLines), each trimmed; a line with nothing but comment or white space is
// dropped, so a comment or formatting edit does not stale a grade and any change of code does.
//
// tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts recomputes the hash. A doc that still says
// "Evidence MET" while its graded source has changed fails the build: re-grade and write the new line, or change the
// doc to "Evidence NOT MET". Print a line with: node scripts/ops/horse-option-graded-code.mjs <item> [<item> ...]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/**
 * TYPESCRIPT IS LOADED WHEN A HASH IS COMPUTED, NEVER WHEN A TOOL STARTS (review31 on N08, 2026-12-26). The switch
 * tool, the error reader, the shadow watch, the preflight and the early check all import this file; with a static
 * import none of them started in a checkout without node_modules, and the switch tool is how an option is turned OFF
 * (which computes no graded hash). tests/unit/horseOpsToolsStartWithoutTypescript.test.ts holds it.
 */
let loadedTypescript = null;
function typescript() {
  if (loadedTypescript) return loadedTypescript;
  try {
    loadedTypescript = createRequire(import.meta.url)('typescript');
  } catch (e) {
    throw new Error(
      `the graded-code hash needs the repository's "typescript" package and it cannot be loaded here (${e?.code ?? e?.message ?? e}): run npm ci at the repository root. Turning an option off does not need it.`
    );
  }
  return loadedTypescript;
}

export const GRADED_CODE_UNPINNED_FILE = 'docs/horse-option-graded-code-unpinned.json';
const LINE =
  /^- Graded-Code: sha256 ([0-9a-f]{64}); files ([^;]+); graded (\d{4}-\d{2}-\d{2}) on ([0-9a-f]{7,40})\b.*$/m;
const PIN_ONLY_LINE =
  /^- Graded-Code:\s+files\s+([^;]+?)(?:;\s*graded\s+(\d{4}-\d{2}-\d{2})\s+on\s+([0-9a-f]{7,40}))?\s*$/m;
const ITEM_SPEC_RE = /^([^#@]+?)(?:#([^@]+))?(?:@([0-9a-f]+))?$/;

/**
 * Parse one Graded-Code item specification:
 *   - `path/to/file.ts`
 *   - `path/to/file.ts#regionOrSymbol`
 *   - `path/to/file.ts@<sha256_prefix>`
 *   - `path/to/file.ts#regionOrSymbol@<sha256_prefix>`
 * Throws if empty, malformed, or `@prefix` is shorter than 7 lowercase hex chars (or > 64).
 */
export function parseGradedItemSpec(rawItem) {
  const trimmed = String(rawItem ?? '').trim();
  if (!trimmed) throw new Error('empty Graded-Code item');
  if (trimmed.includes('@')) {
    const atIdx = trimmed.lastIndexOf('@');
    const prefix = trimmed.slice(atIdx + 1);
    if (!/^[0-9a-f]{7,64}$/.test(prefix)) {
      throw new Error(
        `graded item "${trimmed}" has an invalid @sha256 prefix "${prefix}" (expected 7..64 lowercase hex characters)`
      );
    }
  }
  const m = ITEM_SPEC_RE.exec(trimmed);
  if (!m) throw new Error(`malformed Graded-Code item "${trimmed}"`);
  const path = m[1].trim();
  const region = m[2] !== undefined ? m[2].trim() : undefined;
  const sha256Prefix = m[3] !== undefined ? m[3] : null;
  if (!path || (m[2] !== undefined && !region)) {
    throw new Error(`malformed Graded-Code item "${trimmed}"`);
  }
  const baseItem = region !== undefined ? `${path}#${region}` : path;
  return { raw: trimmed, baseItem, path, region, sha256Prefix };
}

/** Repository file path of a Graded-Code item (strips `#regionOrSymbol` and `@sha256Prefix`). */
export function gradedItemPath(rawItem) {
  const s = String(rawItem ?? '').trim();
  const noAt = s.includes('@') ? s.slice(0, s.lastIndexOf('@')) : s;
  return noAt.split('#')[0].trim();
}

/** How many lines of a doc start like a Graded-Code line (well formed or not). */
export function gradedCodeLineCount(text) {
  return (String(text ?? '').match(/^- Graded-Code:/gm) ?? []).length;
}

/**
 * The Graded-Code line of a doc: { sha256, items, graded, commit, pinOnly? }, or null when it has none, a malformed
 * one, or MORE THAN ONE. Supports both the canonical `sha256 <64hex>; files ...; graded YYYY-MM-DD on <commit>` form
 * (where items may also carry `@<sha256_prefix>`) and the per-item `files <path[#symbol]@prefix>, ...` form where
 * every item carries its own `@<sha256_prefix>`.
 */
export function parseGradedCode(text) {
  if (gradedCodeLineCount(text) > 1) return null;
  const str = String(text ?? '');
  const m = LINE.exec(str);
  if (m) {
    const items = m[2]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      for (const item of items) parseGradedItemSpec(item);
    } catch {
      return null;
    }
    return { sha256: m[1], items, graded: m[3], commit: m[4] };
  }
  const pm = PIN_ONLY_LINE.exec(str);
  if (pm) {
    const items = pm[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return null;
    try {
      const specs = items.map(parseGradedItemSpec);
      if (!specs.every((s) => s.sha256Prefix !== null)) return null;
    } catch {
      return null;
    }
    return {
      sha256: null,
      items,
      graded: pm[2] ?? 'pinned',
      commit: pm[3] ?? 'pinned',
      pinOnly: true,
    };
  }
  return null;
}

/** True when the doc carries a line that starts like a Graded-Code line (well formed or not). */
export function hasGradedCodeLine(text) {
  return /^- Graded-Code:/m.test(String(text ?? ''));
}

/**
 * (History: on 2026-12-26 a first repair kept the line rule and taught it that code behind a leading comment token is
 * code; the same day the rule was replaced by the parser below. docs/horse-root-causes.d/
 * a-change-to-graded-code-was-named-late-and-without-a-way-out.md has the three rounds.)
 */
/**
 * A LINE ENDS WHERE JAVASCRIPT SAYS IT ENDS (review29 round 2 / sat29, 2026-12-26).
 *
 * The source was split on "\n" only. ECMAScript ends a line, and with it a `//` comment, at a carriage return alone
 * and at U+2028 and U+2029 too. So `// note<CR>playersLeft = 1;` was ONE comment line to the hash and two lines, the
 * second of them code, to the compiler: it passed the hash, the law and the slot law, and changed what deriveContext
 * returned (the reviewer's N06, N07, N11, N12, N13, N23). None existed: 0 such characters in the 46 graded files.
 * Lines are now split exactly as the language's LineTerminator does: CR LF, CR, LF, U+2028, U+2029.
 * tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts also refuses any of the three unusual ones in a
 * file named on a Graded-Code line, so the two readings cannot differ again.
 */
export const SOURCE_LINE_END = /\r\n|[\r\n\u2028\u2029]/;
/** A carriage return that no line feed follows, U+2028 or U+2029: a line end an editor does not show as one. */
export const UNUSUAL_LINE_END = /\r(?!\n)|[\u2028\u2029]/;
export function splitSourceLines(text) {
  return String(text).split(SOURCE_LINE_END);
}

/**
 * THE HASH COVERS WHAT THE COMPILER TREATS AS CODE (n08, PLO lead-27, 2026-12-26).
 *
 * Until then "comment or code" was decided line by line from how a line starts, with a little state. Three review
 * rounds each found a line the rule read differently from the compiler, and the last family could not be closed by
 * another line rule:
 *   - GRADED CODE COMMENTED OUT. A line inside a block comment that did not start with a star was hashed as code (so
 *     that prose in old comments kept its hash). Putting a `/*` line before a graded line and a `*\/` line after it,
 *     or ONE added `/*` or `/**` line that the next JSDoc block closes, removed the line from the program and left the
 *     sha256 where it was (review29 N08, review31 V1 to V3).
 *   - a `//` line added inside a multi-line template literal was dropped as a comment while it changed the string;
 *   - `// *\/ code /*` inside a block comment that opened in the middle of a code line was dropped while `code` ran.
 * The file is now PARSED with the repository's own TypeScript (ts.createSourceFile; a scanner alone cannot tell a
 * regular expression from a division, and `/[/*]/` would open a comment for it). A character is code when it belongs
 * to a token of the syntax tree: an identifier, a keyword, a literal, a template part, punctuation. Comments, JSDoc
 * and white space belong to none. A LINE is hashed when it holds at least one character of a token:
 *   - the line is hashed trimmed, as before, trailing comment included (so every line the old rule hashed for a
 *     reason the compiler agrees with hashes to the same text);
 *   - a line that begins INSIDE a token (the later lines of a template literal) is hashed exactly as written, blank
 *     ones included: its white space is part of the string;
 *   - a line inside a block comment is never hashed, whatever it starts with: this is the one deliberate change of
 *     what is hashed, and it moves the hash of files that hold comment prose without leading stars.
 * A file that does not parse cannot be graded code: the item is an error (a doc that says MET over it is stale).
 * Only TypeScript / JavaScript and JSON files can be named on a line; any other extension is an error until this
 * function is taught its comments. A JSON file must be JSON to JSON.parse too (TypeScript accepts comments in it).
 *
 * THE PROPERTY (review31 on N08, 2026-12-26): TWO VERSIONS WITH THE SAME HASH HAVE THE SAME TOKENS. Choosing which
 * LINES to hash is not enough: a line is hashed with its comments, and one `/*` added above
 * `x = 2; /* note *\/ out.push(x);` comments out the front half of a line that still holds a token, so the same line
 * was hashed for another program (A1 to A5); and the trimmed first line of a template literal hid spaces that are in
 * the string (B1, B3). So the text to be hashed is READ BACK (`tokensOfHashedText`, a fixed function of that text
 * alone) and compared with the tokens the compiler holds for the lines it came from:
 *   - it gives the same tokens (every graded file today): the text is hashed as always. Then the tokens ARE a
 *     function of the hashed text, and equal text means equal tokens;
 *   - it does not (a comment or a string crosses the lines in a way the text does not show, or the reader is not
 *     clever enough): the tokens themselves are hashed, in a form no hashed text can take (gradedCodeHash).
 * Either way the hash determines the tokens, by construction and not by a list of cases. A token here is its text,
 * its class (template part, string, number, regular expression, JSX text, anything else) and whether a line ends
 * before it (`return` / value). For a whole file that is everything the parser reads except comments. For a region
 * it is the tokens between the markers; what stands outside is not in the hash, by design. Not covered: a comment
 * that instructs the compiler (`@jsx`, `@ts-nocheck`); no graded file is .tsx or .jsx.
 */
const SCRIPT_KINDS = [
  [/\.tsx$/, 'TSX'],
  [/\.jsx$/, 'JSX'],
  [/\.(ts|mts|cts)$/, 'TS'],
  [/\.(js|mjs|cjs)$/, 'JS'],
  [/\.json$/, 'JSON'],
];
function scriptKindOf(path) {
  const hit = SCRIPT_KINDS.find(([re]) => re.test(path));
  if (!hit)
    throw new Error(
      `${path}: only TypeScript, JavaScript and JSON files can be graded code (the hash reads comments with the TypeScript parser)`
    );
  return typescript().ScriptKind[hit[1]];
}

const LINE_END_BETWEEN = new RegExp(SOURCE_LINE_END.source);
/** Words after which a `/` opens a regular expression; after any other word it divides. */
const REGEX_AFTER = new Set(
  'return typeof case in of instanceof new delete void throw else do await yield'.split(' ')
);
function tokenClass(ts, kind) {
  const K = ts.SyntaxKind;
  if (kind >= K.NoSubstitutionTemplateLiteral && kind <= K.TemplateTail) return 'template';
  if (kind === K.StringLiteral) return 'string';
  if (kind === K.NumericLiteral || kind === K.BigIntLiteral) return 'number';
  if (kind === K.RegularExpressionLiteral) return 'regex';
  if (kind === K.JsxText || kind === K.JsxTextAllWhiteSpaces) return 'jsx';
  return '';
}
/**
 * [{ cls, text, start, end }] in source order -> [[cls, text, lineEndBefore]]. Two notes: CR LF and CR inside a
 * token are one line feed, as the language reads them in a template; and `>` characters that touch are one token
 * here (`>>`, `>=`): whether they close two type lists or shift is the parser's reading of the same tokens.
 */
function tokenStream(source, tokens) {
  const out = [];
  let end = -1;
  for (const t of tokens) {
    const text = t.text.replace(/\r\n?/g, '\n');
    const last = out[out.length - 1];
    if (last && t.start === end && last[0] === '' && /^>+$/.test(last[1]) && /^[>=]/.test(text))
      last[1] += text;
    else
      out.push([t.cls, text, out.length > 0 && LINE_END_BETWEEN.test(source.slice(end, t.start))]);
    end = t.end;
  }
  return out;
}
/**
 * The tokens a hashed text reads as: a fixed function of the text ALONE. It need not be right about every program
 * (a `/` after `)` is taken as a division): where it differs from the compiler the tokens are hashed instead.
 */
function tokensOfHashedText(text) {
  const ts = typescript();
  const K = ts.SyntaxKind;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const tokens = [];
  const braces = []; // true: this brace is a template's `${`
  let operand = false; // the token before ends a value: a `/` divides
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && !operand)
      kind = scanner.reScanSlashToken();
    if (kind === K.CloseBraceToken && braces.pop() === true) {
      kind = scanner.reScanTemplateToken(false);
      if (kind === K.TemplateMiddle) braces.push(true);
    } else if (kind === K.OpenBraceToken) braces.push(false);
    else if (kind === K.TemplateHead) braces.push(true);
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    const word = text.slice(start, end);
    tokens.push({ cls: tokenClass(ts, kind), text: word, start, end });
    if (kind === K.ExclamationToken) continue; // `x! / 2` divides, `!/re/` does not
    operand =
      (kind >= K.NumericLiteral && kind <= K.NoSubstitutionTemplateLiteral) ||
      kind === K.TemplateTail ||
      kind === K.PrivateIdentifier ||
      kind === K.CloseParenToken ||
      kind === K.CloseBracketToken ||
      kind === K.CloseBraceToken ||
      kind === K.PlusPlusToken ||
      kind === K.MinusMinusToken ||
      (kind >= K.Identifier && !REGEX_AFTER.has(word));
  }
  return tokenStream(text, tokens);
}

/**
 * EVERY BYTE OF A GRADED TABLE IS HELD (2026-12-28). A JSON file has no comments, so nothing may be added to it freely,
 * and the hash reads its lines trimmed: an empty line or another indentation did not move it. This is the one layout a
 * graded .json may have, the one Prettier writes: each line stands two spaces in for every bracket that is open there,
 * lines end in a line feed, none is empty, and one line feed ends the file. The white space is then a function of the
 * hashed lines, so any changed byte either moves the hash or is refused here, and no recorded hash moves. Returns the
 * number of the first line that is laid out otherwise, or null. `source` must already have passed JSON.parse.
 */
export function firstLineOutOfLayout(source) {
  // a lone carriage return ends a line for the hash too, and would read as the line feed it replaced (gate3 on #14873)
  const cr = source.indexOf('\r');
  if (cr >= 0) return source.slice(0, cr).split('\n').length;
  if (!source.endsWith('\n')) return source.split('\n').length;
  const lines = source.slice(0, -1).split('\n');
  let depth = 0;
  for (const [i, line] of lines.entries()) {
    const code = line.trim();
    // brackets inside strings are text
    const brackets = code.replace(/"(?:[^"\\]|\\.)*"/g, '').replace(/[^[\]{}]/g, '');
    const closedFirst = /^[\]}]*/.exec(brackets)[0].length;
    const indent = /^[\]}]/.test(code) ? depth - closedFirst : depth;
    if (code === '' || line !== ' '.repeat(2 * Math.max(0, indent)) + code) return i + 1;
    for (const b of brackets) depth += b === '[' || b === '{' ? 1 : -1;
  }
  return null;
}

/** [start, end) of every line of `text`, split where the language ends a line. */
function lineRanges(text) {
  const out = [];
  const re = new RegExp(SOURCE_LINE_END.source, 'g');
  let start = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, text.length]);
  return out;
}

/**
 * The lines of a source the compiler holds code on. Returns { lines: [{ n, text, code, blockComment }] } for EVERY
 * line (n from 0): `code` is true when the line holds a character of a token, `text` is what is hashed for it, and
 * `blockComment` is true when the line's first character that is not white space lies inside a block comment.
 * `tokensBetween(after, before)` gives the tokens of the lines between two line numbers. Throws when the file does not
 * parse or its type is not known.
 */
export function gradedSourceLines(text, path = 'source.ts') {
  const source = String(text);
  const kind = scriptKindOf(path);
  const ts = typescript();
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, kind);
  const errors = sf.parseDiagnostics ?? [];
  if (errors.length > 0) {
    const first = errors[0];
    const where = sf.getLineAndCharacterOfPosition(first.start ?? 0);
    throw new Error(
      `${path} does not parse (${errors.length} syntax error(s); first at line ${where.line + 1}: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}): a file the compiler refuses cannot be graded code`
    );
  }
  if (kind === ts.ScriptKind.JSON) {
    try {
      JSON.parse(source);
    } catch (e) {
      throw new Error(`${path} does not parse as JSON (${e.message}): it cannot be graded code`);
    }
  }
  // every token of the tree, in source order
  const tokens = [];
  const stack = [sf];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      continue;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      if (node.kind === ts.SyntaxKind.EndOfFileToken) continue;
      const start = node.getStart(sf, false);
      const end = node.getEnd();
      if (end > start) tokens.push([start, end, tokenClass(ts, node.kind)]);
      continue;
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  tokens.sort((a, b) => a[0] - b[0]);
  // block comments: scanned in the gaps between tokens, where only white space and comments can be
  const blocks = [];
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard);
  let from = 0;
  for (const [start, end] of [...tokens, [source.length, source.length]]) {
    if (start > from) {
      scanner.setText(source, from, start - from);
      for (let t = scanner.scan(); t !== ts.SyntaxKind.EndOfFileToken; t = scanner.scan())
        if (t === ts.SyntaxKind.MultiLineCommentTrivia)
          blocks.push([scanner.getTokenStart(), scanner.getTokenEnd()]);
    }
    from = Math.max(from, end);
  }
  const lines = [];
  let ti = 0;
  let bi = 0;
  lineRanges(source).forEach(([ls, le], n) => {
    while (ti < tokens.length && tokens[ti][1] <= ls) ti++;
    const token = ti < tokens.length && tokens[ti][0] < Math.max(le, ls + 1) ? tokens[ti] : null;
    const inside = token !== null && token[0] < ls && token[1] > ls;
    // an empty line holds code only when a token runs through it
    const code = token !== null && (inside || token[0] < le);
    const raw = source.slice(ls, le);
    let hashed = raw.trim();
    if (inside) hashed = token[1] <= le ? raw.trimEnd() : raw;
    const first = ls + (raw.length - raw.trimStart().length);
    while (bi < blocks.length && blocks[bi][1] <= first) bi++;
    const blockComment =
      !code && bi < blocks.length && blocks[bi][0] < first && first < blocks[bi][1];
    lines.push({ n, text: hashed, code, blockComment });
  });
  const lineBounds = lineRanges(source);
  /** The tokens on the lines after `after` and before `before`. */
  const tokensBetween = (after, before) => {
    const lo = after < 0 ? 0 : lineBounds[after][1];
    const hi = before >= lineBounds.length ? source.length : lineBounds[before][0];
    return tokenStream(
      source,
      tokens
        .filter(([a, b]) => a >= lo && b <= hi)
        .map(([a, b, cls]) => ({ cls, text: source.slice(a, b), start: a, end: b }))
    );
  };
  /** The tokens whose character range lies inside `[startOffset, endOffset)`. */
  const tokensInOffsetRange = (startOffset, endOffset) =>
    tokenStream(
      source,
      tokens
        .filter(([a, b]) => a >= startOffset && b <= endOffset)
        .map(([a, b, cls]) => ({ cls, text: source.slice(a, b), start: a, end: b }))
    );

  /**
   * Resolve a named AST symbol (`functionOrConstName` or `Container.memberName`) in `sf` to `[startOffset, endOffset)`.
   * Adjacent overload declarations + implementation of the same function or class method are grouped into one span.
   */
  const findSymbolOffsetRange = (symbolName) => {
    if (kind === ts.ScriptKind.JSON) return null;
    const matches = [];
    const propText = (nameNode) => {
      if (!nameNode) return null;
      if (
        ts.isIdentifier(nameNode) ||
        ts.isPrivateIdentifier(nameNode) ||
        ts.isStringLiteral(nameNode) ||
        ts.isNumericLiteral(nameNode)
      ) {
        return nameNode.text;
      }
      return null;
    };
    const recordGroup = (groupKey, qualifiedName, bareName, start, end) => {
      const prev = matches.length > 0 ? matches[matches.length - 1] : null;
      if (prev && prev.groupKey === groupKey) {
        prev.end = Math.max(prev.end, end);
      } else {
        matches.push({ groupKey, qualifiedName, bareName, start, end });
      }
    };
    const visitClassMembers = (clsName, members, scopePrefix) => {
      for (const member of members) {
        if (
          ts.isMethodDeclaration(member) ||
          ts.isPropertyDeclaration(member) ||
          ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member)
        ) {
          const mName = propText(member.name);
          if (!mName) continue;
          const qName = clsName ? `${clsName}.${mName}` : mName;
          const kindTag =
            ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)
              ? 'accessor'
              : 'member';
          recordGroup(
            `${scopePrefix}:${clsName ?? '<anon>'}:${kindTag}:${mName}`,
            qName,
            mName,
            member.getStart(sf, false),
            member.getEnd()
          );
        }
      }
    };
    const walkStatements = (stmts, scopePrefix) => {
      for (const stmt of stmts) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name) {
          const name = stmt.name.text;
          recordGroup(
            `${scopePrefix}:fn:${name}`,
            name,
            name,
            stmt.getStart(sf, false),
            stmt.getEnd()
          );
        } else if (
          (ts.isClassDeclaration(stmt) ||
            ts.isInterfaceDeclaration(stmt) ||
            ts.isTypeAliasDeclaration(stmt) ||
            ts.isEnumDeclaration(stmt)) &&
          stmt.name
        ) {
          const name = stmt.name.text;
          recordGroup(
            `${scopePrefix}:type:${name}`,
            name,
            name,
            stmt.getStart(sf, false),
            stmt.getEnd()
          );
          if (ts.isClassDeclaration(stmt)) {
            visitClassMembers(name, stmt.members, scopePrefix);
          }
        } else if (ts.isVariableStatement(stmt)) {
          const decls = stmt.declarationList.declarations;
          for (const decl of decls) {
            if (ts.isIdentifier(decl.name)) {
              const name = decl.name.text;
              const spanNode = decls.length === 1 ? stmt : decl;
              recordGroup(
                `${scopePrefix}:var:${name}`,
                name,
                name,
                spanNode.getStart(sf, false),
                spanNode.getEnd()
              );
              if (decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
                for (const prop of decl.initializer.properties) {
                  if (
                    ts.isMethodDeclaration(prop) ||
                    ts.isPropertyAssignment(prop) ||
                    ts.isGetAccessorDeclaration(prop) ||
                    ts.isSetAccessorDeclaration(prop)
                  ) {
                    const pName = propText(prop.name);
                    if (!pName) continue;
                    recordGroup(
                      `${scopePrefix}:obj:${name}.${pName}`,
                      `${name}.${pName}`,
                      pName,
                      prop.getStart(sf, false),
                      prop.getEnd()
                    );
                  }
                }
              }
            }
          }
        } else if (ts.isModuleDeclaration(stmt) && stmt.body && ts.isModuleBlock(stmt.body)) {
          const modName = propText(stmt.name) ?? 'module';
          walkStatements(stmt.body.statements, `${scopePrefix}.${modName}`);
        }
      }
    };
    walkStatements(sf.statements, 'root');
    const exactQualified = matches.filter((m) => m.qualifiedName === symbolName);
    if (exactQualified.length === 1) return [exactQualified[0].start, exactQualified[0].end];
    if (exactQualified.length > 1) {
      throw new Error(`graded symbol "${symbolName}" is declared more than once in ${path}`);
    }
    const byBare = matches.filter((m) => m.bareName === symbolName);
    if (byBare.length === 1) return [byBare[0].start, byBare[0].end];
    if (byBare.length > 1) {
      throw new Error(
        `graded symbol "${symbolName}" is declared more than once in ${path} (${byBare.map((m) => m.qualifiedName).join(', ')}); qualify as Container.${symbolName}`
      );
    }
    return null;
  };

  return { lines, lineBounds, tokensBetween, tokensInOffsetRange, findSymbolOffsetRange };
}

/** The hashed text of a whole source: its code lines, one per line. `path` says how to parse it (default: TypeScript). */
export function normaliseGradedSource(text, path = 'source.ts') {
  return gradedSourceLines(text, path)
    .lines.filter((l) => l.code)
    .map((l) => l.text)
    .join('\n');
}

/**
 * One item (`path`, `path#region`, `path#symbolName`, or with `@<sha256_prefix>`): { text, tokens }.
 * `text` is its normalised text; `tokens` is null when that text gives the item's tokens back (THE PROPERTY above),
 * else the tokens. Throws when the file, region/symbol, or `@sha256_prefix` does not match.
 */
export function gradedItem(item, read) {
  const { baseItem, path, region, sha256Prefix } = parseGradedItemSpec(item);
  const source = read(path);
  const { lines, lineBounds, tokensBetween, tokensInOffsetRange, findSymbolOffsetRange } =
    gradedSourceLines(source, path);
  if (path.endsWith('.json')) {
    const at = firstLineOutOfLayout(source);
    if (at !== null)
      throw new Error(
        `${path} is not laid out as a graded table is (line ${at}): two spaces for each open bracket, line feeds, no empty line and one line feed at the end. In a table every byte is held (npx prettier --write restores it)`
      );
  }
  const between = (from, to) => {
    const text = lines
      .filter((l) => l.code && l.n > from && l.n < to)
      .map((l) => l.text)
      .join('\n');
    const tokens = tokensBetween(from, to);
    const readBack = JSON.stringify(tokensOfHashedText(text)) === JSON.stringify(tokens);
    return { text, tokens: readBack ? null : tokens };
  };
  const betweenOffsets = (startOffset, endOffset) => {
    const startLine = lineBounds.findIndex(([, le]) => le > startOffset);
    let endLine = -1;
    for (let i = lineBounds.length - 1; i >= 0; i--) {
      if (lineBounds[i][0] < endOffset) {
        endLine = i;
        break;
      }
    }
    if (startLine < 0 || endLine < startLine) {
      return { text: '', tokens: null };
    }
    const tokens = tokensInOffsetRange(startOffset, endOffset);
    // Fast path: when no token outside [startOffset, endOffset) shares startLine or endLine, reuse exact line text.
    const fullLineTokens = tokensBetween(startLine - 1, endLine + 1);
    if (JSON.stringify(fullLineTokens) === JSON.stringify(tokens)) {
      return between(startLine - 1, endLine + 1);
    }
    const slicedLines = [];
    for (let n = startLine; n <= endLine; n++) {
      const [ls, le] = lineBounds[n];
      const segStart = Math.max(ls, startOffset);
      const segEnd = Math.min(le, endOffset);
      if (segEnd <= segStart) continue;
      const seg = source.slice(segStart, segEnd).trim();
      if (seg) slicedLines.push(seg);
    }
    const text = slicedLines.join('\n');
    const readBack = JSON.stringify(tokensOfHashedText(text)) === JSON.stringify(tokens);
    return { text, tokens: readBack ? null : tokens };
  };

  let body;
  if (region === undefined) {
    body = between(-1, lines.length);
  } else {
    const begin = `// graded-region:${region}:begin`;
    const end = `// graded-region:${region}:end`;
    // a marker is a line comment of its own: not text inside a string, and not a line of a block comment
    const marked = (marker) =>
      lines.filter((l) => !l.code && !l.blockComment && l.text === marker).map((l) => l.n);
    const as = marked(begin);
    const bs = marked(end);
    if (as.length > 0 || bs.length > 0) {
      if (
        as.length === 0 ||
        bs.length === 0 ||
        (as.length === 1 && bs.length === 1 && bs[0] <= as[0])
      )
        throw new Error(
          `graded region "${region}" not found (or empty) in ${path}: expected "${begin}" ... "${end}"`
        );
      if (as.length !== 1 || bs.length !== 1)
        throw new Error(`graded region "${region}" is marked more than once in ${path}`);
      body = between(as[0], bs[0]);
      if (body.text === '') throw new Error(`graded region "${region}" in ${path} holds no code`);
    } else {
      const symRange = findSymbolOffsetRange(region);
      if (!symRange) {
        throw new Error(
          `graded region or symbol "${region}" not found (or empty) in ${path}: expected "${begin}" ... "${end}" or AST symbol "${region}"`
        );
      }
      body = betweenOffsets(symRange[0], symRange[1]);
      if (body.text === '' && (!body.tokens || body.tokens.length === 0)) {
        throw new Error(`graded symbol "${region}" in ${path} holds no code`);
      }
    }
  }

  if (sha256Prefix !== null) {
    const itemSha = hashLoadedParts([[baseItem, body]], [baseItem]);
    if (!itemSha.startsWith(sha256Prefix)) {
      throw new Error(
        `graded item "${item}" changed: recorded @${sha256Prefix}, today @${itemSha.slice(0, sha256Prefix.length)} (${baseItem})`
      );
    }
  }
  return body;
}

/** The normalised text of one item. Two items with the same text can still hash differently: see gradedItem. */
export function gradedItemText(item, read) {
  return gradedItem(item, read).text;
}

/**
 * The hash of a line's items. The usual form is each item's name, a line feed, its text and a line feed. When one
 * item's text does not give its tokens back, or holds a line that is itself the name of an item (so the text would not
 * say where one item ends), the whole line is hashed as JSON of names, texts and tokens behind a NUL, a character no
 * item name starts with: neither form can be mistaken for the other.
 */
function hashLoadedParts(parts, itemNames) {
  const plain = parts.every(
    ([, { text, tokens }]) =>
      tokens === null && !text.split('\n').some((line) => itemNames.includes(line))
  );
  const h = createHash('sha256');
  if (plain) for (const [item, { text }] of parts) h.update(`${item}\n${text}\n`);
  else
    h.update(
      `\0graded-code-tokens\n${JSON.stringify(parts.map(([item, { text, tokens }]) => [item, text, tokens]))}`
    );
  return h.digest('hex');
}

/**
 * Single-item sha256 of `path` or `path#regionOrSymbol` (ignoring any trailing `@prefix` on the input).
 * Used for `@<sha256_prefix>` pins and `scripts/ops/horse-graded-code-hash.mjs`.
 */
export function gradedSingleItemHash(item, read) {
  const { baseItem } = parseGradedItemSpec(item);
  const body = gradedItem(baseItem, read);
  return hashLoadedParts([[baseItem, body]], [baseItem]);
}

/**
 * The hash of a line's items. The usual form is each item's canonical name (`path` or `path#regionOrSymbol`), a line
 * feed, its text and a line feed. When an item also carries `@<sha256_prefix>`, `gradedItem` verifies that single-item
 * prefix first, and hashes under `baseItem` so adding or checking `@prefix` is deterministic.
 */
export function gradedCodeHash(items, read) {
  const normalizedNames = items.map((i) => parseGradedItemSpec(i).baseItem);
  const parts = items.map((item, idx) => [normalizedNames[idx], gradedItem(item, read)]);
  return hashLoadedParts(parts, normalizedNames);
}

export const repoReader = (root) => (path) => readFileSync(join(root, path), 'utf8');

/**
 * The verdict for one doc: 'not_claimed' (the doc does not say Evidence MET), 'pinned' (MET and the line matches
 * today's source), 'stale' (MET, a line, and the source differs or cannot be read), 'unpinned' (MET and no line).
 */
export function gradedCodeStatus({ evidence, text, read }) {
  if (evidence !== 'met') return { status: 'not_claimed' };
  if (!hasGradedCodeLine(text)) return { status: 'unpinned' };
  const line = parseGradedCode(text);
  if (!line)
    return {
      status: 'stale',
      why:
        gradedCodeLineCount(text) > 1
          ? `the doc carries ${gradedCodeLineCount(text)} Graded-Code lines: one doc states one grade (keep the line of the grade the status paragraph claims)`
          : 'the Graded-Code line is malformed',
    };
  if (line.items.length === 0)
    return { status: 'stale', why: 'the Graded-Code line names no file' };
  let now;
  try {
    now = gradedCodeHash(line.items, read);
  } catch (e) {
    return { status: 'stale', why: String(e?.message ?? e) };
  }
  if (line.sha256 !== null && now !== line.sha256)
    return {
      status: 'stale',
      why: `graded source changed after the grade of ${line.graded} on ${line.commit}: recorded ${line.sha256.slice(0, 12)}, today ${now.slice(0, 12)} (${line.items.join(', ')})`,
    };
  return { status: 'pinned', line };
}

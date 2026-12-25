/**
 * THE READER BEHIND noDecisionReadsWhoIsAPerson.law.test.ts (2026-12-25, PLO lead-26 worker identity44).
 *
 * It reads one module with the TypeScript parser and returns every place that can learn whether a seat is a person or a
 * Horse. A renamed flag has to be read from somewhere, so the read itself is what is found, never the new name:
 *  - a name (variable, field, parameter, import) that says it: is_horse, isHuman, humanUserIds, has_human, isBot ...;
 *  - the same names in a string: a column of a query, a computed key;
 *  - a stand-in compared or looked up: the action origins only one of the two can produce, the words 'horse' / 'person' /
 *    'human' as a value (a table keyed by kind), the account's own age, name, club or bankroll read off a seat.
 * Comments are not code and are not read. Types are read too: a decision input that declares such a field is a door.
 */
import ts from 'typescript';

export interface IdentityUse {
  token: string;
  line: number;
}

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const HUMAN = new Set(['human', 'humans', 'bot', 'bots', 'npc', 'npcs']);
const KIND = new Set(['horse', 'horses', 'person', 'persons', 'people']);
const ASKS = new Set(['is', 'are', 'was', 'not', 'any', 'has', 'no']);
const OF_SEAT = new Set(['seat', 'seats', 'players', 'origins', 'participants', 'roster']);

/** Whether a name says who is a person and who is a Horse. The deciding Horse's own id (horseId) does not. */
export function namesWhoIsAPerson(name: string): boolean {
  const w = words(name);
  if (w.some((x) => HUMAN.has(x))) return true;
  for (let i = 0; i < w.length; i++) {
    if (!KIND.has(w[i]!)) continue;
    // isHorse, is_horse, notAPerson; a type guard such as isHorseDecisionStep names a record, not a seat
    if (i > 0 && ASKS.has(w[i - 1]!) && i === w.length - 1) return true;
    if (OF_SEAT.has(w[i + 1] ?? '') || (OF_SEAT.has(w[i - 1] ?? '') && i === w.length - 1))
      return true;
    if (w[i + 1] === 'or' || (i > 0 && w[i - 1] === 'or')) return true;
  }
  // the population a seat belongs to (opponentKind); an opponent memory's failure or knowledge kind is not a seat's
  return /opponent_kinds?(?:_|$)/.test(w.join('_'));
}

/** Origins of an action that only a person, or only a Horse, produces. */
const ORIGIN_STAND_INS = new Set(['horse_policy', 'horse_fallback', 'pre_action']);
const KIND_VALUES = new Set(['horse', 'person', 'human', 'bot']);
/** What an account carries that a public table does not show a decision: its name, age, club and bankroll source. */
const ACCOUNT_FIELDS = new Set([
  'username',
  'display_name',
  'displayname',
  'account_age',
  'accountage',
  'signup_at',
  'email',
  'club_id',
  'clubid',
  'bankroll_source',
  'bankrollsource',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `x.created_at` / `x.bankroll` is the account's only when x is a seat, a player or a profile (a hand has a time too). */
const OFF_AN_ACCOUNT =
  /(?:player|seat|seated|opp|opponent|profile|user|account|villain|bettor|raiser|p)\??$/i;
const COLUMN = /\b(?:is_horse|is_human|is_bot|has_human)\b/;

export function identityUsesOf(source: string, file = 'module.ts'): IdentityUse[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: IdentityUse[] = [];
  const add = (token: string, node: ts.Node): void => {
    out.push({ token, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return; // a use of the name is counted where it is used
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      if (namesWhoIsAPerson(node.text)) add(node.text, node);
      else if (
        ACCOUNT_FIELDS.has(node.text.toLowerCase()) &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node
      )
        add(node.text, node);
      else if (
        /^(?:created_?at|bankroll)$/i.test(node.text) &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node &&
        OFF_AN_ACCOUNT.test(node.parent.expression.getText(sf))
      )
        add(`account.${node.text}`, node);
    } else if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const t = node.text;
      if (UUID.test(t)) add('one account id', node);
      else if (t === 'player') {
        // an origin compared with it, or a list of origins; the word is also a source and a role elsewhere
        const p = node.parent;
        if (
          (ts.isBinaryExpression(p) && /origin/i.test(p.getText(sf))) ||
          (ts.isArrayLiteralExpression(p) && /pre_action|horse_policy/.test(p.getText(sf))) ||
          (ts.isCaseClause(p) && /origin/i.test(p.parent.parent.getText(sf).slice(0, 80)))
        )
          add(`'player'`, node);
      } else if (ORIGIN_STAND_INS.has(t) || KIND_VALUES.has(t)) add(`'${t}'`, node);
      else if (COLUMN.test(t)) add(`'${COLUMN.exec(t)![0]}'`, node);
      else if (/(?:^|\|)(?:horse|person|human)(?:\||$)/.test(t)) add(`'${t}'`, node);
      else if (
        !/\s/.test(t) &&
        t.length < 64 &&
        /[A-Za-z]/.test(t) &&
        !/[_:]seen$/.test(t) &&
        ts.isElementAccessExpression(node.parent) &&
        namesWhoIsAPerson(t)
      )
        add(`'${t}'`, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** token -> how many places of the module use it. */
export function identityCountsOf(source: string, file?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const u of identityUsesOf(source, file)) out[u.token] = (out[u.token] ?? 0) + 1;
  return out;
}

/**
 * Every field a module fills from who is a person: the key of an object literal, or a property assigned, whose value
 * reads such a name directly or through locals of the module. This is how a renamed flag reaches a decision from the
 * table that seats the players (`softSeats: seated.filter((p) => !p.is_horse)`).
 */
export function fieldsFilledFromIdentity(source: string, file = 'module.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const tainted = new Set<string>();
  const reads = (node: ts.Node): boolean => {
    let hit = false;
    const visit = (n: ts.Node): void => {
      if (hit) return;
      if (ts.isIdentifier(n) && (namesWhoIsAPerson(n.text) || (tainted.has(n.text) && !isKey(n))))
        hit = true;
      else ts.forEachChild(n, visit);
    };
    visit(node);
    return hit;
  };
  const isKey = (n: ts.Identifier): boolean =>
    (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) ||
    (ts.isPropertyAssignment(n.parent) && n.parent.name === n);
  // a function or a whole record is not a flag: its own fields are read one by one
  const isValue = (e: ts.Expression): boolean =>
    !ts.isArrowFunction(e) &&
    !ts.isFunctionExpression(e) &&
    !ts.isObjectLiteralExpression(e) &&
    !/\breturn\b|\bawait\b/.test(e.getText(sf)) &&
    e.getText(sf).length < 400;
  for (let before = -1; before !== tainted.size; ) {
    before = tainted.size;
    const visit = (n: ts.Node): void => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        isValue(n.initializer)
      )
        if (reads(n.initializer)) tainted.add(n.name.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && isValue(n.initializer) && reads(n.initializer))
      out.add(n.name.getText(sf));
    else if (
      ts.isShorthandPropertyAssignment(n) &&
      (tainted.has(n.name.text) || namesWhoIsAPerson(n.name.text))
    )
      out.add(n.name.text);
    else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left) &&
      reads(n.right)
    )
      out.add(n.left.name.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...out].sort();
}

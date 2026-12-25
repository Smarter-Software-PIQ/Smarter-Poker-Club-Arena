/**
 * MONEY POPUPS HOLD THEIR ACTIONS (2026-12-24).
 *
 * A popup whose WHOLE card scrolls takes its buttons away with its rows. That
 * is how Sign Up hid Confirm and how Request Cashout opened with both buttons
 * below the fold on every screen measured. `sc-held` (SpadeConsole.css) holds
 * the head and the foot and scrolls only the rows between.
 *
 * tests/e2e/css/moneyPopupCases.ts measures the real popups in Chromium and
 * WebKit. This law stops the next one: it reads the syntax tree and each file's
 * own stylesheets, so a comment or a string cannot satisfy it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

/** The frames whose foot carries a popup's buttons. */
const HOLDS_PLATES = new Set(['SpadeConsole', 'CashierDialogFrame']);

/** Hold their head and foot by a rule of their own, or move no money or entry. */
const NOT_THIS_RULE = new Set([
  // Held by signUpDialog.css; measured by signUpConfirmStaysInViewCases.ts.
  'src/components/tournament/signUpDialog.tsx',
  // Sheets that scroll as one page, buttons at the end of the form.
  'src/components/modals/CompleteProfileModal.tsx',
  'src/components/modals/FindPlayerModal.tsx',
  'src/components/modals/JoinClubModal.tsx',
  'src/components/table/HandHistoryPanel.tsx',
  'src/components/lightning/LightningSessionSummary.tsx',
  'src/components/notifications/FirstRunPushPrompt.tsx',
  'src/components/social/PlayerBlockModal.tsx',
  'src/components/table/GameRulesModal.tsx',
  'src/components/table/SettingsPanel.tsx',
]);

/** Classes whose own box scrolls everything in it, from one stylesheet. */
export function scrollingBoxes(css: string): Set<string> {
  const found = new Set<string>();
  postcss.parse(css).walkRules((rule) => {
    let scrolls = false;
    rule.walkDecls(/^overflow(-y)?$/, (decl) => {
      if (/\b(auto|scroll)\b/.test(decl.value)) scrolls = true;
    });
    if (!scrolls) return;
    for (const selector of rule.selectors) {
      const target =
        selector
          .trim()
          .split(/[\s>+~]+/)
          .pop() ?? '';
      for (const name of target.match(/\.[\w-]+/g) ?? []) found.add(name.slice(1));
    }
  });
  return found;
}

/** `{...(ready ? { plates: ... } : {})}` hands plates over too. */
const namesProperty = (node: ts.Node, name: string): boolean =>
  (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === name) ||
  (ts.forEachChild(node, (child) => namesProperty(child, name) || undefined) ?? false);

/** Every box that directly holds a console with plates, with its class names. */
export function plateBoxes(source: string): { line: number; classes: string[] }[] {
  const file = ts.createSourceFile(
    'x.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const boxes: { line: number; classes: string[] }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && /^[a-z]/.test(node.openingElement.tagName.getText(file))) {
      const holds = node.children.some((child) => {
        const open = ts.isJsxElement(child)
          ? child.openingElement
          : ts.isJsxSelfClosingElement(child)
            ? child
            : null;
        return (
          HOLDS_PLATES.has(open?.tagName.getText(file) ?? '') &&
          open.attributes.properties.some((p) =>
            ts.isJsxAttribute(p)
              ? p.name.getText(file) === 'plates'
              : namesProperty(p.expression, 'plates')
          )
        );
      });
      const className = node.openingElement.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === 'className'
      );
      if (holds && className?.initializer) {
        const classes: string[] = [];
        const names = (n: ts.Node): void => {
          if (ts.isPropertyAccessExpression(n)) classes.push(n.name.text);
          else if (
            ts.isStringLiteralLike(n) ||
            ts.isTemplateHead(n) ||
            ts.isTemplateMiddleOrTemplateTail(n)
          )
            classes.push(...n.text.split(/\s+/).filter(Boolean));
          ts.forEachChild(n, names);
        };
        names(className.initializer);
        boxes.push({
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          classes,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return boxes;
}

const sheetsOf = (path: string, source: string) =>
  [...source.matchAll(/^import\s+(?:[\w*{} ,]+\s+from\s+)?['"](\.[^'"]+\.css)['"]/gm)]
    .map((m) => read(resolve(root, dirname(path), m[1])))
    .join('\n');

const offenders = (path: string, source: string, css: string) => {
  const scrolling = scrollingBoxes(css);
  return plateBoxes(source)
    .filter((b) => !b.classes.includes('sc-held') && b.classes.some((c) => scrolling.has(c)))
    .map((b) => `${path}:${b.line} ${b.classes.join(' ')}`);
};

describe('money popups hold their actions', () => {
  const files = readdirSync(resolve(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.tsx'))
    .map((path) => `src/${path}`)
    .filter((path) => [...HOLDS_PLATES].some((tag) => read(path).includes(`<${tag}`)));

  it('no console with buttons sits in a box that scrolls them away', () => {
    expect(files.length).toBeGreaterThan(30);
    const found = files
      .filter((path) => !NOT_THIS_RULE.has(path))
      .flatMap((path) => {
        const source = read(path);
        return offenders(path, source, sheetsOf(path, source));
      });
    expect(found, 'Put sc-held on the box and drop its own overflow').toEqual([]);
  });

  it.each([
    // Request Cashout left this list on 2026-12-24: it is a page now, held by
    // tests/request-cashout-is-a-page.law.test.ts.
    ['src/components/wallet/DepositWithdrawModal.tsx', 'modal', 1],
    ['src/components/wallet/ChipMintModal.tsx', 'cmm-panel', 1],
    ['src/components/wallet/DisputeSubmitModal.tsx', 'modal', 1],
    ['src/components/table/TimeBankStoreModal.tsx', 'tbs-dialog', 1],
    ['src/components/table/HitRunLeaveConfirm.tsx', 'hit-run-confirm__dialog', 1],
    ['src/components/security/SecondFactorDialog.tsx', 'second-factor-dialog', 1],
    ['src/components/tournament/maintenanceBreakDialog.tsx', 'maint-break-dialog-modal', 1],
    ['src/pages/TablePage.tsx', 'seat-buyin-confirm__card', 1],
    ['src/components/wallet/WalletCashierModal.tsx', 'cbc-panel', 1],
    ['src/components/wallet/DiamondWalletModal.tsx', 'dwc', 1],
    ['src/components/wallet/WalletDesk.tsx', 'cbc-panel', 1],
    ['src/components/union/UnionWalletModal.tsx', 'uwm-dialog', 1],
  ])('%s holds .%s', (path, name, atLeast) => {
    const boxes = plateBoxes(read(path)).filter((b) => b.classes.includes(name));
    expect(boxes.length).toBeGreaterThanOrEqual(atLeast);
    expect(boxes.filter((b) => !b.classes.includes('sc-held'))).toEqual([]);
  });

  it('every Cashier trade dialog is held, or is one of the two forms that hold themselves', () => {
    const file = ts.createSourceFile(
      'p.tsx',
      read('src/pages/CashierTradePage.tsx'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const dialogs: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxAttribute(node) && node.name.getText(file) === 'className') {
        const text = node.initializer?.getText(file) ?? '';
        if (/styles\.consoleDialog\b/.test(text)) dialogs.push(text);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(dialogs.length).toBeGreaterThanOrEqual(6);
    expect(
      dialogs.filter(
        (text) => !/'sc-held'| sc-held`|styles\.(formDialog|actionsDialog)\b/.test(text)
      )
    ).toEqual([]);

    // The forms keep Cancel and Send on the dialog's bottom edge, on every screen.
    const controls: Record<string, string> = {};
    postcss.parse(read('src/components/wallet/CashierActions.module.css')).each((node) => {
      if (node.type === 'rule' && node.selector === '.formControls')
        node.walkDecls((d) => void (controls[d.prop] = d.value));
    });
    expect(controls).toMatchObject({ position: 'sticky', bottom: '0' });
  });

  it('the shared rule holds the head and foot and scrolls only the rows, on every screen', () => {
    const rules = new Map<string, Record<string, string>>();
    postcss.parse(read('src/components/console/SpadeConsole.css')).each((node) => {
      // Top level only: inside a media block it would hold on some screens.
      if (node.type !== 'rule' || !node.selector.startsWith('.sc-held')) return;
      const decls: Record<string, string> = {};
      node.walkDecls((d) => void (decls[d.prop] = d.value));
      rules.set(node.selector, decls);
    });
    expect(rules.get('.sc-held.sc-held.sc-held')).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      'max-height': '100%',
      overflow: 'visible',
    });
    expect(rules.get('.sc-held.sc-held > .sc > :is(.sc__head, .sc__foot)')).toEqual({
      flex: 'none',
    });
    expect(rules.get('.sc-held.sc-held > .sc > .sc__body')).toMatchObject({
      'min-height': '0',
      overflow: 'hidden auto',
    });
  });

  it('catches the shape that hid Request Cashout, and a comment does not excuse it', () => {
    const css = '.cashout-modal { max-height: 100%; overflow: visible auto; }';
    const bad = `const a = <div className="cashout-modal">{/* sc-held */}<SpadeConsole plates={p}>x</SpadeConsole></div>;`;
    expect(offenders('x', bad, css)).toHaveLength(1);
    expect(offenders('x', bad.replace('"cashout-modal"', '"cashout-modal sc-held"'), css)).toEqual(
      []
    );
  });
});

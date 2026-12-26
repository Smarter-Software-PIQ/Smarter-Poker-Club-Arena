/**
 * LAW: PROMO SCREENS SAY PLAY NOW AND CASH OUT, NEVER UNLOCK (Dan 2026-12-25).
 *
 * Free chips are the player's to play from the first second. The rule is only
 * about cashing out: 4x in fees, then 2x of the winnings, 14 days after signup.
 * "Unlock" says the chips are kept from him, and the part-at-a-time words
 * describe steps that no longer exist. Every string and piece of JSX text in a
 * promo, cash out, cashier or wallet file is read, so a new file is covered.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const IN_SCOPE =
  /(promo|cash-?out|cashier|wallet|freeroll|sendKind|FollowUp|AddOnModal)[^/]*\.tsx?$/i;
const RETIRED = /unlock|\bquarter|\d+% at a time|little at a time|every \S+ in fees/i;

/** Whole files a player never reads as an offer or a balance, or that move with another record. */
const ALLOWED_FILES: Record<string, string> = {
  'src/components/legal/promoPlayThroughTerms.ts': 'Terms: its words move with TERMS_REVISION',
  'src/components/club/MemberPromoPlayThrough.tsx': 'operator: the owner override',
  'src/components/promo/OperatorPromoHealthCard.tsx': 'operator: the club promo report',
};
/** Exact words about something other than promo chips, or an operator-only refusal. */
const ALLOWED_WORDS: Record<string, string[]> = {
  'src/components/lobby/ClubPromotions.tsx': [
    'Unlock Badges And Streak Milestones. Select Badges Pay Diamonds',
  ],
  'src/components/wallet/DiamondWalletModal.tsx': ['Feature Unlock'],
  'src/pages/PlayerWalletPage.tsx': ['Milestones, Badges, And Unlock Progress.'],
  'src/services/PromoPlayThroughService.ts': [
    'A Member And An Unlock Reason Are Required',
    'Promo Unlock Could Not Be Confirmed',
  ],
};

function words(path: string, source: string): string[] {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      found.push(node.text.replace(/\s+/g, ' ').trim());
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
const retired = (path: string, source: string) =>
  words(path, source).filter((w) => RETIRED.test(w) && !ALLOWED_WORDS[path]?.includes(w));

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter((path) => IN_SCOPE.test(path));

describe('promo screens say play now and cash out', () => {
  it('no player-facing promo file uses the retired words', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'src/components/wallet/CashoutRequestModal.tsx',
        'src/components/wallet/PromoPlayThroughProgress.tsx',
        'src/components/legal/PromoChipRulesLink.tsx',
        'src/components/promo/PromoExpiryBanner.tsx',
        'src/lib/promoCampaigns.ts',
        'src/lib/freerollPromoDisclosure.ts',
        'src/pages/legal/PromoChipRulesPage.tsx',
        'src/services/CashoutService.ts',
      ])
    );
    const said = files
      .filter((path) => !ALLOWED_FILES[path])
      .flatMap((path) =>
        retired(path, readFileSync(resolve(ROOT, path), 'utf8')).map((w) => `${path}: ${w}`)
      );
    expect(said).toEqual([]);
  });

  it('catches the words it replaces, and leaves code and comments alone', () => {
    const old = [
      "const a = 'Free Chips. The Player Unlocks Them By Paying Fees.';",
      'const b = <small>When Your Chips Unlock</small>;',
      'const c = <p>{x} More In Fees Unlocks All {y}</p>;',
      'const d = `5% At A Time. At ${n} In Fees`;',
      "const e = 'Promo Chips That Unlock A Quarter At A Time';",
      'const f = <b>Every 5 In Fees Frees 1.25</b>;',
    ];
    for (const line of old) expect(retired('x.tsx', line), line).toHaveLength(1);
    expect(retired('x.tsx', '// unlocks a quarter\nconst unlock = row.unlocked;')).toEqual([]);
  });

  it('the messages the database writes keep to the same words', () => {
    // A refusal or a notice reaches the player exactly as its migration wrote it.
    const dir = resolve(ROOT, 'supabase/migrations');
    const said = readdirSync(dir)
      .filter(
        (f) => (f >= '20261226' || f.startsWith('20261225162013')) && /promo|cash_?out/.test(f)
      )
      .flatMap((f) =>
        readFileSync(resolve(dir, f), 'utf8')
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('--') && /'[^']*\bUnlock[^']*'/.test(line))
          .map((line) => `${f}: ${line.trim()}`)
      );
    expect(said).toEqual([]);
  });

  it('every exception still exists and is still needed', () => {
    for (const path of Object.keys(ALLOWED_FILES))
      expect(retired(path, readFileSync(resolve(ROOT, path), 'utf8')), path).not.toEqual([]);
    for (const [path, allowed] of Object.entries(ALLOWED_WORDS))
      expect(words(path, readFileSync(resolve(ROOT, path), 'utf8'))).toEqual(
        expect.arrayContaining(allowed)
      );
  });
});

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SRC_DIR = join(ROOT, 'src');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walkTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('Cashier wallet operation lifecycle law', () => {
  const callers = walkTsFiles(SRC_DIR)
    .filter((file) => !file.endsWith('CashierWalletRecovery.ts'))
    .map((file) => ({
      rel: relative(ROOT, file),
      source: readFileSync(file, 'utf8'),
    }))
    .filter(({ source }) => source.includes('reserveCashierWalletOperation('));

  it('finds all production callers of reserveCashierWalletOperation', () => {
    expect(callers.map((c) => c.rel).sort()).toEqual([
      'src/components/wallet/WalletCashierModal.tsx',
      'src/pages/CashierPage.tsx',
      'src/pages/CashierTradePage.tsx',
    ]);
  });

  it('every reserveCashierWalletOperation call site clears on definitive refusal and releases in-flight in finally', () => {
    for (const { rel, source } of callers) {
      const reserveMatches = [...source.matchAll(/reserveCashierWalletOperation\s*\(/g)];
      expect(reserveMatches.length, `${rel} must have at least one reservation`).toBeGreaterThan(0);

      for (let i = 0; i < reserveMatches.length; i++) {
        const start = reserveMatches[i].index!;
        const nextStart =
          i + 1 < reserveMatches.length ? reserveMatches[i + 1].index! : source.length;
        // Bound the inspection window to this reservation's handler (up to the next reservation or 10000 chars).
        const slice = source.slice(start, Math.min(nextStart, start + 10000));

        expect(
          slice,
          `${rel} reservation #${i + 1} must close the journal entry on definitive refusal (success === false)`
        ).toMatch(/success\s*===\s*false[\s\S]{0,180}clearCashierWalletOperation\s*\(/);

        expect(
          slice,
          `${rel} reservation #${i + 1} must release the in-flight wire guard in a finally block`
        ).toMatch(/finally\s*\{[\s\S]{0,200}releaseCashierWalletOperationInFlight\s*\(/);
      }
    }
  });
});

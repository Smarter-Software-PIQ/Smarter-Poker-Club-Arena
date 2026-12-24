import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { liftFunction } from './helpers/liftFunction';

const tablePage = readFileSync('src/pages/TablePage.tsx', 'utf8');

function functionWindow(start: string, end: string): string {
  const from = tablePage.indexOf(start);
  const to = tablePage.indexOf(end, from + start.length);
  expect(from, `${start} was not found`).toBeGreaterThan(-1);
  expect(to, `${end} was not found after ${start}`).toBeGreaterThan(from);
  return tablePage.slice(from, to);
}

describe('Insurance human-path recovery', () => {
  it('retires the prior offer and its deadline when a replacement has unreadable equity', () => {
    const body = functionWindow('if (equityPercent === null)', '// Map server offer format');
    expect(body).toContain('setInsuranceOffer(null)');
    expect(body).toContain('setShowInsurance(false)');
    expect(body).toContain("prev?.kind === 'insurance' ? null : prev");
    expect(body).toMatch(/reportError[\s\S]*return;/);
  });
  /* THE REAL HANDLERS RUN (2026-12-24). These two read the order of words in
     the source, which a handler that never awaits its answer also passes. */
  const PAGE = 'src/pages/TablePage.tsx';
  const press = (name: string, answer: unknown, tableId: string | null = 'table-1') => {
    const seen: string[] = [];
    const scope = {
      tableId,
      insuranceOffer: { maxCoverage: 300 },
      respondToInsurance: vi.fn(async () => {
        await new Promise((done) => setTimeout(done, 5));
        seen.push('answered');
        return answer;
      }),
      setShowInsurance: vi.fn((open: boolean) => seen.push(open ? 'opened' : 'closed')),
      reportError: vi.fn(),
      toast: { error: vi.fn() },
    };
    return { seen, scope, run: liftFunction<(n?: number) => Promise<boolean>>(PAGE, name, scope) };
  };

  it.each(['handleInsuranceAccept', 'handleInsuranceEvCashout'])(
    '%s closes the offer only after the server accepts it',
    async (name) => {
      const { seen, run } = press(name, { success: true });
      expect(await run()).toBe(true);
      expect(seen).toEqual(['answered', 'closed']);
    }
  );

  it.each(['handleInsuranceAccept', 'handleInsuranceEvCashout'])(
    '%s leaves a refused offer on screen and says why',
    async (name) => {
      const { seen, scope, run } = press(name, { success: false, error: 'Offer Expired' });
      expect(await run()).toBe(false);
      expect(seen).toEqual(['answered']);
      expect(scope.toast.error).toHaveBeenCalledWith('Offer Expired');
    }
  );

  it('buys the coverage the slider showed, and asks for cashout by name', async () => {
    const accept = press('handleInsuranceAccept', { success: true });
    await accept.run(100);
    expect(accept.scope.respondToInsurance).toHaveBeenCalledWith('table-1', 'accept', 33.33);
    const cashout = press('handleInsuranceEvCashout', { success: true });
    await cashout.run();
    expect(cashout.scope.respondToInsurance).toHaveBeenCalledWith('table-1', 'cashout');
  });
});

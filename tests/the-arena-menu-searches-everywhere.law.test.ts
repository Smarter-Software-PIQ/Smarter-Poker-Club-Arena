import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const menu = readFileSync('src/components/navigation/HamburgerMenu.tsx', 'utf8');

describe('the Arena menu searches everywhere', () => {
  const start = menu.indexOf('data-search-everywhere');
  const block = menu.slice(
    menu.lastIndexOf('{!inTabLobbyActive', start),
    menu.indexOf('</button>', start)
  );

  it('opens the one World Hub search, through the shared way out of the Arena', () => {
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("leaveForHub('/hub?panel=search')");
    expect(block).toContain('Search Everywhere');
  });

  it('is never offered beside a live table, because it leaves the Arena', () => {
    expect(block).toMatch(/^\{!inTabLobbyActive && canWatchTutorial\(location\.pathname\) && \(/);
    const guard = readFileSync('src/lib/pokerTutorial.ts', 'utf8');
    expect(guard).toMatch(/caLiveTables\) > 0/);
    expect(guard).toMatch(/\^\\\/table/);
  });
});

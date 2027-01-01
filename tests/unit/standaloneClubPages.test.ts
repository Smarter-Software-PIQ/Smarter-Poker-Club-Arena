import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NOT_THE_OWNERS,
  OWNER_PAGES,
  openOwnerPages,
  pageProblems,
  stillLoading,
} from '../../scripts/ci/standalone-club-pages.mjs';

describe('the club certificate opens every page of a club', () => {
  it('knows every club address the app has, and no other', () => {
    const routes = [
      ...readFileSync('src/App.tsx', 'utf8').matchAll(/path="([^"]*:clubId[^"]*)"/g),
    ].map((match) => match[1]);
    const known = [
      ...OWNER_PAGES.map((page) => (page.full ? page.full.slice(1) : `clubs/:clubId${page.path}`)),
      ...Object.keys(NOT_THE_OWNERS),
    ];
    expect([...known].sort()).toEqual([...new Set(routes)].sort());
  });

  const fine = {
    path: '/members',
    leads: undefined,
    landed: '/members',
    headings: ['Player Management'],
    text: 'Player Management '.repeat(20),
    loading: null as string | null,
    failed: [] as string[],
    crashes: [] as string[],
  };
  it('passes a page that opened, and one that leads elsewhere on purpose', () => {
    expect(pageProblems(fine)).toEqual([]);
    expect(pageProblems({ ...fine, path: '/dashboard', leads: '/data', landed: '/data' })).toEqual(
      []
    );
    expect(pageProblems({ ...fine, leads: null, landed: 'https://elsewhere' })).toEqual([]);
  });
  it.each([
    ['sent the owner away', { landed: '' }],
    ['never finished', { loading: 'Loading Members...' }],
    ['is blank', { headings: [], text: '' }],
    ['shows an error', { text: 'Members Could Not Be Loaded' }],
    ['hides a failed request', { failed: ['403 POST /rest/v1/rpc/x'] }],
    ['crashed', { crashes: ['x is not a function'] }],
  ])('names a page that %s', (_what, change) => {
    expect(pageProblems({ ...fine, ...change })).toHaveLength(1);
  });

  it('takes a drawn game, and a refusal that is right for a test account', () => {
    expect(pageProblems({ ...fine, headings: [], text: '25 Diamonds', drawn: true })).toEqual([]);
    const failed = ['403 POST /rest/v1/rpc/x'];
    expect(pageProblems({ ...fine, failed, refused: failed })).toEqual([]);
  });

  it('knows a title from a page that is still waiting', () => {
    expect(stillLoading('Opening Welcome Package\n' + 'x'.repeat(50))).toBe(null);
    expect(stillLoading('Opening The Table…\n' + 'x'.repeat(50))).toBe('Opening The Table…');
    expect(stillLoading('Members\nLoading Members\n' + 'x'.repeat(50))).toBe('Loading Members');
    expect(stillLoading('CHECKING\n0\n' + 'x'.repeat(50))).toBe(null);
    expect(stillLoading('')).toBe('a blank page');
  });

  /** A browser whose app puts this name in the address of every club page. */
  const visit = async (nameFor: (visit: number) => string) => {
    let url = '';
    let visits = 0;
    const locator = {
      innerText: async () => fine.text,
      allInnerTexts: async () => ['T'],
      count: async () => 9,
    };
    const seen = await openOwnerPages({
      page: {
        on: () => {},
        goto: async (to: string) => void (url = to.replace('/the-id', `/${nameFor(visits++)}`)),
        waitForTimeout: async () => {},
        locator: () => locator,
        url: () => url,
      },
      origin: 'https://x',
      clubId: 'the-id',
      ids: {},
      pages: [{ path: '' }, { path: '/members' }],
    });
    return seen.flatMap((page: { problems: string[] }) => page.problems);
  };
  it("knows the club by its short name, and another club's page for what it is", async () => {
    expect(await visit(() => 'my-club-12345')).toEqual([]);
    expect(await visit((n) => (n ? 'other-club' : 'my-club-12345'))).toHaveLength(1);
  });

  it('fails the run for a page with a fault', () => {
    const source = readFileSync('scripts/ci/standalone-club-case.mjs', 'utf8');
    expect(source).toMatch(/opened without a fault`,\s*!wrong\.length,/);
    expect(source).not.toContain('PAGES_ARE_JUDGED');
  });
});

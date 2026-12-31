import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NOT_THE_OWNERS,
  OWNER_PAGES,
  pageProblems,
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
    loading: false,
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
    ['never finished', { loading: true }],
    ['is blank', { headings: [], text: '' }],
    ['shows an error', { text: 'Members Could Not Be Loaded' }],
    ['hides a failed request', { failed: ['403 POST /rest/v1/rpc/x'] }],
    ['crashed', { crashes: ['x is not a function'] }],
  ])('names a page that %s', (_what, change) => {
    expect(pageProblems({ ...fine, ...change })).toHaveLength(1);
  });
});

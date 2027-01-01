import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { VISITS, playedDuring, visit } from '../../scripts/ci/check-club-pages.mjs';
import {
  NOT_THE_OWNERS,
  OWNER_PAGES,
  openOwnerPages,
  pageProblems,
  playerPageProblems,
  signedInPage,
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
        getByRole: () => ({ isVisible: async () => false }),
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

describe('every app update opens every club page', () => {
  const workflow = readFileSync('.github/workflows/club-pages-after-publish.yml', 'utf8');
  it('follows a publish that succeeded, one at a time, and alerts a fault that repeats', () => {
    const wf = parse(workflow);
    const publisher = parse(readFileSync('.github/workflows/publish-club-arena.yml', 'utf8'));
    expect(wf.on.workflow_run).toEqual({
      workflows: [publisher.name],
      types: ['completed'],
      branches: ['main'],
    });
    expect(Object.keys(wf.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
    expect(String(wf.jobs.pages.if)).toContain("workflow_run.conclusion == 'success'");
    expect(wf.jobs.pages.concurrency).toEqual({
      group: 'club-pages-after-publish',
      'cancel-in-progress': false,
    });
    expect(workflow).toContain('WORKFLOW_FILE: club-pages-after-publish.yml');
    expect(workflow).toContain('ALERT_SOURCE: club-arena.club-pages-after-publish');
  });

  it('looks as the owner on a phone and a desktop, and as a player', () => {
    expect(VISITS.map(({ who, size }) => `${who} ${size}`)).toEqual([
      'Owner phone',
      'Owner desktop',
      'A phone',
    ]);
    // It only looks: no door that changes anything, and none of the engine's.
    const source = readFileSync('scripts/ci/check-club-pages.mjs', 'utf8');
    expect(source.match(/svcRpc\('(\w+)'/g)).toEqual(["svcRpc('fn_platform_frozen'"]);
    expect(source).not.toMatch(/\brpc\(|engine\(|method: '/);
  });

  it('counts a fault only when it is there the second time', async () => {
    const pages = [{ path: '/a' }, { path: '/b' }, { path: '/c' }];
    const asked: string[][] = [];
    const wrong = await visit({
      pages,
      open: async (list: Array<{ path: string }>) => {
        asked.push(list.map((page) => page.path));
        const bad = asked.length === 1 ? ['/a', '/b'] : ['/b'];
        return list.map(({ path }) => ({
          name: path,
          problems: bad.includes(path) ? ['it is empty'] : [],
          headings: [],
        }));
      },
    });
    expect(asked).toEqual([
      ['/a', '/b', '/c'],
      ['/a', '/b'],
    ]);
    expect(wrong.map((page: { name: string }) => page.name)).toEqual(['/b']);
  });

  it('does not blame a page for a table its own player was sitting at', async () => {
    const since = Date.parse('2027-01-01T12:18:00Z');
    const asked: string[] = [];
    const answer = (rows: unknown) => async (path: string) => {
      asked.push(path);
      return rows;
    };
    const ask = (svc: (path: string) => Promise<unknown>) =>
      playedDuring({ svc, userId: 'player-a', since });
    expect(await ask(answer([{ table_id: 't' }]))).toBe(true);
    expect(await ask(answer([]))).toBe(false);
    // Could not be read: the fault stands.
    expect(await ask(answer({ message: 'permission denied' }))).toBe(false);
    expect(await ask(() => Promise.reject(new Error('fetch failed')))).toBe(false);
    // Still seated, or got up after the look began; and a chair left over from another day never counts.
    expect(asked[0]).toContain('user_id=eq.player-a');
    expect(asked[0]).toContain('or=(left_at.is.null,left_at.gte.2027-01-01T12:18:00.000Z)');
    expect(asked[0]).toContain('joined_at=gte.2027-01-01T10:43:00.000Z');

    const source = readFileSync('scripts/ci/check-club-pages.mjs', 'utf8');
    expect(source).toMatch(/\(busy \? playing : wrong\)\.push\(/);
    // A real fault still fails the run, whatever the other account was doing.
    expect(source.indexOf('if (wrong.length)')).toBeLessThan(source.indexOf('if (playing.length)'));
  });

  it('lets a page tell a player it is not his, and nothing worse', () => {
    const seen = {
      path: '/anti-cheat',
      landed: '/anti-cheat',
      headings: ['Anti-Cheat'],
      text: 'You Do Not Have Access To This Page '.repeat(9),
      loading: null,
      failed: [] as string[],
      crashes: [] as string[],
    };
    expect(playerPageProblems(seen)).toEqual([]);
    expect(playerPageProblems({ ...seen, landed: '' })).toEqual([]);
    expect(playerPageProblems({ ...seen, landed: '/invite/club' })).toEqual([]);
    for (const change of [
      { text: 'Members Could Not Be Loaded '.repeat(9) },
      { loading: 'Loading...' },
      { headings: [], text: '' },
      { failed: ['403 POST /rest/v1/rpc/x'] },
      { landed: 'https://smarter.poker/login' },
      { headings: ['Terms Of Service', 'The Club'] },
    ])
      expect(
        playerPageProblems({ ...seen, ...change }).length,
        JSON.stringify(change)
      ).toBeGreaterThan(0);
  });
});

describe('a signed-in page', () => {
  // January 1, 2027: a new owner could not press Create A Club for thirty seconds,
  // because the tour every account is shown once was in front of it.
  it('skips the welcome tour and agrees to the terms, each when it is in front', async () => {
    const pressed: string[] = [];
    const handlers = new Map<string, () => Promise<unknown>>();
    const found = (name: string): any => ({
      name,
      getByRole: (_role: string, options: { name: string }) => found(options.name),
      click: async () => void pressed.push(name),
      check: async () => void pressed.push(name),
    });
    const page = {
      getByRole: (_role: string, options: { name: string }) => found(options.name),
      addLocatorHandler: async (seen: { name: string }, run: () => Promise<unknown>) =>
        void handlers.set(seen.name, run),
    };
    const browser = { newContext: async () => ({ newPage: async () => page }) };
    expect(
      await signedInPage(browser as any, {
        session: { userId: 'u', token: 't', refresh: 'r', user: {} } as any,
        origin: 'https://smarter.poker',
        browserId: () => 'device',
      })
    ).toBe(page);
    expect([...handlers.keys()].sort()).toEqual(['Poker Arena Tutorial', 'Terms Of Service']);
    await handlers.get('Poker Arena Tutorial')!();
    expect(pressed).toEqual(['Skip Tour']);
  });
});

describe('opening a page behind the terms window', () => {
  // The first live run read that window fifty-six times and passed every page behind it.
  it('agrees to the terms first, and an invitation is a page of this club', async () => {
    let terms = true;
    const did: string[] = [];
    const words = 'A page of the club with plenty to say. '.repeat(9);
    const part = (name: string) => ({
      isVisible: async () => terms,
      waitFor: async () => {
        if (terms) throw Error('still in front');
      },
      // Trying a click is what makes the browser run the page's terms handler.
      click: async (how: { trial?: boolean }) => {
        did.push(`${how.trial ? 'try' : 'click'} ${name}`);
        terms = false;
      },
      innerText: async () => (terms ? 'Terms Of Service ' : '') + words,
      allInnerTexts: async () => (terms ? ['Terms Of Service'] : ['The Club']),
      count: async () => 3,
    });
    let url = '';
    const page = {
      on: () => {},
      goto: async (to: string) => void (url = to),
      waitForTimeout: async () => {},
      url: () => url,
      locator: part,
      getByRole: (_role: string, { name }: { name: string }) => part(name),
    };
    const seen = await openOwnerPages({
      page,
      origin: 'https://app',
      clubId: 'club',
      ids: { clubId: 'club' },
      pages: [{ path: '/rules' }, { full: '/invite/:clubId', leads: null }],
      judge: playerPageProblems,
    });
    expect(did).toEqual(['try body']);
    expect(seen.map(({ problems }) => problems)).toEqual([[], []]);
  });
});

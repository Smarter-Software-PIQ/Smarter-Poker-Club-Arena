import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { devices } from 'playwright';
import { UNKNOWN_STEP } from '../../scripts/ci/certification-failure-streak.mjs';
import { BROWSERS, TIMES_ARTIFACT } from '../../scripts/ci/club-page-times.mjs';
import { VISITS, playedDuring, timesOf, visit } from '../../scripts/ci/check-club-pages.mjs';
import {
  EXPECTED_ANSWERS,
  NOT_THE_OWNERS,
  OWNER_PAGES,
  openOwnerPages,
  pageProblems,
  playerPageProblems,
  settledWatch,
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

  // 2027-01-02: two app updates were called faulty while the certificate played with the club's Horses.
  it('takes the sentence Club Settings owes an owner whose Horses are out, there and word for word', () => {
    const settings = OWNER_PAGES.find((page) => page.path === '/settings')!;
    const [sentence] = settings.says!;
    // The database says exactly this, so a reworded sentence is looked at again.
    expect(
      readFileSync(
        'supabase/migrations/20270101202711_an_owner_can_turn_on_horses_in_a_club_outside_every_union.sql',
        'utf8'
      )
    ).toContain(`RETURN '${sentence}'`);
    const shown = { ...fine, text: `${fine.text}\n${sentence}\n` };
    expect(pageProblems({ ...shown, says: settings.says })).toEqual([]);
    expect(pageProblems(shown)).toHaveLength(1);
    expect(
      pageProblems({ ...shown, text: `${shown.text}\nTry Again`, says: settings.says })
    ).toHaveLength(1);
    expect(OWNER_PAGES.filter((page) => page.says).map((page) => page.path)).toEqual(['/settings']);
    expect(readFileSync('scripts/ci/standalone-club-pages.mjs', 'utf8')).toContain(
      'says: entry.says,'
    );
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
        goto: async (to: string) => {
          if (to !== 'about:blank') url = to.replace('/the-id', `/${nameFor(visits++)}`);
        },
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
    expect(String(wf.jobs.look.if)).toContain("workflow_run.conclusion == 'success'");
    // Each browser waits in its own line: in one, the two would replace each other.
    expect(wf.jobs.look.concurrency).toEqual({
      group: 'club-pages-after-publish-${{ matrix.browser }}',
      'cancel-in-progress': false,
    });
    expect(wf.jobs.look.strategy).toEqual({
      'fail-fast': false,
      matrix: { browser: [...new Set(VISITS.map(({ browser }) => browser))] },
    });
    expect(wf.jobs.look.strategy.matrix.browser).toEqual([...BROWSERS]);
    expect(workflow).toContain('WORKFLOW_FILE: club-pages-after-publish.yml');
    expect(workflow).toContain('ALERT_SOURCE: club-arena.club-pages-after-publish');
  });

  it('puts both browsers together in the job whose result it is', () => {
    const { pages } = parse(workflow).jobs;
    expect(pages.needs).toEqual(['look']);
    expect(pages.if).toContain('always()');
    const step = (named: string) =>
      pages.steps.find((one: { name?: string; id?: string }) => named === (one.id ?? one.name));
    expect(step('pages').run).toContain('node scripts/ci/club-page-times.mjs');
    expect(step('Keep The Times For The Next Run').with.name).toBe(TIMES_ARTIFACT);
    // Kept after a fault too, and never when the earlier ones could not be read.
    expect(step('Keep The Times For The Next Run').if).toBe(
      "${{ always() && steps.pages.outputs.keep == 'true' }}"
    );
    expect(step(UNKNOWN_STEP).if).toContain("conclusion == 'unknown'");
    expect(JSON.stringify(pages)).not.toContain('secrets.');
    // Two slow runs in a row are already the repeat, so they are not waited for twice.
    expect(workflow).toContain(
      "FIRST_FAILURE_ALERTS: ${{ needs.pages.outputs.slow == 'true' && 'yes' || 'no' }}"
    );
  });

  it('looks as the owner and a player, on a phone, a desktop and an iPhone', () => {
    expect(VISITS.map(({ browser, who, size }) => `${browser} ${who} ${size}`)).toEqual([
      'chromium Owner phone',
      'chromium Owner desktop',
      'chromium A phone',
      'webkit Owner iPhone',
      'webkit A iPhone',
    ]);
    for (const { browser, device } of VISITS) {
      const phone = device && devices[device];
      expect(phone?.defaultBrowserType ?? 'chromium').toBe(browser);
      if (phone) expect(phone).toMatchObject({ isMobile: true, hasTouch: true });
    }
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

  it('opens it the second time only once the break of an engine update is over', async () => {
    const did: string[] = [];
    await visit({
      pages: [{ path: '/a' }],
      ready: async () => void did.push('the platform is open'),
      open: async () => {
        did.push('look');
        return [{ name: '/a', problems: ['a request failed: 503 GET /health'], headings: [] }];
      },
    } as never);
    expect(did).toEqual(['look', 'the platform is open', 'look']);
    expect(readFileSync('scripts/ci/check-club-pages.mjs', 'utf8')).toContain(
      'ready: platformIsOpen,'
    );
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

describe('how long a page takes', () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'performance'] })
  );
  afterEach(() => vi.useRealTimers());
  const settledWhen = (says: (ms: number) => string, until = 20_000) => {
    const start = performance.now();
    Object.defineProperty(document.body, 'innerText', {
      configurable: true,
      get: () => says(performance.now() - start),
    });
    (0, eval)(settledWatch);
    vi.advanceTimersByTime(until);
    const { settled } = (window as never as { __clubPageWatch: { settled: number | null } })
      .__clubPageWatch;
    return settled === null ? null : settled - start;
  };
  const words = 'A page of the club with plenty to say. '.repeat(3);

  it('is measured inside the page, to the moment it said its last new thing', () => {
    expect(
      settledWhen((ms) => (ms < 2000 ? 'Loading Members...' : ms < 2450 ? words : `${words} more`))
    ).toBe(2500);
  });
  it('does not wait for a clock, and has no figure for a page that never stands still', () => {
    expect(settledWhen((ms) => `${words} Starts In ${Math.round(ms)}`)).toBeLessThan(200);
    expect(settledWhen((ms) => words + 'x'.repeat(ms / 500))).toBe(null);
    expect(settledWhen(() => 'Loading Members...')).toBe(null);
  });
  it('keeps a time only for a page that opened as it should', () => {
    expect(
      timesOf({ who: 'A', size: 'iPhone' }, [
        { name: '', problems: [], settled: 900 },
        { name: '/a', problems: ['it is empty'], settled: 900 },
        { name: '/b', problems: [], settled: null },
      ])
    ).toEqual({ 'player, iPhone, /': 900 });
  });
});

describe('a request the browser hides', () => {
  // The same four missing pictures: WebKit read 400, and Chromium blocked the answer.
  it('is a fault, and a request the page itself dropped is not', async () => {
    const on = new Map<string, (event: unknown) => void>();
    const lost = (errorText: string, url: string) => ({
      failure: () => ({ errorText }),
      url: () => url,
      method: () => 'GET',
    });
    const locator = {
      innerText: async () => 'A page with plenty to say. '.repeat(20),
      allInnerTexts: async () => ['T'],
      count: async () => 9,
    };
    let url = '';
    const [seen] = await openOwnerPages({
      page: {
        on: (name: string, run: (event: unknown) => void) => void on.set(name, run),
        goto: async (to: string) => {
          url = to;
          if (to === 'about:blank') return;
          const picture = 'https://x.supabase.co/storage/v1/object/public/club-assets/a.webp';
          on.get('requestfailed')!(lost('net::ERR_BLOCKED_BY_ORB', picture));
          on.get('requestfailed')!(lost('net::ERR_ABORTED', picture));
          on.get('requestfailed')!(lost('net::ERR_BLOCKED_BY_ORB', 'https://elsewhere.com/a'));
        },
        waitForTimeout: async () => {},
        locator: () => locator,
        getByRole: () => ({ isVisible: async () => false }),
        url: () => url,
      },
      origin: 'https://x',
      clubId: 'c',
      ids: {},
      pages: [{ path: '/members' }],
    });
    expect(seen.problems).toEqual([
      'a request failed: blocked GET /storage/v1/object/public/club-assets/a.webp',
    ]);
  });
});

describe('a request lost by leaving the page', () => {
  // What WebKit 26 said, in this order, measured on two local servers on
  // January 2, 2027: a request the server refused, and one that the page still
  // tried to make while the next page was on its way.
  const API = 'https://x.supabase.co/rest/v1/rpc/fn_maintenance_break_state';
  const WORDS =
    '/x.supabase.co/rest/v1/rpc/fn_maintenance_break_state due to access control checks.';
  type Say = (event: string, what?: unknown) => void;
  const frame = { parentFrame: () => null };
  const sent = (url: string, errorText = '', navigation = false) => ({
    url: () => url,
    method: () => 'GET',
    failure: () => ({ errorText }),
    isNavigationRequest: () => navigation,
    frame: () => frame,
  });
  const document_ = (url: string) => sent(url, '', true);
  const thrown = { message: WORDS };
  const REFUSED = 'Origin https://smarter.poker is not allowed by Access-Control-Allow-Origin.';
  const problemsOf = async (script: (say: Say) => void) => {
    const on: Record<string, Array<(what: unknown) => void>> = {};
    const say: Say = (event, what) => on[event]?.forEach((run) => run(what));
    const part = () => ({
      isVisible: async () => false,
      innerText: async () => 'A page with plenty to say. '.repeat(20),
      allInnerTexts: async () => ['Messenger'],
      count: async () => 9,
    });
    let url = '';
    const [seen] = await openOwnerPages({
      page: {
        on: (event: string, run: (what: unknown) => void) => void (on[event] ??= []).push(run),
        goto: async (to: string) => {
          url = to;
          if (to === 'about:blank') return;
          say('request', document_(to));
          say('domcontentloaded');
          script(say);
        },
        waitForTimeout: async () => {},
        locator: part,
        getByRole: part,
        url: () => url,
      },
      origin: 'https://smarter.poker',
      clubId: 'c',
      ids: {},
      pages: [{ path: '/messages', leads: null }],
    });
    return seen.problems;
  };

  it('is not a crash: nothing was sent, or what was sent was cancelled', async () => {
    expect(
      await problemsOf((say) => {
        say('request', sent(API));
        say('requestfailed', sent(API, 'Load request cancelled'));
        say('request', document_('https://smarter.poker/hub/messenger'));
        say('pageerror', thrown);
        say('domcontentloaded');
      })
    ).toEqual([]);
  });

  it.each<[string, (say: Say) => void]>([
    [
      'on a page that stayed',
      (say) => {
        say('pageerror', thrown);
        say('requestfailed', sent(API, REFUSED));
      },
    ],
    [
      'on a page that stayed, even when the request itself was never seen',
      (say) => say('pageerror', thrown),
    ],
    [
      'before the page was left',
      (say) => {
        say('pageerror', thrown);
        say('requestfailed', sent(API, REFUSED));
        say('request', document_('https://smarter.poker/hub/messenger'));
        say('domcontentloaded');
      },
    ],
    [
      'by the next page while it was still opening',
      (say) => {
        say('request', document_('https://smarter.poker/hub/messenger'));
        say('request', sent(API));
        say('pageerror', thrown);
        say('requestfailed', sent(API, REFUSED));
        say('domcontentloaded');
      },
    ],
    [
      'after the page was left',
      (say) => {
        say('request', document_('https://smarter.poker/hub/messenger'));
        say('domcontentloaded');
        say('pageerror', thrown);
      },
    ],
  ])('a refusal is still a crash %s', async (_when, script) => {
    expect(await problemsOf(script)).toEqual([`it crashed: ${WORDS}`]);
  });

  it('any other error is a crash, whatever the page was doing', async () => {
    expect(
      await problemsOf((say) => {
        say('request', document_('https://smarter.poker/hub/messenger'));
        say('pageerror', { message: 'x is not a function' });
        say('domcontentloaded');
      })
    ).toEqual(['it crashed: x is not a function']);
  });
});

describe('an answer the app expects', () => {
  it('is the quiet 404 of the HUD and nothing near it', () => {
    const seen = {
      path: '/rules',
      landed: '/rules',
      headings: ['Club Rules'],
      text: 'Club Rules '.repeat(30),
      loading: null,
      crashes: [] as string[],
    };
    expect(EXPECTED_ANSWERS).toEqual(['404 POST /hud/table']);
    expect(playerPageProblems({ ...seen, failed: ['404 POST /hud/table'] })).toEqual([]);
    for (const failed of ['500 POST /hud/table', '404 POST /hud/me', '404 POST /action'])
      expect(playerPageProblems({ ...seen, failed: [failed] })).toHaveLength(1);
    // Right only while the engine answers so on purpose and the app stays quiet about it.
    expect(readFileSync('server/src/handlers/playerHud.ts', 'utf8')).toContain(
      'sendJSON(res, 404, NOT_FOUND);'
    );
    expect(readFileSync('src/services/playerHud/PlayerHudService.ts', 'utf8')).toMatch(
      /response\.status === 404[\s\S]{0,250}status: 'unavailable'/
    );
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
    const went: string[] = [];
    const page = {
      on: () => {},
      goto: async (to: string) => void (went.push(to), (url = to)),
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
    // Each page is left before the next is judged: WebKit reports what the last one
    // dropped while the next one opens.
    expect(went.filter((to) => to === 'about:blank')).toHaveLength(2);
    expect(went[0]).toBe('about:blank');
    expect(seen.map(({ problems }) => problems)).toEqual([[], []]);
  });

  it.each([
    ['one silence is a lost request and the page is asked again', 1, []],
    [
      'a second silence is the page',
      2,
      ['it is empty', 'it crashed: page.goto: Timeout 60000ms exceeded.'],
    ],
  ])('%s', async (_name, silences, problems) => {
    // 2027-01-01: one address of a hundred never answered a co-owner, and the whole certificate failed for it.
    const words = 'A page of the club with plenty to say. '.repeat(9);
    const part = () => ({
      isVisible: async () => false,
      innerText: async () => words,
      allInnerTexts: async () => ['The Club'],
      count: async () => 3,
    });
    let url = '';
    let left = silences;
    const page = {
      on: () => {},
      goto: async (to: string) => {
        if (to !== 'about:blank' && left-- > 0)
          throw Error('page.goto: Timeout 60000ms exceeded.\nCall log:');
        url = to;
      },
      waitForTimeout: async () => {},
      url: () => url,
      locator: part,
      getByRole: part,
    };
    const said: string[] = [];
    const [seen] = await openOwnerPages({
      page,
      origin: 'https://app',
      clubId: 'club',
      ids: { clubId: 'club' },
      pages: [{ path: '/announcements' }],
      judge: playerPageProblems,
      log: (line: string) => said.push(line),
    });
    expect(seen.problems).toEqual(problems);
    expect(said[0]).toMatch(/was asked again/);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  settleStrandedHeadsUpClub,
  pressWhenDrawn,
  rematchRoles,
  certificationConfig,
  inSitAndGoWindow,
  verdict,
  HEADS_UP_CERT_CLUB_NAME_PREFIX,
  openSignedInTable,
} from '../../scripts/ci/certify-heads-up-rematch.mjs';

import { settleRabbitHuntClub } from '../../scripts/ci/certify-rabbit-hunt.mjs';

describe('heads-up rematch live certification', () => {
  it('uses the unpaid browser regardless of the deal and rejects ambiguous outcomes', () => {
    const seats = { a: 7, b: 7 };
    expect(rematchRoles(seats, { a: 8.9, b: 7 }, 190)).toEqual({ loser: 'b', winner: 'a' });
    expect(rematchRoles(seats, { a: 7, b: 8.9 }, 190)).toEqual({ loser: 'a', winner: 'b' });
    expect(() => rematchRoles(seats, seats, 190)).toThrow();
    expect(() => rematchRoles(seats, { a: 7.95, b: 7.95 }, 190)).toThrow();
  });

  it.each([
    [{ code: '55P03', message: 'CANCELLATION_GLOBAL_LANE_BUSY' }, 1, 2, true],
    ['CANCELLATION_GLOBAL_LANE_BUSY', 20, 16, false],
    [{ code: '55P03', message: 'CANCELLATION_BARRIER_BUSY' }, 1, 2, true],
    [{ code: '55P03', message: 'OTHER_BUSY' }, 1, 1, false],
    ['CANCELLATION_GLOBAL_AUTHORITY_INCOMPLETE', 1, 1, false],
    ['CANCELLATION_BARRIER_BUSY', 1, 2, true],
    ['CANCELLATION_BARRIER_BUSY', 6, 7, true],
    ['CANCELLATION_BARRIER_BUSY', 20, 16, false],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, 1, 2, true],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, 20, 16, false],
    [{ code: '57014', message: 'canceling statement due to user request' }, 1, 1, false],
    [{ message: 'canceling statement due to statement timeout' }, 1, 1, false],
    ['OTHER', 1, 1, false],
  ] as const)(
    'bounds retirement retries for %s after %i refusals',
    async (error, refusals, attempts, settled) => {
      const calls: string[] = [];
      let retirements = 0;
      const outcome = await settleRabbitHuntClub({
        c: {
          svc: async (url: string) =>
            url.startsWith('club_members?') ? [{ user_id: 'a', chip_balance: 7 }] : [],
          sessionFor: async () => ({ userId: 'owner' }),
          rpc: async (_: string, name: string) => {
            calls.push(name);
            return { body: { success: true } };
          },
          svcRpc: async (name: string) => {
            expect(name).toBe('fn_ca_retire_heads_up_fixture');
            if (++retirements > refusals) return { success: true };
            return typeof error === 'string' ? { success: false, error } : error;
          },
        },
        ownerEmail: 'owner@example.test',
        clubId: 'club',
        clubName: 'Cert HU 12345678',
        memberIds: ['a'],
        tableIds: [],
        note: () => {},
        sleep: async () => {},
        retireHeadsUpFixture: true,
      });
      expect(outcome.settled).toBe(settled);
      expect(retirements).toBe(attempts);
      expect(calls).toEqual(['fn_club_wallet_claim_back']);
    }
  );

  it('runs only while Sit & Go entries are open (closed 03:00-06:00 Chicago)', () => {
    expect(inSitAndGoWindow(new Date('2026-11-09T08:59:00Z'))).toBe(true); // 02:59 CST
    expect(inSitAndGoWindow(new Date('2026-11-09T09:00:00Z'))).toBe(false); // 03:00 CST
    expect(inSitAndGoWindow(new Date('2026-11-09T11:59:00Z'))).toBe(false); // 05:59 CST
    expect(inSitAndGoWindow(new Date('2026-11-09T12:00:00Z'))).toBe(true); // 06:00 CST
  });

  it('copies the board game terms and changes only the club, union and opening', () => {
    const template = {
      id: 'board-game',
      club_id: 'house',
      union_id: 'house-union',
      name: "Hold'em Heads-Up 1 Turbo",
      buy_in_amount: 0.95,
      buy_in_fee: 0.05,
      starting_chips: 300,
      max_players: 2,
      payout_structure: [{ place: 1, percentage: 100 }],
      status: 'RUNNING',
      current_players: 1,
    };
    const config = certificationConfig(template, 'cert-club', Date.parse('2026-11-09T05:00:00Z'));
    expect(config).toMatchObject({
      club_id: 'cert-club',
      union_id: null,
      name: template.name,
      buy_in_amount: 0.95,
      buy_in_fee: 0.05,
      starting_chips: 300,
      max_players: 2,
      payout_structure: template.payout_structure,
      status: 'REGISTERING',
      current_players: 0,
      start_time: '2026-11-09T08:00:00.000Z',
    });
    expect(config).not.toHaveProperty('id');
    const fromText = certificationConfig(
      {
        ...template,
        blind_structure: '[{"level":1,"smallBlind":10,"bigBlind":20}]',
        payout_structure: '[{"place":1,"percentage":100}]',
      },
      'cert-club'
    );
    expect(Array.isArray(fromText.blind_structure)).toBe(true);
    expect(fromText.payout_structure).toEqual([{ place: 1, percentage: 100 }]);
  });

  it('is UNKNOWN when gated, and fails on any failed case or unfinished cleanup', () => {
    expect(
      verdict({ gate: { run: false, reason: 'closed' }, steps: [], cleanup: [] }).conclusion
    ).toBe('unknown');
    const ok = [{ name: 'a', ok: true }];
    expect(
      verdict({ gate: { run: true }, steps: ok, cleanup: [{ step: 'x', ok: true }] }).conclusion
    ).toBe('pass');
    expect(
      verdict({ gate: { run: true }, steps: ok, cleanup: [{ step: 'x', ok: false }] }).conclusion
    ).toBe('fail');
    expect(
      verdict({ gate: { run: true }, steps: [{ name: 'a', ok: false }], cleanup: [] }).conclusion
    ).toBe('fail');
    expect(verdict({ gate: { run: true }, steps: [], cleanup: [] }).conclusion).toBe('fail');
  });

  it('opens the table first, already signed in, and leaves no other page half started (alert 467116)', async () => {
    const calls: string[] = [];
    let options: Record<string, any> = {};
    const page = { goto: async (to: string) => void calls.push(`goto ${to}`) };
    const browser = {
      newContext: async (given: Record<string, any>) => {
        options = given;
        calls.push('context');
        return { newPage: async () => page };
      },
    };
    const origin = 'https://app.example';
    const url = `${origin}/hub/club-arena/table/t1`;
    const opened = await openSignedInTable(browser, {
      profile: { isMobile: true },
      player: { token: 'access', refresh: 'refresh', user: { id: 'u1' } },
      browserId: 'device-1',
      origin,
      url,
      onContext: () => calls.push('listen'),
      onPage: () => calls.push('page'),
    });
    expect(opened).toBe(page);
    // The listeners are on before anything loads, and the table is the only page opened.
    expect(calls).toEqual(['context', 'listen', 'page', `goto ${url}`]);
    expect(options.isMobile).toBe(true);
    expect(options.storageState.origins).toHaveLength(1);
    expect(options.storageState.origins[0].origin).toBe(origin);
    const stored = Object.fromEntries(
      options.storageState.origins[0].localStorage.map((x: { name: string; value: string }) => [
        x.name,
        x.value,
      ])
    );
    expect(stored.ca_device_id).toBe('device-1');
    expect(stored.club_arena_welcome_accepted).toBe('true');
    expect(JSON.parse(stored['smarter-poker-auth'])).toMatchObject({
      access_token: 'access',
      refresh_token: 'refresh',
      token_type: 'bearer',
      user: { id: 'u1' },
    });

    // Both players enter through that door, and nothing signs in from an open page again.
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    expect(script.match(/await openSignedInTable\(browser/g)).toHaveLength(1);
    expect(script).toContain("Promise.all([openSeat(P.a, 'a'), openSeat(P.b, 'b')])");
    expect(script.match(/\.newContext\(/g)).toHaveLength(1);
    expect(script).not.toContain('localStorage.setItem(');
  });

  describe('Play Again is pressed when the page has drawn it, however long a frame takes', () => {
    const scene = (frameMs: number | null) => {
      document.body.innerHTML = '<button>Play Again</button><div class="veil"></div>';
      const el = document.querySelector('button')!;
      el.getBoundingClientRect = () => new DOMRect(10, 20, 100, 40);
      el.scrollIntoView = () => {};
      let over: Element = el;
      document.elementFromPoint = () => over;
      vi.stubGlobal('requestAnimationFrame', (next: () => void) =>
        frameMs === null ? 0 : setTimeout(next, frameMs)
      );
      const taps: number[][] = [];
      return {
        taps,
        cover: (on: boolean) => (over = on ? document.querySelector('.veil')! : el),
        page: { touchscreen: { tap: async (x: number, y: number) => void taps.push([x, y]) } },
        button: {
          elementHandle: async () => ({
            evaluate: (look: (node: Element) => unknown) => look(el),
            dispose: async () => {},
          }),
        },
      };
    };
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('waits through frames of 20 seconds each and presses once', async () => {
      const s = scene(20_000);
      const pressed = pressWhenDrawn(s.page, s.button, { touch: true });
      await vi.advanceTimersByTimeAsync(41_000);
      await expect(pressed).resolves.toEqual({ looks: 1 });
      expect(s.taps).toEqual([[60, 40]]);
    });

    it('never presses what covers the button, and presses when it is gone', async () => {
      const s = scene(16);
      s.cover(true);
      const pressed = pressWhenDrawn(s.page, s.button, { touch: true });
      await vi.advanceTimersByTimeAsync(25_000);
      expect(s.taps).toEqual([]);
      s.cover(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await pressed;
      expect(s.taps).toHaveLength(1);
    });

    it('a button that stays covered fails and names the cover; a page with no frames says so', async () => {
      const covered = scene(16);
      covered.cover(true);
      const refused = expect(
        pressWhenDrawn(covered.page, covered.button, { touch: true })
      ).rejects.toThrow('it is under div.veil');
      await vi.advanceTimersByTimeAsync(31_000);
      await refused;
      const dead = scene(null);
      const silent = expect(
        pressWhenDrawn(dead.page, dead.button, { touch: true })
      ).rejects.toThrow('the page drew no frame for 120 seconds');
      await vi.advanceTimersByTimeAsync(121_000);
      await silent;
      expect([...covered.taps, ...dead.taps]).toEqual([]);
    });

    it('the certificate presses Play Again through it', () => {
      const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
      expect(script).toContain(
        'await pressWhenDrawn(page, play.first(), { touch: device.touch });'
      );
      expect(script).not.toMatch(/play\.first\(\)\.(?:tap|click)\(/);
    });
  });

  it('runs on no timer and uses the reserved certification route', () => {
    const workflow = readFileSync('.github/workflows/heads-up-rematch-certification.yml', 'utf8');
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).not.toMatch(/^\s*(?:schedule|workflow_run):/m);
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    expect(script).toContain('createProductionE2EAccount');
    expect(script).toContain('settleRabbitHuntClub');
    expect(script).not.toContain('fn_ca_mint');
    expect(HEADS_UP_CERT_CLUB_NAME_PREFIX).toBe('Cert HU ');
  });

  it('the account sweep recognizes its club by the same prefix and never offers it to a welcome door', () => {
    const account = readFileSync('scripts/ci/production-e2e-account.mjs', 'utf8');
    expect(account).toContain(
      `export const HEADS_UP_CLUB_NAME_PREFIX = '${HEADS_UP_CERT_CLUB_NAME_PREFIX}';`
    );
    expect(account).toMatch(/CERTIFICATION_CLUB_NAME_PREFIXES = \[[^\]]*HEADS_UP_CLUB_NAME_PREFIX/);
    expect(account).toContain('Refusing to retire heads-up rematch certification club');
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    expect(script).toContain('p_name: `${HEADS_UP_CERT_CLUB_NAME_PREFIX}${');
  });

  it('a stranded club is settled only when it is an active Cert HU club with every game ended', async () => {
    const environment = {
      SUPABASE_URL: 'https://db.example',
      SUPABASE_SERVICE_ROLE_KEY: 'k',
      VITE_SUPABASE_ANON_KEY: 'a',
    };
    const writes: string[] = [];
    const respond = (games: Array<{ id: string; status: string }>, name = 'Cert HU 12345678') =>
      (async (url: string, init?: { method?: string }) => {
        if (init?.method && init.method !== 'GET') writes.push(url);
        const body = url.includes('/rest/v1/clubs?')
          ? [{ id: 'club', name, owner_id: 'owner', lifecycle_status: 'active' }]
          : url.includes('/rest/v1/tournaments?')
            ? games
            : url.includes('/rest/v1/tournament_players?') && url.includes('tournament_id=eq.g')
              ? [{ user_id: 'player' }]
              : [];
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      }) as unknown as typeof fetch;
    const args = {
      environment,
      clubId: 'club',
      ownerId: 'owner',
      isReserved: () => true,
      log: () => {},
    };
    await expect(
      settleStrandedHeadsUpClub({ ...args, fetchImpl: respond([{ id: 'g', status: 'RUNNING' }]) })
    ).rejects.toThrow('1 game(s) have not ended yet');
    await expect(
      settleStrandedHeadsUpClub({ ...args, fetchImpl: respond([], 'Cert RH 1') })
    ).rejects.toThrow('not an active heads-up rematch certification club');
    expect(writes).toEqual([]);
  });

  /** A dead run's club: one private match still waiting, answered the way the database answers. */
  function strandedPrivateMatch({
    creator = 'player',
    answers = [{ ok: true }] as Record<string, unknown>[],
    reserved = true,
  } = {}) {
    const calls: string[] = [];
    let open = true;
    const fetchImpl = (async (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string }
    ) => {
      const path = url.replace('https://db.example', '');
      let body: unknown = [];
      if (path.startsWith('/auth/v1/admin/users/')) {
        const id = path.split('/').pop();
        body = {
          email: reserved || id === 'owner' ? `${id}@example.invalid` : 'person@real.example',
        };
      } else if (path === '/auth/v1/admin/generate_link')
        body = { hashed_token: JSON.parse(init!.body!).email };
      else if (path === '/auth/v1/verify') {
        const id = JSON.parse(init!.body!).token_hash.split('@')[0];
        body = { access_token: `as-${id}`, user: { id } };
      } else if (path.startsWith('/rest/v1/rpc/')) {
        const name = path.slice('/rest/v1/rpc/'.length);
        calls.push(`${name} ${init!.headers!.Authorization.replace('Bearer ', '')}`);
        body = { success: true };
        if (name === 'fn_close_private_seat_first_match') {
          const answer = answers.length > 1 ? answers.shift()! : answers[0];
          body = answer;
          if (answer.ok) open = false;
        }
      } else if (path.startsWith('/rest/v1/clubs?'))
        body = [
          { id: 'club', name: 'Cert HU 12345678', owner_id: 'owner', lifecycle_status: 'active' },
        ];
      else if (path.startsWith('/rest/v1/tournaments?'))
        body = [{ id: 'match', status: open ? 'REGISTERING' : 'CANCELLED', started_at: null }];
      else if (path.startsWith('/rest/v1/tournament_players?')) body = [{ user_id: 'player' }];
      else if (path.startsWith('/rest/v1/private_seat_first_matches?'))
        body = open ? [{ tournament_id: 'match', creator_user_id: creator }] : [];
      else if (path.startsWith('/rest/v1/table_seats?')) body = open ? [{ table_id: 'table' }] : [];
      else if (path.startsWith('/rest/v1/club_members?'))
        body = path.includes('user_id=neq.')
          ? [{ user_id: 'player', chip_balance: 8 }]
          : [
              { user_id: 'owner', role: 'owner' },
              { user_id: 'player', role: 'player' },
            ];
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    }) as unknown as typeof fetch;
    const settle = () =>
      settleStrandedHeadsUpClub({
        environment: {
          SUPABASE_URL: 'https://db.example',
          SUPABASE_SERVICE_ROLE_KEY: 'service',
          VITE_SUPABASE_ANON_KEY: 'a',
        },
        clubId: 'club',
        ownerId: 'owner',
        isReserved: (email: string) => email.endsWith('@example.invalid'),
        log: () => {},
        pause: async () => {},
        fetchImpl,
      });
    return { calls, settle };
  }

  it('a dead run that left a private match waiting is closed as its creator, then settled', async () => {
    const { calls, settle } = strandedPrivateMatch();
    await expect(settle()).resolves.toMatchObject({ clubId: 'club', members: ['owner', 'player'] });
    expect(calls).toEqual([
      'fn_close_private_seat_first_match as-player',
      'fn_club_wallet_claim_back as-owner',
      'fn_ca_retire_heads_up_fixture service',
    ]);
  });

  it('a waiting private match is never closed for a person, and a refusal settles nothing', async () => {
    const person = strandedPrivateMatch({ reserved: false });
    await expect(person.settle()).rejects.toThrow('not a reserved certification identity');
    const stranger = strandedPrivateMatch({ creator: 'somebody' });
    await expect(stranger.settle()).rejects.toThrow('was not opened by a reserved member');
    expect([...person.calls, ...stranger.calls]).toEqual([]);
    const refused = strandedPrivateMatch({
      answers: [{ ok: false, reason: 'game_already_started' }],
    });
    await expect(refused.settle()).rejects.toThrow('private match match did not close');
    expect(refused.calls).toEqual(['fn_close_private_seat_first_match as-player']);
  });

  it('a maintenance break is waited out before the private match is closed', async () => {
    const frozen = { ok: false, reason: 'platform_frozen' };
    const { calls, settle } = strandedPrivateMatch({ answers: [frozen, frozen, { ok: true }] });
    await expect(settle()).resolves.toMatchObject({ clubId: 'club' });
    expect(calls.filter((call) => call.startsWith('fn_close_private'))).toHaveLength(3);
  });

  it('creates nothing while its club could not be retired afterwards', async () => {
    const mod = await import('../../scripts/ci/certify-heads-up-rematch.mjs');
    expect(await mod.certificationClubCanRetire(async () => ({ available: true }))).toBe(true);
    expect(await mod.certificationClubCanRetire(async () => ({ code: 'PGRST202' }))).toBe(false);
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    expect(script.indexOf('await certificationClubCanRetire(svcRpc)')).toBeLessThan(
      script.indexOf('createProductionE2EAccount({')
    );
    expect(script).not.toContain("'fn_remove_first_club_welcome_games'");
  });

  it('watches each table only after the engine starts it, and reconnects on an error as well as a close', () => {
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    expect(script.indexOf('watch(S.source.tableId)')).toBeGreaterThan(
      script.indexOf("step('the engine started the first game'")
    );
    expect(script.indexOf('watch(S.target.tableId)')).toBeGreaterThan(
      script.indexOf("step('the engine started the rematch'")
    );
    expect(script).toContain('ws.onerror = () => retry(');
    expect(script).toContain('ws.onclose = (e) => retry(');
  });

  it('proves live that a missed result comes back once, and that a waiting player can cancel', () => {
    const script = readFileSync('scripts/ci/certify-heads-up-rematch.mjs', 'utf8');
    const at = (text: string) => {
      expect(script.split(text), text).toHaveLength(2);
      return script.indexOf(text);
    };
    // The app is closed while the rematch is still being played: the card can only come from the server.
    expect(at('Promise.all([a.page.close(), b.page.close()])')).toBeLessThan(
      at("until('the rematch to finish'")
    );
    expect(at("step('the waiting player can cancel'")).toBeLessThan(at('const yes = await rpc('));
    expect(at("step('the card shown and the Play Again tap were both counted'")).toBeGreaterThan(0);
    const back = at("step('a result missed with the app closed comes back when it opens'");
    expect(at("until('the closed card to be recorded'")).toBeGreaterThan(back);
    expect(at("step('a result the player closed never comes back'")).toBeGreaterThan(back);
    // The labels it looks for are the ones the card really has.
    expect(readFileSync('src/components/session/ChipStackReport.tsx', 'utf8')).toContain(
      'aria-label="Close Session Results"'
    );
    expect(readFileSync('src/services/headsUpRematchView.ts', 'utf8')).toContain(
      "secondaryLabel: 'Cancel'"
    );
  });
});

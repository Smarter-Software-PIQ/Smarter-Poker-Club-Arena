import type { Frame, Page, Request, Response } from '@playwright/test';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  favoritesRead,
  readPreferenceAfterNavigation,
  requestOwner,
} from '../e2e/support/preferenceSaveProof';

const owner = 'owned-certificate-account';
const game = 'owned-favorite-game';
const endpoint = 'https://example.test/rest/v1/rpc/fn_my_lobby_favorites';
const isFavorites = (response: Response) =>
  response.request().method() === 'POST' && response.url() === endpoint;

function fixture() {
  const events = new EventEmitter();
  const main = {} as Frame;
  const child = {} as Frame;
  const page = {
    mainFrame: () => main,
    on: events.on.bind(events),
    off: events.off.bind(events),
  } as unknown as Page;
  const exchange = ({
    frame = main,
    navigation = false,
    method = 'POST',
    url = endpoint,
    ownerId = owner,
    status = 200,
    rows = [{ game_id: game, kind: 'mtt', active: false }] as unknown,
    bodyFailure,
    bodyPending,
    worker = false,
  }: {
    frame?: Frame;
    navigation?: boolean;
    method?: string;
    url?: string;
    ownerId?: string;
    status?: number;
    rows?: unknown;
    bodyFailure?: Error;
    bodyPending?: Promise<unknown>;
    worker?: boolean;
  } = {}) => {
    const token = `h.${Buffer.from(JSON.stringify({ sub: ownerId })).toString('base64url')}.s`;
    const request = {
      frame: () => frame,
      isNavigationRequest: () => navigation,
      serviceWorker: () => (worker ? {} : null),
      method: () => method,
      url: () => url,
      allHeaders: async () => ({ authorization: `Bearer ${token}` }),
    } as unknown as Request;
    const json = vi.fn(async () => {
      if (bodyFailure) throw bodyFailure;
      return bodyPending ?? rows;
    });
    const response = {
      request: () => request,
      url: () => url,
      ok: () => status >= 200 && status < 300,
      status: () => status,
      json,
    } as unknown as Response;
    return {
      request,
      response,
      json,
      start: () => events.emit('request', request),
      finish: () => events.emit('response', response),
    };
  };
  const begin = (frame = main) => {
    exchange({ frame, navigation: true, method: 'GET', url: 'https://example.test/lobby' }).start();
  };
  const commit = (frame = main) => events.emit('framenavigated', frame);
  return {
    page,
    events,
    main,
    child,
    exchange,
    begin,
    commit,
    listeners: () =>
      ['request', 'framenavigated', 'response', 'close'].map((name) => events.listenerCount(name)),
  };
}

async function requireFavorite(response: Response) {
  if (!response.ok()) throw new Error(`Favorites read returned HTTP ${response.status()}`);
  if ((await requestOwner(response.request())) !== owner)
    throw new Error('Favorite read belongs to another account');
  const rows = await favoritesRead(response);
  if (!rows) throw new Error('Invalid favorites record');
  const chosen = rows.find((row) => row.game_id === game && row.kind === 'mtt');
  if (!chosen || typeof chosen.active !== 'boolean')
    throw new Error('Favorite read did not contain the chosen game');
  return chosen.active;
}

describe('preference reads belong to the newly committed document', () => {
  it('never decodes a pre-navigation or pre-commit response even when its headers arrive after commit', async () => {
    const f = fixture();
    const failure = new Error('Network.getResponseBody: No resource with given identifier found');
    const old = f.exchange({ bodyFailure: failure });
    const duringNavigation = f.exchange({ bodyFailure: failure });
    const fresh = f.exchange();
    const proof = readPreferenceAfterNavigation(f.page, isFavorites, requireFavorite, async () => {
      old.start();
      f.begin();
      duringNavigation.start();
      f.commit();
      old.finish();
      duringNavigation.finish();
      fresh.start();
      fresh.finish();
    });
    await expect(proof).resolves.toBe(false);
    expect(old.json).not.toHaveBeenCalled();
    expect(duringNavigation.json).not.toHaveBeenCalled();
    expect(fresh.json).toHaveBeenCalledOnce();
    expect(f.listeners()).toEqual([0, 0, 0, 0]);
  });

  it('does not accept an old successful active value in place of the fresh unstarred record', async () => {
    const f = fixture();
    const old = f.exchange({ rows: [{ game_id: game, kind: 'mtt', active: true }] });
    old.start(); // The request may even precede installation of the observer.
    const fresh = f.exchange();
    const proof = readPreferenceAfterNavigation(f.page, isFavorites, requireFavorite, async () => {
      f.begin();
      f.commit();
      old.finish();
      fresh.start();
      fresh.finish();
    });
    await expect(proof).resolves.toBe(false);
    expect(old.json).not.toHaveBeenCalled();
    expect(f.listeners()).toEqual([0, 0, 0, 0]);
  });

  it('requires a main-frame commit and the exact method and endpoint', async () => {
    const f = fixture();
    const ignored = [
      f.exchange(),
      f.exchange({ frame: f.child }),
      f.exchange({ worker: true }),
      f.exchange({ method: 'GET' }),
      f.exchange({ url: 'https://example.test/rest/v1/rpc/fn_set_lobby_favorites' }),
    ];
    const fresh = f.exchange();
    const proof = readPreferenceAfterNavigation(f.page, isFavorites, requireFavorite, async () => {
      f.begin(f.child);
      f.commit(f.child);
      ignored[0].start();
      ignored[0].finish();
      f.begin();
      f.commit();
      for (const item of ignored.slice(1)) {
        item.start();
        item.finish();
      }
      fresh.start();
      fresh.finish();
    });
    await expect(proof).resolves.toBe(false);
    for (const item of ignored) expect(item.json).not.toHaveBeenCalled();
    expect(f.listeners()).toEqual([0, 0, 0, 0]);
  });

  it.each([
    { status: 503, message: 'HTTP 503' },
    { ownerId: 'another-account', message: 'another account' },
    { rows: { error: 'not rows' }, message: 'Invalid favorites record' },
    { rows: [{ game_id: 'another-game', kind: 'mtt', active: false }], message: 'chosen game' },
    { bodyFailure: new Error('Fresh body unavailable'), message: 'Fresh body unavailable' },
  ])('retains a refused or unreadable fresh result: $message', async ({ message, ...options }) => {
    const f = fixture();
    const first = f.exchange(options);
    const laterGood = f.exchange();
    const proof = readPreferenceAfterNavigation(f.page, isFavorites, requireFavorite, async () => {
      f.begin();
      f.commit();
      first.start();
      first.finish();
      laterGood.start();
      laterGood.finish();
    });
    await expect(proof).rejects.toThrow(message);
    expect(laterGood.json).not.toHaveBeenCalled();
    expect(f.listeners()).toEqual([0, 0, 0, 0]);
  });

  it.each(['no-request', 'no-main-navigation', 'pending-body'])(
    'keeps the original 30s deadline and disposes every listener: %s',
    async (mode) => {
      vi.useFakeTimers();
      const f = fixture();
      let failed = false;
      try {
        const proof = readPreferenceAfterNavigation(
          f.page,
          isFavorites,
          requireFavorite,
          async () => {
            if (mode !== 'no-main-navigation') f.begin();
            f.commit();
            if (mode === 'no-request') return;
            const fresh = f.exchange({
              ...(mode === 'pending-body' ? { bodyPending: new Promise(() => {}) } : {}),
            });
            fresh.start();
            fresh.finish();
          }
        ).catch((error: Error) => {
          failed = true;
          return error;
        });
        await vi.advanceTimersByTimeAsync(29_999);
        expect(failed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(((await proof) as Error).message).toContain('within 30s');
        expect(f.listeners()).toEqual([0, 0, 0, 0]);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it.each(['navigation-error', 'page-close', 'predicate-error'])(
    'reports %s and disposes immediately',
    async (mode) => {
      const f = fixture();
      const fresh = f.exchange();
      const proof = readPreferenceAfterNavigation(
        f.page,
        mode === 'predicate-error'
          ? () => {
              throw new Error('Predicate failed');
            }
          : isFavorites,
        requireFavorite,
        async () => {
          if (mode === 'navigation-error') throw new Error('Navigation failed');
          if (mode === 'page-close') {
            f.events.emit('close');
            return;
          }
          f.begin();
          f.commit();
          fresh.start();
          fresh.finish();
        }
      );
      await expect(proof).rejects.toThrow(
        mode === 'navigation-error'
          ? 'Navigation failed'
          : mode === 'page-close'
            ? 'Page closed'
            : 'Predicate failed'
      );
      expect(f.listeners()).toEqual([0, 0, 0, 0]);
    }
  );

  it('refuses a selected result if another main document replaces it before its body finishes', async () => {
    const f = fixture();
    let finish!: (rows: unknown) => void;
    const fresh = f.exchange({
      bodyPending: new Promise((resolve) => {
        finish = resolve;
      }),
    });
    const proof = readPreferenceAfterNavigation(f.page, isFavorites, requireFavorite, async () => {
      f.begin();
      f.commit();
      fresh.start();
      fresh.finish();
      f.begin();
      f.commit();
      finish([{ game_id: game, kind: 'mtt', active: false }]);
    });
    await expect(proof).rejects.toThrow('navigation changed');
    expect(f.listeners()).toEqual([0, 0, 0, 0]);
  });

  it.each(['navigation', 'page-close'])(
    'refuses a decoded result after %s before the navigation callback finishes',
    async (mode) => {
      vi.useFakeTimers();
      const f = fixture();
      const fresh = f.exchange();
      let ready!: () => void;
      const readiness = new Promise<void>((resolve) => {
        ready = resolve;
      });
      try {
        const proof = readPreferenceAfterNavigation(
          f.page,
          isFavorites,
          requireFavorite,
          async () => {
            f.begin();
            f.commit();
            fresh.start();
            fresh.finish();
            await readiness;
          }
        );
        // Complete body decoding while the caller is still awaiting page readiness.
        await vi.advanceTimersByTimeAsync(0);
        expect(fresh.json).toHaveBeenCalledOnce();
        if (mode === 'page-close') f.events.emit('close');
        else {
          f.begin();
          f.commit();
        }
        ready();
        await expect(proof).rejects.toThrow(
          mode === 'page-close' ? 'Page closed' : 'navigation changed'
        );
        expect(f.listeners()).toEqual([0, 0, 0, 0]);
      } finally {
        vi.useRealTimers();
      }
    }
  );
});

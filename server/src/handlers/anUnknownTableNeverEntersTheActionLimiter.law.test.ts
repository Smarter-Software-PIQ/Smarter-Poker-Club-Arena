/**
 * AN UNKNOWN TABLE NEVER ENTERS THE ACTION LIMITER (2026-12-20).
 *
 * `POST /action` spaces one player's actions at one table 250 ms apart
 * (`http/rateLimit.ts`). Its key is `userId:tableId`, and `tableId` is whatever
 * the caller wrote in the request body. The handler used to ask the limiter
 * BEFORE it looked the table up, so a request naming a table that does not
 * exist still left a key behind for sixty seconds. Past 1,000 keys the limiter
 * walks its whole map on every allowed action. One signed-in account sending
 * made-up table ids could therefore grow that map without bound (each key up
 * to the 16 KB body cap) and make every other player's action pay for the walk
 * on the engine's single core.
 *
 * These cases drive the real handler with the real limiter. Only the token
 * check, the body reader and the error reporter are doubles.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../http/auth.js', () => ({
  authenticateRequest: vi.fn(),
}));
vi.mock('../http/body.js', () => ({
  readBody: vi.fn(),
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
}));

import { handleAction } from './action.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { __rateLimiterSizeForTests, __resetRateLimiterForTests } from '../http/rateLimit.js';
import { mockReq, mockRes, mockEngine, mockGameServer } from './_testHelpers.js';

async function post(body: Record<string, unknown>, gameServer: unknown): Promise<number> {
  vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
  const { res, captured } = mockRes();
  await handleAction(mockReq(), res, {
    gameServer: gameServer as Parameters<typeof handleAction>[2]['gameServer'],
  });
  return captured.statusCode as number;
}

describe('an unknown table never enters the action limiter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRateLimiterForTests();
    vi.mocked(authenticateRequest).mockResolvedValue({ userId: 'u1' });
  });

  it('a flood of made-up table ids leaves no key behind', async () => {
    const gameServer = mockGameServer(mockEngine(), 't1');
    for (let i = 0; i < 2_000; i++) {
      expect(await post({ tableId: `ghost-${i}`, action: 'fold' }, gameServer)).toBe(404);
    }
    expect(__rateLimiterSizeForTests()).toBe(0);
  });

  it('a table that does not exist is answered 404 every time, never "slow down"', async () => {
    const gameServer = mockGameServer(mockEngine(), 't1');
    expect(await post({ tableId: 'ghost', action: 'fold' }, gameServer)).toBe(404);
    expect(await post({ tableId: 'ghost', action: 'fold' }, gameServer)).toBe(404);
  });

  it('a real table is still spaced: the second action inside the window is refused 429', async () => {
    const engine = mockEngine() as { handlePlayerAction: ReturnType<typeof vi.fn> };
    const gameServer = mockGameServer(engine, 't1');
    expect(await post({ tableId: 't1', action: 'check' }, gameServer)).toBe(200);
    expect(await post({ tableId: 't1', action: 'check' }, gameServer)).toBe(429);
    expect(engine.handlePlayerAction).toHaveBeenCalledTimes(1);
    expect(__rateLimiterSizeForTests()).toBe(1);
  });
});

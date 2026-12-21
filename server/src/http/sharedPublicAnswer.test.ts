import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

import { createRouter } from '../router.js';
import { SHARED_PUBLIC_ANSWER_TTL_MS, createSharedPublicAnswer } from './sharedPublicAnswer.js';

/**
 * `/metrics` and `/ws-metrics` share one answer a second among strangers (2026-12-21), as plain `/health`
 * has since 2026-11-24. The box's own scrape reads fresh, and `/health` is not changed by this.
 */
function fakeRes() {
  const captured: { statusCode?: number; headers?: Record<string, string>; body: string } = {
    body: '',
  };
  const res = {
    writeHead: (code: number, headers?: Record<string, string>) => {
      captured.statusCode = code;
      captured.headers = headers;
      return res;
    },
    setHeader: () => res,
    end: (chunk?: string) => {
      if (chunk) captured.body += chunk;
    },
  } as unknown as ServerResponse;
  return { res, captured };
}

const STRANGER = { 'x-forwarded-for': '203.0.113.9' };

function world() {
  let scrape = 0;
  const getPrometheusMetrics = vi.fn(
    () =>
      `# TYPE poker_tables_active gauge\npoker_tables_active ${++scrape}\n# TYPE poker_humans_seated gauge\npoker_humans_seated 7`
  );
  const connectionCount = vi.fn(() => 3);
  const getStatus = vi.fn(() => ({
    liveness: 'ok',
    status: 'ok',
    dealerPrerequisitesReady: true,
    liveHorseDecision: { phase: 'ready' },
  }));
  const router = createRouter({
    gameServer: { getPrometheusMetrics, getStatus },
    tableStateHub: { totalSubscribers: () => 5 },
    engineWs: { connectionCount },
    channelHub: {
      connectionCount: () => 2,
      userCount: () => 2,
      lobbySubscriberCount: () => 1,
    },
  } as never);
  const get = async (url: string, headers: Record<string, string> = {}) => {
    const { res, captured } = fakeRes();
    await router({ method: 'GET', url, headers } as unknown as IncomingMessage, res);
    return captured;
  };
  return { get, getPrometheusMetrics, connectionCount, getStatus };
}

describe('public /metrics and /ws-metrics share one answer a second', () => {
  it('two hundred strangers asking /metrics in one second cost one render', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
      const w = world();
      const answers = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          w.get(i % 2 ? '/metrics' : `/metrics?cb=${i}`, STRANGER)
        )
      );
      expect(w.getPrometheusMetrics).toHaveBeenCalledTimes(1);
      for (const answer of answers) {
        expect(answer.statusCode).toBe(200);
        expect(answer.body).toContain('poker_tables_active 1');
        // A stranger is still not told how the seats divide.
        expect(answer.body).not.toContain('poker_humans_seated');
        expect(answer.headers?.['Content-Type']).toBe('text/plain; version=0.0.4; charset=utf-8');
      }

      // Inside the second: still the shared answer. After it: one fresh render.
      vi.advanceTimersByTime(SHARED_PUBLIC_ANSWER_TTL_MS - 1);
      expect((await w.get('/metrics', STRANGER)).body).toContain('poker_tables_active 1');
      vi.advanceTimersByTime(1);
      expect((await w.get('/metrics', STRANGER)).body).toContain('poker_tables_active 2');
      expect(w.getPrometheusMetrics).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the box's own scrape reads every family, fresh, every time, and never the stranger's answer", async () => {
    const w = world();
    await w.get('/metrics', STRANGER);
    const first = await w.get('/metrics');
    const second = await w.get('/metrics');
    expect(first.body).toContain('poker_humans_seated 7');
    expect(second.body).toContain('poker_humans_seated 7');
    expect(first.body).toContain('poker_tables_active 2');
    expect(second.body).toContain('poker_tables_active 3');
    // And a stranger never receives the fuller answer the box just read.
    expect((await w.get('/metrics', STRANGER)).body).not.toContain('poker_humans_seated');
  });

  it('two hundred strangers asking /ws-metrics in one second cost one walk; the box reads fresh', async () => {
    const w = world();
    const answers = await Promise.all(
      Array.from({ length: 200 }, () =>
        w.get('/ws-metrics', { ...STRANGER, origin: 'https://smarter.poker' })
      )
    );
    expect(w.connectionCount).toHaveBeenCalledTimes(1);
    for (const answer of answers) {
      expect(answer.statusCode).toBe(200);
      expect(JSON.parse(answer.body)).toMatchObject({ activeConnections: 3, totalSubscribers: 5 });
      expect(answer.headers?.['Content-Type']).toBe('application/json');
      // The CORS answer is each request's own, not the stored one.
      expect(answer.headers?.['Access-Control-Allow-Origin']).toBe('https://smarter.poker');
    }
    const other = await w.get('/ws-metrics', { ...STRANGER, origin: 'https://evil.example' });
    expect(other.headers?.['Access-Control-Allow-Origin']).toBeUndefined();
    expect(w.connectionCount).toHaveBeenCalledTimes(1);
    await w.get('/ws-metrics');
    await w.get('/ws-metrics');
    expect(w.connectionCount).toHaveBeenCalledTimes(3);
  });

  it('/health is as it was: a parameterised public read is fresh every time', async () => {
    const w = world();
    for (let i = 0; i < 5; i++) await w.get(`/health?cb=${i}`, STRANGER);
    expect(w.getStatus).toHaveBeenCalledTimes(5);
    for (let i = 0; i < 5; i++) await w.get('/health', STRANGER);
    expect(w.getStatus).toHaveBeenCalledTimes(6);
  });
});

describe('the shared answer', () => {
  it('keeps what the handler wrote, shares only a served answer, and expires', () => {
    let at = 10_000;
    const shared = createSharedPublicAnswer(1_000, () => at);
    let renders = 0;
    const render = (status: number) => (capture: ServerResponse) => {
      renders++;
      capture.writeHead(status, { 'Content-Type': 'text/plain' });
      capture.end(`render ${renders}`);
    };
    const ask = (status = 200) => {
      const { res, captured } = fakeRes();
      shared.answer(res, render(status), { Vary: 'Origin' });
      return captured;
    };
    // A failure is answered and not kept.
    expect(ask(503)).toMatchObject({ statusCode: 503, body: 'render 1' });
    expect(ask()).toMatchObject({
      statusCode: 200,
      body: 'render 2',
      headers: { 'Content-Type': 'text/plain', Vary: 'Origin' },
    });
    expect(ask().body).toBe('render 2');
    at += 999;
    expect(ask().body).toBe('render 2');
    at += 1;
    expect(ask().body).toBe('render 3');
    // A clock that steps back never serves an answer for longer than its lifetime.
    at -= 60_000;
    expect(ask().body).toBe('render 4');
  });
});

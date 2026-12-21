/**
 * ONE ANSWER A SECOND FOR A PUBLIC TELEMETRY ROUTE (2026-12-21).
 *
 * `/metrics` and `/ws-metrics` are open to the internet and each request built its whole answer on the
 * engine's single core: `/metrics` renders every Prometheus family and filters the text line by line,
 * `/ws-metrics` walks every connection. Plain `/health` was given a one-second shared answer on 2026-11-24
 * after a client storm (incident b87d2b52); these two were left building one answer per request, so the
 * same storm aimed at them would have had the same effect on every table.
 *
 * A stranger's request is answered from the last answer when it is younger than the lifetime; the on-box
 * scrape and anything holding the internal key never come through here and always read fresh. The handler
 * is run against a response double so its own status, headers and body are kept exactly as it wrote them.
 * `/health` is not touched and keeps its own rule (a parameterised read is fresh on purpose).
 */
import type { ServerResponse } from 'http';

export const SHARED_PUBLIC_ANSWER_TTL_MS = 1_000;

interface Answer {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  expiresAt: number;
}

export interface SharedPublicAnswer {
  /**
   * Answer `res` with the shared answer, building it with `render` when there is none or it is too old.
   * `perRequestHeaders` are this request's own (its CORS answer) and are never taken from the stored one.
   */
  answer(
    res: ServerResponse,
    render: (capture: ServerResponse) => void,
    perRequestHeaders?: Record<string, string>
  ): void;
}

export function createSharedPublicAnswer(
  ttlMs: number = SHARED_PUBLIC_ANSWER_TTL_MS,
  now: () => number = () => Date.now()
): SharedPublicAnswer {
  let stored: Answer | null = null;
  return {
    answer(res, render, perRequestHeaders = {}) {
      const at = now();
      if (!stored || at >= stored.expiresAt || at < stored.expiresAt - ttlMs) {
        let statusCode = 200;
        let headers: Record<string, string> = {};
        let body = '';
        const capture = {
          writeHead(code: number, written?: Record<string, string>) {
            statusCode = code;
            if (written) headers = { ...written };
            return capture;
          },
          setHeader() {
            return capture;
          },
          end(chunk?: string | Buffer) {
            if (chunk !== undefined) {
              body += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
            }
          },
        } as unknown as ServerResponse;
        render(capture);
        const built: Answer = { statusCode, headers, body, expiresAt: at + ttlMs };
        // Only a served answer is shared: a failure is rebuilt by the next request.
        if (statusCode === 200) stored = built;
        res.writeHead(built.statusCode, { ...built.headers, ...perRequestHeaders });
        res.end(built.body);
        return;
      }
      res.writeHead(stored.statusCode, { ...stored.headers, ...perRequestHeaders });
      res.end(stored.body);
    },
  };
}

/**
 * LAW: A REFUSAL ARRIVES WITH ITS STATUS (2027-01-02).
 *
 * On a failing phone connection the status of a 400 arrives and its body does
 * not, and the player was told "Your Action Was Not Accepted" with no reason.
 * The engine's code and sentence travel in headers a page may read.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { sendJSON } from './respond.js';

let close: (() => void) | undefined;
afterEach(() => close?.());

async function answer(status: number, body: unknown): Promise<Response> {
  const server = createServer((_req, res) => sendJSON(res, status, body));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => server.close();
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/action`);
}

describe('a refusal', () => {
  it('carries its code and sentence where a lost body cannot take them', async () => {
    const error = 'Calling would exceed this table’s cap';
    const res = await answer(400, { success: false, code: 'STALE_ACTION', error });
    expect(res.headers.get('x-refusal-code')).toBe('STALE_ACTION');
    expect(decodeURIComponent(res.headers.get('x-refusal-reason')!)).toBe(error);
    expect(res.headers.get('access-control-expose-headers')).toBe(
      'X-Refusal-Code, X-Refusal-Reason'
    );
    expect(await res.json()).toEqual({ success: false, code: 'STALE_ACTION', error });
  });

  it('is never stopped by what the sentence or the code holds', async () => {
    const res = await answer(400, {
      code: 'a\r\nSet-Cookie: x',
      error: `${'x'.repeat(199)}\u{1F0A1}`,
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('x-refusal-code')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('puts nothing on an accepted answer', async () => {
    const res = await answer(200, { success: true, error: 'no' });
    expect(res.headers.get('x-refusal-reason')).toBeNull();
  });
});

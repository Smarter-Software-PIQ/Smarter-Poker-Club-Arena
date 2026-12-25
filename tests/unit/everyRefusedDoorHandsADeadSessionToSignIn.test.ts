/**
 * EVERY REFUSED DOOR HANDS A DEAD SESSION TO SIGN-IN (2026-12-10).
 *
 * Migration 20261211015845 made 82 more money and role doors refuse a
 * signed-out token with SQLSTATE 28000. Only the buy-in sheet and the Send
 * Diamonds form knew what that meant; every other screen would have shown a
 * generic error forever. The one REST transport now hands any such refusal to
 * lib/sessionRevoked, which asks GoTrue before signing anyone out.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sliceBetween } from '../helpers/sourceWindow';

const probe = vi.hoisted(() => vi.fn(async () => 'revoked'));
vi.mock('../../src/lib/sessionRevoked', () => ({ handleEngineAuthRejection: probe }));

import { watchForDeadSessionRefusal } from '../../src/lib/deadSessionRefusal';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the REST transport recognises a dead session at any door', () => {
  beforeEach(() => probe.mockClear());

  it.each([
    'SESSION_REVOKED: this session is signed out - sign in again',
    'role_session_required',
    'diamond_staff_session_required',
  ])('a 28000 refusal asks lib/sessionRevoked: %s', async (message) => {
    await watchForDeadSessionRefusal(json(403, { code: '28000', message }));
    await vi.waitFor(() => expect(probe).toHaveBeenCalledWith('rest:dead_session'));
  });

  it('the transfer door wording counts too', async () => {
    await watchForDeadSessionRefusal(
      json(403, { code: '42501', message: 'authentication_required' })
    );
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
  });

  it('a business refusal, an expired JWT, a success and a non-JSON body do not', async () => {
    await watchForDeadSessionRefusal(json(403, { code: '42501', message: 'not_club_staff' }));
    await watchForDeadSessionRefusal(json(401, { code: 'PGRST301', message: 'JWT expired' }));
    await watchForDeadSessionRefusal(json(200, { code: '28000' }));
    await watchForDeadSessionRefusal(new Response('<html>', { status: 403 }));
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(probe).not.toHaveBeenCalled();
  });

  it('the caller still reads its own response body', async () => {
    const resp = json(403, { code: '28000', message: 'SESSION_REVOKED: x' });
    await watchForDeadSessionRefusal(resp);
    expect(await resp.json()).toEqual({ code: '28000', message: 'SESSION_REVOKED: x' });
  });

  it('src/lib/supabase.ts sends every refused REST response through it', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    const send = sliceBetween(src, 'async function sendRest(', '\n}\n');
    expect(send).toMatch(/resp\.status === 403/);
    expect(send).toMatch(/watchForDeadSessionRefusal\(resp\)/);
    // before the 503 early return, so a refusal is never skipped
    expect(send.indexOf('watchForDeadSessionRefusal')).toBeLessThan(
      send.indexOf('if (resp.status !== 503) return resp;')
    );
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  __resetDecoyCacheForTests,
  credentialFingerprint,
  isDecoyCredential,
  noteRefusedCredential,
  plausibleCredential,
  FINGERPRINT_TTL_MS,
  REPORT_THROTTLE_MS,
  type DecoyDeps,
} from './decoyCredentials.js';

// Synthetic values only. Which real values are decoys lives in the database.
const DECOY = 'synthetic-decoy-value-0123456789abcdef';
const OTHER = 'synthetic-other-value-0123456789abcdef';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';

function deps(registered: string[] = [DECOY]) {
  let t = 1_000_000;
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
  const d: DecoyDeps & { calls: typeof calls; advance: (ms: number) => void } = {
    calls,
    advance: (ms) => {
      t += ms;
    },
    now: () => t,
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      if (fn === 'fn_security_decoy_fingerprints')
        return { data: registered.map(credentialFingerprint), error: null };
      return { data: { decoy: true, alerted: true }, error: null };
    },
  };
  return d;
}
const ctx = { route: '/internal/broadcast?x=1', address: '198.51.100.7', userAgent: 'curl/8.4' };
const records = (d: ReturnType<typeof deps>) =>
  d.calls.filter((c) => c.fn === 'fn_security_decoy_record_use');

describe('decoy credentials (engine)', () => {
  beforeEach(() => __resetDecoyCacheForTests());

  it('a registered decoy is recognised and its use recorded with component, route, address and user agent', async () => {
    const d = deps();
    expect(await isDecoyCredential(DECOY, ctx, d)).toBe(true);
    expect(records(d)).toHaveLength(1);
    expect(records(d)[0].args).toEqual({
      p_fingerprint: credentialFingerprint(DECOY),
      p_component: 'engine',
      p_route: '/internal/broadcast',
      p_address: '198.51.100.7',
      p_user_agent: 'curl/8.4',
    });
  });

  it('a value that is not registered is not a decoy and records nothing', async () => {
    const d = deps();
    expect(await isDecoyCredential(OTHER, ctx, d)).toBe(false);
    expect(records(d)).toHaveLength(0);
  });

  it("a player's JWT is never fingerprinted and never reaches the database", async () => {
    const d = deps([JWT]);
    expect(plausibleCredential(JWT)).toBe(false);
    expect(await isDecoyCredential(JWT, ctx, d)).toBe(false);
    expect(d.calls).toHaveLength(0);
  });

  it('the fingerprints are read once per five minutes, not per request', async () => {
    const d = deps();
    for (let i = 0; i < 20; i += 1) await isDecoyCredential(OTHER, ctx, d);
    expect(d.calls.filter((c) => c.fn === 'fn_security_decoy_fingerprints')).toHaveLength(1);
    d.advance(FINGERPRINT_TTL_MS);
    await isDecoyCredential(OTHER, ctx, d);
    expect(d.calls.filter((c) => c.fn === 'fn_security_decoy_fingerprints')).toHaveLength(2);
  });

  it('one source hammering a decoy is reported at most once per ten seconds (the database alerts once per hour)', async () => {
    const d = deps();
    for (let i = 0; i < 50; i += 1) expect(await isDecoyCredential(DECOY, ctx, d)).toBe(true);
    expect(records(d)).toHaveLength(1);
    await isDecoyCredential(DECOY, { ...ctx, address: '203.0.113.9' }, d);
    expect(records(d)).toHaveLength(2);
    d.advance(REPORT_THROTTLE_MS);
    await isDecoyCredential(DECOY, ctx, d);
    expect(records(d)).toHaveLength(3);
  });

  it('a database failure never throws and never turns a refusal into anything else', async () => {
    const d: DecoyDeps = {
      now: () => 0,
      rpc: async () => {
        throw new Error('down');
      },
    };
    expect(await isDecoyCredential(DECOY, ctx, d)).toBe(false);
    expect(() => noteRefusedCredential(DECOY, ctx, d)).not.toThrow();
  });
});

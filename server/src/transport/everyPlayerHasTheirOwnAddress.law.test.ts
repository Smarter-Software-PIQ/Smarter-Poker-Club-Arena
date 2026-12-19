/**
 * LAW: two players are never one address because they share our proxy.
 *
 * In production the engine's TCP peer is Docker's bridge gateway, not
 * loopback. #13288 trusted X-Forwarded-For from loopback only and its tests
 * used a loopback peer, so they passed while every real player was recorded as
 * `::ffff:172.17.0.1` from 2026-12-12 to 2026-12-18. These cases use the peer
 * production has.
 */
import { describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { EventEmitter } from 'node:events';
import { ATTEMPTS_PER_ADDRESS_PER_MINUTE, ConnectionFloodGuard } from './connectionFloodGuard.js';
import { extractClientIp, isUsableClientIp } from './EngineWebSocketServer.js';
import { requestAddress } from '../security/decoyCredentials.js';
import { defaultGatewayFromRouteTable, isTrustedProxyPeer } from './trustedProxyPeer.js';

/** /proc/net/route as a container on Docker's default bridge reads it. */
const CONTAINER_ROUTES = [
  'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
  'eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
  'eth0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
  '',
].join('\n');
const GATEWAY = '172.17.0.1';
const trusted = (peer: string): boolean => isTrustedProxyPeer(peer, GATEWAY);
const upgrade = (remoteAddress: string, forwarded?: string): IncomingMessage =>
  ({
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  }) as unknown as IncomingMessage;
const address = (peer: string, forwarded?: string): string | null =>
  extractClientIp(upgrade(peer, forwarded), trusted);

describe('every player has their own address behind the Docker gateway', () => {
  it('reads the container gateway from the kernel route table', () => {
    expect(defaultGatewayFromRouteTable(CONTAINER_ROUTES)).toBe(GATEWAY);
  });

  it('never trusts a public default route, a missing one, or garbage', () => {
    expect(
      defaultGatewayFromRouteTable(CONTAINER_ROUTES.replace('010011AC', '01010108'))
    ).toBeNull();
    expect(defaultGatewayFromRouteTable(CONTAINER_ROUTES.split('\n')[0]!)).toBeNull();
    expect(defaultGatewayFromRouteTable('not a route table\nat all')).toBeNull();
  });

  it('gives two players behind the proxy two addresses', () => {
    expect(address('::ffff:172.17.0.1', '198.51.100.7')).toBe('198.51.100.7');
    expect(address('172.17.0.1', '203.0.113.9')).toBe('203.0.113.9');
  });

  it('never hands out the proxy address as a player address', () => {
    expect(address('::ffff:172.17.0.1')).toBeNull();
    expect(address('127.0.0.1')).toBeNull();
    expect(isUsableClientIp(address('::ffff:172.17.0.1'), trusted)).toBe(false);
    expect(isUsableClientIp('::ffff:172.17.0.1', trusted)).toBe(false);
    expect(isUsableClientIp('172.17.0.1', trusted)).toBe(false);
    expect(isUsableClientIp('198.51.100.7', trusted)).toBe(true);
  });

  it('decoyCredentials.requestAddress enforces the same trusted-proxy rightmost-hop law', () => {
    // Trusted proxy appends real client IP on the right; attacker spoof on the left is ignored.
    expect(requestAddress(upgrade('::ffff:172.17.0.1', '1.2.3.4, 198.51.100.7'), trusted)).toBe(
      '198.51.100.7'
    );
    // Trusted proxy with no X-Forwarded-For returns null, never ::ffff:172.17.0.1.
    expect(requestAddress(upgrade('::ffff:172.17.0.1'), trusted)).toBeNull();
    // Untrusted peer spoofing X-Forwarded-For returns its actual socket IP.
    expect(requestAddress(upgrade('203.0.113.50', '1.2.3.4'), trusted)).toBe('203.0.113.50');
  });

  it('still ignores the header from another container or the internet', () => {
    expect(address('172.17.0.2', '198.51.100.7')).toBe('172.17.0.2');
    expect(address('203.0.113.50', '198.51.100.7')).toBe('203.0.113.50');
  });

  it('one player spending the per-address budget refuses nobody else', () => {
    const guard = new ConnectionFloodGuard(() => 1_000, null, { bootGraceUntil: 0 });
    const admit = (ip: string) =>
      guard.admitAddress(
        address('::ffff:172.17.0.1', ip),
        Object.assign(new EventEmitter(), { destroyed: false }) as never,
        'table'
      );
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) admit('198.51.100.7');
    expect(admit('198.51.100.7').admitted).toBe(false);
    expect(admit('203.0.113.9').admitted).toBe(true);
  });
});

/**
 * WHO IS ALLOWED TO TELL THE ENGINE A PLAYER'S ADDRESS
 *
 * Caddy runs on the host and forwards to the engine's published port. The
 * engine runs in a container on Docker's bridge network, so the TCP peer the
 * engine sees for every player is never loopback: Docker hands the connection
 * over from the bridge gateway (172.17.0.1). #13288 (2026-12-12) trusted
 * X-Forwarded-For from a loopback peer only, which holds on a laptop and never
 * in production. From that release until this one every player was recorded as
 * the same address: they shared one flood-guard bucket, and any two people at
 * one table were flagged as sharing an IP.
 *
 * The trusted peers are therefore loopback and the container's own default
 * gateway, read once from the kernel's route table. The gateway is the Docker
 * host itself: another container has its own address and is not trusted.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { isLoopbackAddress, normalizeAddress } from './connectionFloodGuard.js';

const ROUTE_TABLE = '/proc/net/route';

function isPrivateIpv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * The private IPv4 default gateway in `/proc/net/route` text, or null. The
 * kernel prints addresses as little-endian hex: 172.17.0.1 is `010011AC`.
 */
export function defaultGatewayFromRouteTable(table: string): string | null {
  for (const line of table.split('\n').slice(1)) {
    const [, destination, gateway, , , , , mask] = line.trim().split(/\s+/);
    if (destination !== '00000000' || mask !== '00000000') continue;
    if (!gateway || !/^[0-9A-Fa-f]{8}$/.test(gateway)) continue;
    const ip = [6, 4, 2, 0].map((i) => parseInt(gateway.slice(i, i + 2), 16)).join('.');
    if (isPrivateIpv4(ip)) return ip;
  }
  return null;
}

/** Null when there is no Linux route table (a developer's machine). */
function readContainerGateway(): string | null {
  try {
    return defaultGatewayFromRouteTable(readFileSync(ROUTE_TABLE, 'utf8'));
  } catch {
    return null;
  }
}

const containerGateway = readContainerGateway();

/** Is this TCP peer the host's own proxy, whose X-Forwarded-For may be believed? */
export function isTrustedProxyPeer(
  peer: string | null | undefined,
  gateway: string | null = containerGateway
): boolean {
  if (isLoopbackAddress(peer)) return true;
  return gateway !== null && normalizeAddress(peer) === gateway;
}

/**
 * Extract the real client IP behind Caddy / Docker bridge gateway.
 * Only trusts X-Forwarded-For when the direct TCP peer satisfies isTrustedPeer
 * (loopback or the container's default gateway), reads the RIGHTMOST hop added
 * by the trusted proxy rather than the attacker-controllable leftmost hop, and
 * returns null (never the proxy's own address) when a trusted proxy omits the
 * header.
 */
export function extractClientIp(
  req: IncomingMessage,
  isTrustedPeer: (peer: string) => boolean = isTrustedProxyPeer
): string | null {
  const sockAddr =
    (req.socket as unknown as { remoteAddress?: string } | undefined)?.remoteAddress?.trim() ||
    null;
  if (sockAddr && isTrustedPeer(sockAddr)) {
    const fwd = req.headers['x-forwarded-for'];
    const rawChain = typeof fwd === 'string' ? fwd : Array.isArray(fwd) ? fwd.join(',') : '';
    if (rawChain.length > 0) {
      const parts = rawChain
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (parts.length > 0) {
        return parts[parts.length - 1]!;
      }
    }
    return null;
  }
  return sockAddr;
}

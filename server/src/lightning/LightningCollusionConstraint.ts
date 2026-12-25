/**
 * WAVE 2 LIGHTNING PLAYER-AGNOSTIC ANTI-COLLUSION PAIR CONSTRAINT (2026-12-22).
 *
 * Pure eligibility helper: rejects seating two players at the same Lightning
 * hand when they share a verified public client IP or a non-empty device
 * fingerprint. Explicitly excludes loopback, RFC1918, Docker bridge, CGNAT,
 * and link-local addresses so engine/proxy-local traffic is NEVER misclassified
 * as shared-IP collusion.
 *
 * Strictly obeys CLAUDE.md 10.5 and LightningMatcherModel integrity rules:
 * zero horse flags, zero risk scores, zero database writes.
 */

export interface LightningSeatIdentityMeta {
  playerId: string;
  clientIp?: string | null;
  deviceFingerprint?: string | null;
}

export function normalizeClientIp(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  let ip = raw.trim().toLowerCase();
  if (!ip) return null;
  // Strip bracketed IPv6 with optional port (e.g. [2001:db8::1]:54321 or [::ffff:203.0.113.5]:443)
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1];
  // Strip IPv4-mapped IPv6 prefix ::ffff:
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  // Strip port on IPv4 (e.g. 203.0.113.5:54321)
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.split(':')[0];
  return ip || null;
}

/**
 * True for loopback, RFC1918 private, Docker bridge, CGNAT (100.64.0.0/10),
 * link-local, or IPv6 ULA/link-local (fe80::/10, fc00::/7) addresses — never
 * treated as shared public IP.
 */
export function isPrivateOrProxyIp(raw: string | null | undefined): boolean {
  const ip = normalizeClientIp(raw);
  if (!ip) return true;
  if (ip === '::1' || ip === 'localhost' || ip === '0.0.0.0' || ip === '::') return true;
  // IPv6 link-local fe80::/10 covers fe80:..febf:, ULA fc00::/7 covers fc.. and fd..
  if (/^fe[89ab][0-9a-f]:/i.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip)) return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  return false;
}

export function normalizeDeviceFingerprint(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length >= 6 ? trimmed : null;
}

/**
 * True when two distinct players share either a verified public IP address OR
 * a non-empty device fingerprint.
 */
export function isCollusionLinkedPair(
  a: LightningSeatIdentityMeta,
  b: LightningSeatIdentityMeta
): boolean {
  if (a.playerId === b.playerId) return false;
  const fpA = normalizeDeviceFingerprint(a.deviceFingerprint);
  const fpB = normalizeDeviceFingerprint(b.deviceFingerprint);
  if (fpA && fpB && fpA === fpB) return true;

  const ipA = normalizeClientIp(a.clientIp);
  const ipB = normalizeClientIp(b.clientIp);
  if (ipA && ipB && ipA === ipB && !isPrivateOrProxyIp(ipA)) return true;

  return false;
}

/** Returns conflicting [playerIdA, playerIdB] pairs inside a proposed group. */
export function findCollusionConflicts(
  group: readonly LightningSeatIdentityMeta[]
): Array<[string, string]> {
  const conflicts: Array<[string, string]> = [];
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      if (isCollusionLinkedPair(group[i], group[j])) {
        conflicts.push([group[i].playerId, group[j].playerId]);
      }
    }
  }
  return conflicts;
}

/**
 * Filters a candidate queue in arrival order, admitting each player only if
 * they do not share a public IP or device fingerprint with anyone already admitted.
 */
export function selectCollusionSafeGroup(
  candidates: readonly LightningSeatIdentityMeta[],
  maxSeats: number
): LightningSeatIdentityMeta[] {
  const admitted: LightningSeatIdentityMeta[] = [];
  for (const c of candidates) {
    if (admitted.length >= maxSeats) break;
    if (admitted.some((existing) => isCollusionLinkedPair(existing, c))) continue;
    admitted.push(c);
  }
  return admitted;
}

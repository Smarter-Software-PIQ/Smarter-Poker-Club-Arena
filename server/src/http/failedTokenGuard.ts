/**
 * AN ADDRESS THAT KEEPS SENDING TOKENS GOTRUE REFUSES STOPS COSTING A ROUND TRIP (2026-12-21).
 *
 * Every HTTP route that needs a player (http/auth.ts) verifies a token it has not seen in the last minute
 * with a network round trip to GoTrue. A refused token is never cached, so a stream of made-up tokens from
 * one address cost one round trip EACH, on any route, with no limit at all: the socket paths were given a
 * per-address limit on 2026-12-11 (transport/connectionFloodGuard.ts) and the HTTP routes were not.
 *
 * This is the part of that gap that is certain, and nothing more:
 *
 *   - only a DEFINITE refusal counts (GoTrue answered and said no). A check that could not be made (GoTrue
 *     down, a timeout, a 5xx, a 429) is never counted, so an auth outage cannot lock an address out;
 *   - past the cap, for the rest of that minute, a token from that address that this engine has never
 *     verified is answered as refused WITHOUT the round trip. That is the answer a made-up token gets anyway;
 *   - a token this engine verified recently is never held back, whatever its address has been sending, so a
 *     seated player behind the same address as a flood keeps playing. Only a brand-new token (a fresh
 *     sign-in or an hourly refresh) from that address waits for the minute to end;
 *   - an address the engine could not learn (loopback, no proxy header) is never limited, the same rule as
 *     the socket guard, so a proxy misconfiguration cannot lock the room out;
 *   - the address is the trusted one (transport/trustedProxyPeer.ts): the proxy's last hop, never a header a
 *     caller typed.
 *
 * THE NUMBER. Twice the socket guard's attempts per address. What a real client can produce: a page whose
 * session died keeps sending its dead token until its own session check signs it out (CLAUDE.md 10.10 rule
 * 4, a few seconds); if that check never ran, four tables send 48 heartbeats and at most 40 automatic HUD
 * reads a minute (src/pages/TablePage.tsx, shared/playerHudRequestBudget.ts), under 100 refused checks a
 * minute, and concurrent requests with the same token share one check. The cap leaves room for more than
 * two such pages behind one address, and the pages over it are refused exactly as GoTrue would refuse them.
 *
 * It reads no player, seat or horse. A horse sends no HTTP request: the engine acts for it in process.
 */
import {
  ATTEMPTS_PER_ADDRESS_PER_MINUTE,
  normalizeAddress,
} from '../transport/connectionFloodGuard.js';

/** Tokens GoTrue definitely refused that one address may send per minute before the round trip stops. */
export const FAILED_TOKEN_CHECKS_PER_ADDRESS_PER_MINUTE = ATTEMPTS_PER_ADDRESS_PER_MINUTE * 2;
export const FAILED_TOKEN_WINDOW_MS = 60_000;
/** Bound on the bookkeeping, so a spray of addresses cannot grow memory without limit. */
export const FAILED_TOKEN_MAX_TRACKED_ADDRESSES = 50_000;

interface Window {
  start: number;
  count: number;
}

export class FailedTokenGuard {
  private readonly failures = new Map<string, Window>();
  private refused = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** GoTrue answered and refused a token from this address. */
  noteRefusal(address: string | null | undefined): void {
    const addr = normalizeAddress(address);
    if (!addr) return;
    const at = this.now();
    let w = this.failures.get(addr);
    if (!w || at - w.start >= FAILED_TOKEN_WINDOW_MS) {
      // Delete before re-inserting: the map stays in order of window start, oldest first.
      if (w) this.failures.delete(addr);
      else if (this.failures.size >= FAILED_TOKEN_MAX_TRACKED_ADDRESSES) {
        const oldest = this.failures.keys().next();
        if (!oldest.done) this.failures.delete(oldest.value);
      }
      w = { start: at, count: 0 };
      this.failures.set(addr, w);
    }
    w.count++;
  }

  /** Is this address past its cap of refused tokens for the current minute? Counts the refusal it causes. */
  holdsBack(address: string | null | undefined): boolean {
    const addr = normalizeAddress(address);
    if (!addr) return false;
    const w = this.failures.get(addr);
    if (!w) return false;
    if (this.now() - w.start >= FAILED_TOKEN_WINDOW_MS) {
      this.failures.delete(addr);
      return false;
    }
    if (w.count < FAILED_TOKEN_CHECKS_PER_ADDRESS_PER_MINUTE) return false;
    this.refused++;
    return true;
  }

  trackedAddresses(): number {
    return this.failures.size;
  }

  prometheusLines(): string[] {
    return [
      '# HELP poker_http_failed_token_held_back_total HTTP requests answered as unauthenticated without a token check because their address passed its cap of refused tokens for the minute. Zero in normal play',
      '# TYPE poker_http_failed_token_held_back_total counter',
      `poker_http_failed_token_held_back_total ${this.refused}`,
      '# HELP poker_http_failed_token_addresses_tracked Addresses with at least one refused HTTP token in their current minute',
      '# TYPE poker_http_failed_token_addresses_tracked gauge',
      `poker_http_failed_token_addresses_tracked ${this.failures.size}`,
    ];
  }
}

export const failedTokenGuard = new FailedTokenGuard();

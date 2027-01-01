/**
 * A CACHE THAT KEEPS WHAT IS IN USE AND NOTHING ELSE (2026-12-31).
 *
 * A cache bounded only by a count keeps that count for ever: every entry a later one replaced, for every player who left
 * hours ago. Each is live memory to the garbage collector, and a full collection of the engine's heap stops every table.
 * Here one key holds one value, and a value nobody asked for in `idleMs` is dropped when the next one is stored.
 */
export class RecentlyUsed<T> {
  private readonly held = new Map<string, { value: T; usedAt: number }>();

  constructor(
    private readonly idleMs = 3 * 60_000,
    private readonly most = 4_000
  ) {}

  get size(): number {
    return this.held.size;
  }

  get(key: string, now: number): T | undefined {
    const entry = this.held.get(key);
    if (!entry) return undefined;
    // Oldest use first: the map's own order, moved only once a second so a busy key costs one write, not hundreds.
    if (now - entry.usedAt >= 1_000) {
      entry.usedAt = now;
      this.held.delete(key);
      this.held.set(key, entry);
    }
    return entry.value;
  }

  set(key: string, value: T, now: number): void {
    this.held.delete(key);
    this.held.set(key, { value, usedAt: now });
    for (const [oldest, entry] of this.held) {
      if (this.held.size <= this.most && now - entry.usedAt < this.idleMs) return;
      this.held.delete(oldest);
    }
  }

  clear(): void {
    this.held.clear();
  }
}

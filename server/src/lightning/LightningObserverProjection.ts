import type { TableStateHub } from '../transport/TableStateHub.js';

interface PublicHost {
  readonly clusterId: string;
  terminalPublicSnapshot?(): Record<string, unknown> | null;
}

/** Public physical rooms follow one complete virtual hand, never a player's room. */
export class LightningObserverProjection {
  private readonly active = new Set<PublicHost>();
  private readonly states = new Map<PublicHost, () => Record<string, unknown> | null>();
  private readonly selected = new Map<string, PublicHost>();

  constructor(
    private readonly hub: TableStateHub,
    private readonly anchors: (clusterId: string) => string[]
  ) {}

  started(host: PublicHost): void {
    this.active.add(host);
    for (const table of this.anchors(host.clusterId)) {
      const current = this.selected.get(table);
      if (current && this.active.has(current)) continue;
      this.selected.set(table, host);
      this.hub.claimPublicProjection(table, host, () =>
        this.anchors(host.clusterId).includes(table)
      );
    }
  }

  state(host: PublicHost, state: Record<string, unknown>): void {
    this.stateLazy(host, () => state);
  }

  stateLazy(host: PublicHost, buildState: () => Record<string, unknown> | null): void {
    this.started(host);
    this.states.set(host, buildState);
    for (const table of this.anchors(host.clusterId)) {
      const selected = this.selected.get(table);
      if (selected && this.active.has(selected) && selected !== host) continue;
      this.show(table, host, buildState);
    }
  }

  event(host: PublicHost, event: Record<string, unknown>): void {
    // Always forward `hand_history_saved` even when zero viewers remain so
    // TableStateHub.observedHands.take() drains completed receipts and never
    // leaks ObservedHands.finished entries when the last observer leaves mid-hand.
    const mustForwardForReceiptDrain = event.type === 'hand_history_saved';
    for (const table of this.anchors(host.clusterId)) {
      if (this.selected.get(table) !== host) continue;
      if (
        !mustForwardForReceiptDrain &&
        typeof this.hub.hasSubscribers === 'function' &&
        !this.hub.hasSubscribers(table)
      ) {
        continue;
      }
      this.hub.emitEvent(table, { ...event, table_id: table }, host);
    }
  }

  completedReceipts(host: PublicHost, handNumber: number) {
    return this.anchors(host.clusterId).flatMap((table) =>
      this.selected.get(table) === host ? this.hub.completedObserverReceipts(table, handNumber) : []
    );
  }

  /** True when at least one public observer socket is subscribed to any anchor of this cluster. */
  hasViewers(clusterId: string): boolean {
    return this.anchors(clusterId).some((table) => this.hub.hasSubscribers(table));
  }

  finished(host: PublicHost): void {
    const prevBuilder = this.states.get(host);
    this.active.delete(host);
    this.states.delete(host);
    const next = [...this.states].find(([candidate]) => candidate.clusterId === host.clusterId);
    const currentAnchors = new Set(this.anchors(host.clusterId));
    // Wave 4 P2 fix: iterate EVERY table currently mapped to `host` (including
    // anchors removed mid-hand during taper/shrink) so removed anchors never
    // leak in `this.selected` or pin finished host graphs in TableStateHub.
    const ownedTables = new Set<string>(currentAnchors);
    for (const [table, selectedHost] of this.selected) {
      if (selectedHost === host) ownedTables.add(table);
    }
    for (const table of ownedTables) {
      if (this.selected.get(table) !== host) continue;
      if (!currentAnchors.has(table)) {
        this.selected.delete(table);
        this.hub.clearLazyProviderIfOwner?.(table, host);
        continue;
      }
      // Keep the terminal public frame while waiting, instead of resurrecting
      // the cash anchor's pre-conversion hand. The next hand takes ownership.
      if (next) {
        this.show(table, next[0], next[1]);
        continue;
      }
      // Freeze a static plain snapshot behind a lightweight placeholder owner
      // so TableStateHub never retains a closure pinning the finished host.
      const terminal = host.terminalPublicSnapshot?.() ?? prevBuilder?.() ?? null;
      if (terminal) {
        const frozenCopy = { ...terminal };
        const frozenOwner: PublicHost = { clusterId: host.clusterId };
        this.show(table, frozenOwner, () => frozenCopy);
      } else {
        this.selected.delete(table);
        this.hub.clearLazyProviderIfOwner?.(table, host);
      }
    }
  }

  private show(
    table: string,
    host: PublicHost,
    buildState: () => Record<string, unknown> | null
  ): void {
    this.selected.set(table, host);
    this.hub.claimPublicProjection(table, host, () => this.anchors(host.clusterId).includes(table));
    if (typeof this.hub.publishLazy === 'function') {
      this.hub.publishLazy(
        table,
        () => {
          const state = buildState();
          return state ? ({ ...state, table_id: table, lightning_observer: true } as never) : null;
        },
        host
      );
      return;
    }
    const state = buildState();
    if (state) {
      this.hub.publish(table, { ...state, table_id: table, lightning_observer: true }, host);
    }
  }
}

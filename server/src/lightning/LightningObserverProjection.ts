import type { TableStateHub } from '../transport/TableStateHub.js';

interface PublicHost {
  readonly clusterId: string;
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
    for (const table of this.anchors(host.clusterId)) {
      if (this.selected.get(table) !== host) continue;
      if (typeof this.hub.hasSubscribers === 'function' && !this.hub.hasSubscribers(table)) {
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
    this.active.delete(host);
    this.states.delete(host);
    const next = [...this.states].find(([candidate]) => candidate.clusterId === host.clusterId);
    for (const table of this.anchors(host.clusterId)) {
      if (this.selected.get(table) !== host) continue;
      // Keep the terminal public frame while waiting, instead of resurrecting
      // the cash anchor's pre-conversion hand. The next hand takes ownership.
      if (next) this.show(table, next[0], next[1]);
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

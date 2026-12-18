/**
 * styleEvidenceIsTheSameOnEveryWorker: WHEN THE STYLE EVIDENCE FLOOR (styleEvidenceFloor.ts) LEARNS AND IS SEEDED.
 * Kept apart from the floor itself, which stays synchronous (no promise, timer or database anywhere in it; the B4
 * static law): the arming only starts the injected seed and settles on its promise.
 */
import type { HorseStyleEvidenceFloor, StyleEvidenceHand } from './styleEvidenceFloor.js';

/**
 * NO UNGATED LOAD (lead-23 ruling 2026-12-18 on styleA23's open point 3: the database is slower since the Dec 13
 * downsize). With the option off a worker does exactly what main does: no added boot read, no floor learning, no
 * floor memory, no floor counters. The floor is ARMED only while the live switch says `on` for the option (shadow
 * cannot evaluate an input option, so `on` alone arms it):
 *  - the runtime sets the arming from the switch it already refreshed for the job (applyProcessSwitches);
 *  - during the boot the switch is PEEKED (`useSwitchProbe`, worker.ts: a separate holder over the same inbox, no
 *    database read) at the points the boot would seed; armed there, the boot seeds before READY (bar A2);
 *  - armed only after READY: the seed (the one added read) starts then, off the decision path; while it runs
 *    `floor.seeding` is true and the read view does not read the floor (the decision reads the worker's own maps
 *    and `style_evidence_floor_read_unavailable` is counted); counted once by `style_evidence_floor_armed_after_ready`;
 *  - switched away from `on`: disarmed and the floor is cleared (its memory released); armed again, seeded again.
 * Memory only: the seed itself is injected (HorseExploitHydrator.seedStyleEvidenceFromFloorHands in production).
 */
export class StyleEvidenceFloorArming {
  private on = false;
  private bootDone = false;
  private seedState: 'none' | 'running' | 'done' = 'none';
  private probe: (() => boolean) | null = null;
  /** Bumped at every disarm: a seed of an earlier arming files nothing more and settles nothing. */
  private generation = 0;

  constructor(
    readonly floor: HorseStyleEvidenceFloor,
    private readonly seed: (
      learn: (hand: StyleEvidenceHand) => boolean
    ) => Promise<unknown> = async () => undefined,
    /** Counted once per arming after READY (production: style_evidence_floor_armed_after_ready). */
    private readonly onArmedAfterReady: () => void = () => {}
  ) {}

  /** Whether the floor learns and may be read: the option is switched on. */
  get armed(): boolean {
    return this.on;
  }

  /** The boot's peek at the live switch (worker.ts). Absent: the boot never arms on its own. */
  useSwitchProbe(probe: () => boolean): this {
    this.probe = probe;
    return this;
  }

  /** The boot's check: the switch as the probe reads it now (never throws; unreadable = off). */
  peek(): boolean {
    let on = false;
    try {
      on = this.probe?.() === true;
    } catch {
      on = false;
    }
    if (on !== this.on) this.set(on);
    return this.on;
  }

  /** Arm (switch says on) or disarm (anything else). Disarming clears the floor. */
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (!on) {
      this.generation++;
      this.floor.clear();
      this.floor.seeding = false;
      this.seedState = 'none';
      return;
    }
    if (this.bootDone) this.startSeed(true);
  }

  /** The boot's own seed, before READY, run only while armed. */
  async seedAtBoot(): Promise<void> {
    if (!this.on || this.seedState !== 'none') return;
    this.seedState = 'running';
    const gen = this.generation;
    try {
      await this.seed((hand) => gen === this.generation && this.floor.learn(hand, false));
    } finally {
      if (gen === this.generation && this.seedState === 'running') this.seedState = 'done';
    }
  }

  /** The boot has finished: from now on an arming seeds at once (after READY). */
  bootFinished(): void {
    this.bootDone = true;
    if (this.on && this.seedState === 'none') this.startSeed(true);
  }

  private startSeed(afterReady: boolean): void {
    if (this.seedState !== 'none') return;
    this.seedState = 'running';
    this.floor.seeding = true;
    if (afterReady) this.onArmedAfterReady();
    const gen = this.generation;
    const done = (): void => {
      if (gen !== this.generation || this.seedState !== 'running') return;
      this.seedState = 'done';
      this.floor.seeding = false;
    };
    let started: Promise<unknown>;
    try {
      started = this.seed((hand) => gen === this.generation && this.floor.learn(hand, false));
    } catch {
      done();
      return;
    }
    void started.then(done).catch(done);
  }
}

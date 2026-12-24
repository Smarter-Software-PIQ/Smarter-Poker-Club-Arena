/**
 * opponentMemoryCountsEveryHand: WHEN THE HANDS WITH NO PERSON DEALT IN ARE LOADED AND LEARNED (adapt26, 2026-12-22).
 * No ungated load: until the option is switched on (or a trial names it on a decision) nothing is read, learned or
 * kept, so an off worker boots and runs exactly as before. Switched on at boot: loaded before READY. Switched on later:
 * loaded then, off the decision path; until it is there a decision reads what it reads today and a receipt says so.
 * Once armed a worker stays armed for its life: a decision reads the added memory only with the option on, so switching
 * it off needs nothing undone. The load itself is injected (services/HorseEveryHandBoot.loadEveryHandMemory).
 */
export class EveryHandMemoryArming {
  private started: Promise<void> | null = null;
  private probe: (() => boolean) | null = null;

  constructor(
    private readonly arm: () => void,
    private readonly load: () => Promise<unknown>,
    private readonly onFailure: (err: unknown) => void = () => {}
  ) {}

  get armed(): boolean {
    return this.started !== null;
  }

  /** The boot's own look at the live switch (worker.ts). Absent: the boot never arms. */
  useSwitchProbe(probe: () => boolean): this {
    this.probe = probe;
    return this;
  }

  /** The boot step: arms and waits for the load when the switch says on; otherwise nothing. Never throws. */
  async bootLoad(): Promise<void> {
    let on = false;
    try {
      on = this.probe?.() === true;
    } catch {
      on = false;
    }
    if (on) await this.start();
  }

  /** Arm once; later calls join the first load. Never throws. */
  start(): Promise<void> {
    return (this.started ??= (async () => {
      try {
        this.arm();
        await this.load();
      } catch (err) {
        this.onFailure(err);
      }
    })());
  }
}

/**
 * ownPublicHistoryIsAsOfItsRead as the engine's main thread last handed the switch to the decision workers
 * (determ21, 2026-12-17). The shared own-public-history read cache (services/HorseOwnPublicHistory.ts) and the
 * per-worker history cache (ownPublicHistory.ts) live on the main thread, so the option that changes what they serve
 * is read here, from the same delivered configuration the workers decide under (the pattern of
 * omahaMathCore/OmahaMathCoreSwitchState.ts). Unreadable or absent: OFF. Never throws.
 */
import { optionSwitchDecisionOpts, parseOptionSwitchConfig } from '../HorseOptionSwitch.js';

let on = false;

/** Called where the client hands a worker the switch configuration (null: unreadable, which reads OFF). */
export function noteOwnPublicHistoryAsOfReadSwitchDelivered(config: unknown): void {
  try {
    const parsed = parseOptionSwitchConfig(config);
    on =
      parsed.ok &&
      (optionSwitchDecisionOpts(parsed.states) as Record<string, unknown>)
        .ownPublicHistoryIsAsOfItsRead === true;
  } catch {
    on = false;
  }
}

/** Whether the main thread serves own public history as of its read (the option is ON in the delivered switch). */
export function ownPublicHistoryIsAsOfItsReadOn(): boolean {
  return on;
}

/** Tests only. */
export function setOwnPublicHistoryAsOfReadForTest(value: boolean): void {
  on = value;
}

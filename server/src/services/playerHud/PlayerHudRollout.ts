/**
 * THE SMARTER HUD: THE ROLLOUT STAGE (2026-12-03, lane ENGINE-FIX; renamed by lane ENGINE-GAMES). DEFAULT 0.
 *
 * THIS IS A STAGED LAUNCH SWITCH AND NOTHING ELSE. It never widens WHO at a table may be answered. At every stage
 * above 0 the only caller ever sent another player's statistics is one HOLDING A SEAT AT THAT TABLE: a spectator,
 * an observer, a waiting-list player, a player seated at another table and platform staff who are not seated are
 * refused at every stage (handlers/playerHud.ts seatedTable; thePlayerHudIsForSeatedPlayersOnly.law.test.ts).
 * Owner, December 3, 2026: "AUDIENCE NEVER GETS TO SEE THAT STATS, ITS FOR INGAME USE ONLY."
 *
 * One number, the engine runtime setting `playerHud.rollout` (engine/runtimeSettings/registry.ts), read from the
 * settings store's current snapshot. The store reads the published version every 30 seconds, so a change needs no
 * engine cutover and no edit of the engine host's environment file.
 *
 *   0  OFF. Every /hud route answers the router's own 404 before authentication. No hand is recorded, no store is
 *      created, no timer runs. Exactly the behaviour of an engine without the HUD.
 *   1  PLATFORM STAFF ONLY. A caller whose profiles.role is one of PLAYER_HUD_STAFF_ROLES (read by the engine with
 *      the service client, for the user of the caller's own token) is served as at 2. EVERY OTHER CALLER (signed
 *      out, a member, a viewer on trial, anyone) is sent the same 404 body as at 0. Hands are recorded only while a
 *      staff viewer has been served inside the last PLAYER_HUD_STAFF_SESSION_MS; with no staff viewer the recorder
 *      does what it does at 0.
 *   2  EVERY ENTITLED SEATED PLAYER. Members, and viewers on their one trial (PlayerHudEntitlement.ts). Every accepted hand
 *      is recorded.
 *
 * THE ENVIRONMENT VARIABLE IS A HARD OFF ONLY. PLAYER_VIP_HUD=off forces 0 whatever is published. Any other value,
 * or none, leaves the published number in charge: nothing in the environment can turn the HUD on.
 *
 * WHAT A VALUE THAT CANNOT BE READ MEANS. A missing snapshot, a value that is not 0, 1 or 2, or a settings store
 * that never started all read as 0.
 *
 * STAFF. The list is the database's own (fn_is_platform_admin: 'admin', 'superadmin', 'god'), the list
 * handlers/admin.ts states for arena table admin. The client's navigation list (src/utils/platformRoles.ts) also
 * accepts the historical spelling 'super_admin', which the database does not; the engine follows the database.
 */
import { engineRuntimeSettings } from '../../engine/runtimeSettings/index.js';

export const PLAYER_HUD_ROLLOUT_SETTING = 'playerHud.rollout' as const;
/** the compiled default of the setting: off */
export const PLAYER_HUD_ROLLOUT_COMPILED = 0 as const;
export const PLAYER_HUD_ROLLOUT_OFF = 0 as const;
export const PLAYER_HUD_ROLLOUT_STAFF = 1 as const;
export const PLAYER_HUD_ROLLOUT_EVERYONE = 2 as const;
export type PlayerHudRollout = 0 | 1 | 2;

/** the engine environment variable; only the value `off` means anything */
export const PLAYER_HUD_OPTION_ENV = 'PLAYER_VIP_HUD' as const;
export const PLAYER_HUD_ENV_HARD_OFF = 'off' as const;

export const PLAYER_HUD_STAFF_ROLES: readonly string[] = Object.freeze([
  'admin',
  'superadmin',
  'god',
]);
/** at rollout 1 the recorder runs this long after a staff viewer was last served */
export const PLAYER_HUD_STAFF_SESSION_MS = 15 * 60_000;

/** Is this profiles.role value platform staff (the database's list; trimmed, case-blind). */
export function isPlayerHudStaffRole(role: unknown): boolean {
  return typeof role === 'string' && PLAYER_HUD_STAFF_ROLES.includes(role.trim().toLowerCase());
}

/** The rollout a settings snapshot sets: 0 unless the value is exactly 1 or 2. */
export function playerHudRolloutFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): PlayerHudRollout {
  const value = snapshot?.values?.[PLAYER_HUD_ROLLOUT_SETTING];
  return value === 1 || value === 2 ? value : 0;
}

let forced: PlayerHudRollout | null = null;
let staffServedAt = Number.NEGATIVE_INFINITY;

/** The rollout right now (see the table above). Never throws. */
export function playerHudRollout(): PlayerHudRollout {
  if (forced !== null) return forced;
  try {
    if (process.env[PLAYER_HUD_OPTION_ENV] === PLAYER_HUD_ENV_HARD_OFF) return 0;
    return playerHudRolloutFrom(engineRuntimeSettings().current());
  } catch {
    return 0;
  }
}

/** A staff viewer was admitted just now (rollout 1): the recorder runs for PLAYER_HUD_STAFF_SESSION_MS from here. */
export function notePlayerHudStaffServed(now: number = Date.now()): void {
  if (Number.isFinite(now) && now > staffServedAt) staffServedAt = now;
}

/**
 * Is the recorder (the format and versus store, and the lifetime profile store's second arming reason) to run now.
 * 0: never. 2: always. 1: only inside a staff viewer's session.
 */
export function playerHudRecording(now: number = Date.now()): boolean {
  const rollout = playerHudRollout();
  if (rollout === 2) return true;
  if (rollout !== 1) return false;
  return now - staffServedAt < PLAYER_HUD_STAFF_SESSION_MS;
}

/** Test hook: force the rollout (null returns to the settings store) and forget any staff session. */
export function setPlayerHudRolloutForTest(rollout: PlayerHudRollout | null): void {
  forced = rollout;
  staffServedAt = Number.NEGATIVE_INFINITY;
}

/**
 * THE HUD REQUEST BUDGET, ONE COPY FOR THE ENGINE AND THE CLIENT (2026-12-21).
 *
 * The engine counts every HUD request of one viewer together, across /hud/table, /hud/player and /hud/me
 * (handlers/playerHud.ts). The client decides how often it asks (src/services/playerHud/PlayerHudService.ts).
 * Until this file each side typed its own number: the engine wrote 60 with a comment about "a player at four
 * tables asking once a hand", the client spaced its reads per table, and four tables of quick hands asked 80
 * times a minute. The client was fixed on 2026-12-20; the engine's 60 stayed a typed number that nothing tied
 * to what the client sends, so the next change of the client's pace could pass every check and be refused in
 * production again.
 *
 * So the pace is written here once and the engine's cap is COMPUTED from it:
 *
 *   automatic reads  PLAYER_HUD_TABLE_READS_PER_MINUTE   what the page asks by itself, all tables together
 *   the viewer's taps PLAYER_HUD_VIEWER_TAPS_PER_MINUTE  a popup or own-numbers read the viewer opens; never
 *                                                         delayed by the client, so the engine leaves room
 *   the engine's cap  the sum of the two
 *
 * This file holds numbers only and imports nothing, so it is safe in the browser bundle and in the engine
 * image (the image copies server/src). It reads no player, seat or horse: the budget is per signed-in viewer.
 */

/** The window every number below is counted in, on both sides. */
export const PLAYER_HUD_BUDGET_WINDOW_MS = 60_000;

/** Automatic table reads of every open table together, per window (the client never starts more). */
export const PLAYER_HUD_TABLE_READS_PER_MINUTE = 40;

/**
 * Room the engine leaves for the viewer's own taps on top of the automatic reads: one tap for every two
 * automatic reads, a popup or own-numbers read every three seconds for a whole minute. Answers are cached
 * by the client, so a real viewer stays far below it.
 */
export const PLAYER_HUD_VIEWER_TAPS_PER_MINUTE = PLAYER_HUD_TABLE_READS_PER_MINUTE / 2;

/** What the engine accepts from one viewer per window: derived, never typed in. */
export const PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE =
  PLAYER_HUD_TABLE_READS_PER_MINUTE + PLAYER_HUD_VIEWER_TAPS_PER_MINUTE;

/**
 * WHEN A DIAMOND SPINS PAGE HOLDS ITS EXITS (owner ruling 2026-12-22: "just
 * don't give them the option to not play, they have to play the game in order
 * to leave the page"). One rule for the wheel and the four games, and the one
 * thing it must never do: trap a player on a game that cannot start.
 */
import { describe, expect, it } from 'vitest';
import {
  awardUnplayable,
  clearAwardUnplayable,
  markAwardUnplayable,
  mustPlayHold,
} from '../../src/utils/diamondSpinsHold';

const free = { inFlight: false, owed: false, cannotPlay: false, unreachable: false };

describe('mustPlayHold', () => {
  it('holds nothing when no game is owed and nothing is in flight', () => {
    expect(mustPlayHold(free)).toBe(false);
  });
  it('holds an unplayed game, and money in flight', () => {
    expect(mustPlayHold({ ...free, owed: true })).toBe(true);
    expect(mustPlayHold({ ...free, inFlight: true })).toBe(true);
  });
  it('lets go of an owed game that cannot be played right now', () => {
    expect(mustPlayHold({ ...free, owed: true, cannotPlay: true })).toBe(false);
  });
  it('still holds money in flight through a break: the round is open at the server', () => {
    expect(mustPlayHold({ ...free, inFlight: true, cannotPlay: true })).toBe(true);
  });
  it('lets go of everything once the page has refreshed itself and still cannot reach the game', () => {
    expect(mustPlayHold({ inFlight: true, owed: true, cannotPlay: false, unreachable: true })).toBe(
      false
    );
  });
});

describe('what the game page tells the wheel', () => {
  it('marks an award unplayable for a while, and clears it the moment it can be played', () => {
    const now = 5_000_000;
    expect(awardUnplayable('award-a', now)).toBe(false);
    markAwardUnplayable('award-a', now);
    expect(awardUnplayable('award-a', now + 60_000)).toBe(true);
    expect(awardUnplayable('award-b', now)).toBe(false);
    // The hint expires by itself, so a stale one cannot open the wheel's hold for ever.
    expect(awardUnplayable('award-a', now + 5 * 60_000)).toBe(false);
    markAwardUnplayable('award-a', now);
    clearAwardUnplayable('award-a');
    expect(awardUnplayable('award-a', now)).toBe(false);
    expect(awardUnplayable(null)).toBe(false);
  });
});

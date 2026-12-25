import { describe, expect, it } from 'vitest';
import {
  STILL_HERE_MESSAGE,
  noteHeroTapped,
  noteHeroTimeout,
} from '../../src/lib/tablePresenceNotices';

describe('are-you-still-here (2026-12-06)', () => {
  it('warns on the first timeout, the last turn before the engine sits the player out', () => {
    const a = noteHeroTimeout(0);
    expect(a.warn).toBe(true);
    // The second sits them out; the sitting-out bar takes over from here.
    expect(noteHeroTimeout(a.streak).warn).toBe(false);
  });

  it('any tap starts the streak again, so the next timeout warns again', () => {
    const a = noteHeroTimeout(noteHeroTimeout(0).streak);
    expect(a.streak).toBe(2);
    expect(noteHeroTimeout(noteHeroTapped()).warn).toBe(true);
  });
});

describe('the words obey the popup rule (CLAUDE.md 5.7)', () => {
  for (const msg of [STILL_HERE_MESSAGE]) {
    it(msg, () => {
      expect(msg).not.toContain('—');
      for (const word of msg.split(/\s+/)) {
        const first = word.replace(/^[^A-Za-z]+/, '').charAt(0);
        if (first) expect(first).toBe(first.toUpperCase());
      }
    });
  }
});

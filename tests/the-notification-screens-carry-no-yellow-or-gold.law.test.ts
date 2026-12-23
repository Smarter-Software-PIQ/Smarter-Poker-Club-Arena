/**
 * THE NOTIFICATION SCREENS CARRY NO YELLOW OR GOLD
 *
 * Dan, 2026-12-17: "we don't use yellow anywhere on smarter.poker".
 *
 * WHAT WAS WRONG
 *
 * The notifications page lit tournament, achievement and announcement rows
 * with a brass disc (#b8902f), which reads as gold. The in-app warning
 * alert used var(--accent-gold), the join notice's pending line was a pale
 * yellow, and the old row sheet marked unread rows with #ffd700. None of it
 * was caught because no test looked at colour on these screens; each value
 * was picked by hand and looked "premium" in isolation.
 *
 * THE GUARD
 *
 * Every colour literal in the notification screens is converted to hue,
 * saturation and lightness. A saturated colour in the yellow-to-gold band
 * fails, and so does any reference to the gold tokens. Orange (the warning
 * light) and every other hue stay allowed.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');

/** Every source file whose name says it is about notifications, so a new
 *  module (like the shared palette that copied brass back in on 2026-12-18)
 *  is covered the day it lands, plus the screens that are not named that way. */
function notificationFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(resolve(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(resolve(ROOT, rel)).isDirectory()) out.push(...notificationFiles(rel));
    else if (/notif/i.test(name) && /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name))
      out.push(rel);
  }
  return out;
}

const NAMED = [
  'src/pages/NotificationsPage.tsx',
  'src/pages/NotificationsPage.css',
  'src/components/notifications/InAppAlerts.css',
  'src/components/notifications/InAppAlerts.tsx',
  'src/components/notifications/JoinNoticeActions.css',
  'src/components/notifications/NotificationItem.css',
  'src/components/notifications/FirstRunPushPrompt.css',
  'src/components/notifications/PushEnableBanner.css',
  'src/lib/notificationDisplay.ts',
];
/** Table celebrations that only share the word, not the notification screens. */
const NOT_NOTIFICATION_SCREENS = ['src/components/bbj/BBJHitNotification.css'];
const FILES = [...new Set([...NAMED, ...notificationFiles('src')])]
  .filter((f) => !NOT_NOTIFICATION_SCREENS.includes(f))
  .sort();

/** Comments explain the old colours; the guard reads code, not prose. */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function hsl(r: number, g: number, b: number) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === R) h = ((G - B) / d) % 6;
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

function colours(src: string): Array<{ text: string; r: number; g: number; b: number }> {
  const out: Array<{ text: string; r: number; g: number; b: number }> = [];
  for (const m of src.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
    let hex = m[1];
    if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
    out.push({
      text: m[0],
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    });
  }
  for (const m of src.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    out.push({ text: m[0], r: +m[1], g: +m[2], b: +m[3] });
  }
  return out;
}

/** Yellow through gold and brass: hue 38-70 degrees with real saturation. */
const isYellowOrGold = ({ r, g, b }: { r: number; g: number; b: number }) => {
  const { h, s, l } = hsl(r, g, b);
  return h >= 38 && h <= 70 && s >= 0.3 && l >= 0.15 && l <= 0.92;
};

describe('the notification screens carry no yellow or gold', () => {
  it('covers the shared notification palette and every notification-named file', () => {
    expect(FILES).toContain('src/lib/notificationDisplay.ts');
    expect(FILES.length).toBeGreaterThan(NAMED.length);
  });

  it('the hue check itself catches the colours that were removed', () => {
    for (const [r, g, b] of [
      [0xb8, 0x90, 0x2f],
      [0xff, 0xd7, 0x00],
      [0xff, 0xe9, 0x8a],
      [241, 196, 15],
    ]) {
      expect(isYellowOrGold({ r, g, b })).toBe(true);
    }
    // The warning light is orange, the tournament disc violet: both pass.
    expect(isYellowOrGold({ r: 0xf7, g: 0x93, b: 0x1a })).toBe(false);
    expect(isYellowOrGold({ r: 0x6d, g: 0x4f, b: 0xc4 })).toBe(false);
  });

  for (const file of FILES) {
    it(`${file} has no yellow or gold colour`, () => {
      const src = strip(readFileSync(resolve(ROOT, file), 'utf8'));
      const bad = colours(src)
        .filter(isYellowOrGold)
        .map((c) => c.text);
      expect(bad).toEqual([]);
      expect(src).not.toMatch(/--accent-gold|\bgold\b|\bBRASS\b/i);
    });
  }
});

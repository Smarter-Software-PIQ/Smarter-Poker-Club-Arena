/**
 * THE MONEY AND MESSENGER SCREENS CARRY NO YELLOW
 *
 * Dan, 2026-12-31, on the invoice screens: "change all yellow font to another
 * color". 2026-12-17: "we don't use yellow anywhere on smarter.poker".
 *
 * WHY IT BROKE. Each screen picked its own amber, gold or pale yellow by hand
 * for Unpaid, Pending and Overdue, and no test read a colour on these screens.
 *
 * THE GUARD. Files are found by name, so a new invoice, union, agent, wallet,
 * cashier, statement or settlement file is covered the day it lands. A colour
 * in the yellow to amber band fails. Overdue and other problems are red;
 * waiting is ice blue.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const NAME =
  /\/(union|agent|settle|cashier|wallet|credit|invoice|statement|commission|rakeback|payout|PlayerWallet|ClubData)[^/]*\.(css|tsx?|jsx?|mjs)$/i;
const FOLDER = /^src\/components\/(union|agent|wallet|messenger)\/.*\.(css|tsx?|jsx?|mjs)$/;

const FILES = ['src/pages', 'src/components']
  .flatMap((dir) =>
    readdirSync(resolve(ROOT, dir), { recursive: true }).map(
      (f) => `${dir}/${String(f).replaceAll('\\', '/')}`
    )
  )
  .filter((f) => (NAME.test(f) || FOLDER.test(f)) && !/\.test\./.test(f))
  .sort();

const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function isYellow(r: number, g: number, b: number) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (max !== r && max !== g) return false;
  if (d === 0 || d / max <= 0.28 || max <= 128) return false;
  const h = max === r ? 60 * ((g - b) / d) : 60 * ((b - r) / d + 2);
  return h >= 30 && h <= 70;
}

function yellows(source: string) {
  const found: string[] = [];
  for (const m of code(source).matchAll(
    /(?<!&)#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(([^()]*)\)/gi
  )) {
    let rgb: number[];
    if (m[1]) {
      const hex = m[1].length < 6 ? m[1].replace(/./g, '$&$&') : m[1];
      rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    } else rgb = (m[2].match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    if (rgb.length === 3 && isYellow(rgb[0], rgb[1], rgb[2])) found.push(m[0]);
  }
  for (const m of code(source).matchAll(
    /(?:color|background|border)[^;:\n]*:\s*['"]?(yellow|gold|goldenrod|amber)\b/gi
  ))
    found.push(m[0]);
  return found;
}

describe('the money and Messenger screens carry no yellow', () => {
  it('finds the screens it guards', () => {
    expect(FILES.length).toBeGreaterThan(60);
    expect(FILES).toContain('src/components/messenger/dock/MessengerDock.css');
    expect(FILES).toContain('src/pages/UnionStatementsPage.module.css');
  });

  it('catches the colours that shipped, and lets red and blue through', () => {
    for (const c of ['#d98e04', '#f59e0b', '#ffe98a', '#ffd700', 'rgba(245, 158, 11, 0.16)'])
      expect(yellows(`a { color: ${c}; }`), c).toHaveLength(1);
    for (const c of ['#e41e3f', '#ff8a93', '#86daff', '#0866ff', '#31a24c', '#f4f8ff'])
      expect(yellows(`a { color: ${c}; }`), c).toHaveLength(0);
  });

  it('no guarded file uses one', () => {
    const bad = FILES.flatMap((f) =>
      yellows(readFileSync(resolve(ROOT, f), 'utf8')).map((c) => `${f}: ${c}`)
    );
    expect(bad).toEqual([]);
  });
});

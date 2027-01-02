/**
 * LAW: A TOURNAMENT STARTING SOON IS ANNOUNCED ON THE BAR AND NOWHERE ELSE (2027-01-02).
 *
 * Owner: "on mobile devices, when the Starting soon banner appears at the top, it
 * also displays a slide in notification at the top, stop or remove that slide in
 * notifications for tournaments starting soon."
 *
 * Three toasts repeated the bar: five minutes and ninety seconds for an entrant, and
 * one about a cheap event for everybody else. They are gone. The bar's own behaviour
 * through the last five minutes is driven in tests/unit/tickerRefreshRecovery.test.tsx.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '../src');
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '');
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));

describe('the starting-soon bar speaks once', () => {
  it('the bar has no way to raise a toast', () => {
    const ticker = code(
      readFileSync(join(SRC, 'components/tournament/TournamentStartingTicker.tsx'), 'utf8')
    );
    expect(ticker).toContain('startingSoonItem(');
    expect(ticker).not.toMatch(/busToast|SHOW_TOAST|useToast|masterBus/);
  });

  it('no toast anywhere in the client says a tournament starts in so many minutes', () => {
    const offenders = files.filter((f) =>
      /(?:busToast|toast(?:\.\w+)?|showToast)\(\s*[`'"][^`'"]*(?:starts in|starting soon|is starting)/i.test(
        code(readFileSync(join(SRC, f), 'utf8'))
      )
    );
    expect(offenders).toEqual([]);
  });
});

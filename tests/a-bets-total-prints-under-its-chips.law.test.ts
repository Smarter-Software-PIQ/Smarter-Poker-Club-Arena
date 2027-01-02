import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import postcss, { type Rule } from 'postcss';

/**
 * Dan, 2027-01-01: "IN THE LIVE GAME PLAY, PUT THE TOTAL OF ANY CHIP BET UNDER
 * THE CHIPS, NOT TO THE RIGHT." Every seat, every ring, every screen.
 *
 * The same day, of the late registration key under the lobby: "FONT IS TOO
 * LARGE AND NEEDS TO BE FIXED." A flat font size there ignored the --fit that
 * useFitText writes, so the label ran off both ends of the key.
 */
const rules = (file: string) => {
  const found: Rule[] = [];
  postcss.parse(readFileSync(file, 'utf8')).walkRules((rule) => void found.push(rule));
  return found;
};
const value = (rule: Rule, prop: string) => {
  let last: string | undefined;
  rule.walkDecls(prop, (decl) => void (last = decl.value));
  return last;
};

const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.css'))
  .map((file) => join('src', file));

describe("a bet's total prints under its chips", () => {
  it('stands the seat stack and its amount in a column', () => {
    const base = rules('src/components/table/ChipPhysics.css').find(
      (rule) => rule.selector === '.chip-physics.cp--compact'
    );
    expect(base && value(base, 'flex-direction')).toBe('column');
  });

  it('is never turned back into a row by a seat side, a ring or a breakpoint', () => {
    for (const file of sheets)
      for (const rule of rules(file)) {
        if (!/\.(?:chip-physics|cp--compact)(?![\w-])[^\s>]*$/.test(rule.selector)) continue;
        const direction = value(rule, 'flex-direction');
        expect(direction ?? 'column', `${file}: ${rule.selector}`).toBe('column');
      }
  });
});

describe('the register key in the tournament lobby footer', () => {
  it('sizes every line from --fit, so no label can run off the key', () => {
    const labels = [
      'src/components/lobby/MttConsole.css',
      'src/components/lobby/MttSurfaces.css',
      'src/components/lobby/ArenaLobbyConsole.css',
      'src/pages/tournament/TournamentLobbySmarterDesign.css',
    ]
      .flatMap(rules)
      .filter((rule) =>
        /\.details-footer .*\.tournament-register-button__text/.test(rule.selector)
      );
    expect(labels.length).toBeGreaterThan(0);
    for (const rule of labels)
      for (const prop of ['font', 'font-size']) {
        const size = value(rule, prop);
        if (size !== undefined) expect(size, rule.selector).toContain('var(--fit');
      }
  });
});

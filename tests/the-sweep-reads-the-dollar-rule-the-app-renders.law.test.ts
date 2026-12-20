/**
 * LAW: the production sweep forbids exactly the dollar signs the app removes.
 *
 * On 2026-12-17 the owner allowed one dollar sign, a VIP price. The display
 * layer learned it and the sweep's own copy of the rule did not, so every page
 * that prices VIP failed production verification while it was correct.
 */
import { describe, expect, it } from 'vitest';
import { arenaDisplayText } from '../src/lib/arenaDisplay/text';
import { vipUsd } from '../src/lib/arenaDisplay/vipUsd';
import { FORBIDDEN_DOLLAR } from './e2e/routes/utils';

const JOINER = '\u2060';
const CASES = [
  'No Money Here',
  '$5',
  'Pot: $',
  `${JOINER}$`,
  `${JOINER}$ 5`,
  `${JOINER}$1`,
  `VIP ${JOINER}$1 Then $2`,
  '\uFF045',
  '\uFE695',
  String.fromCodePoint(0x1f4b0),
  String.fromCodePoint(0x1f4b2),
  String.fromCodePoint(0x1f4b5),
];

describe('the sweep and the display layer hold one dollar rule', () => {
  it.each(CASES)('agree on %j', (text) => {
    expect(FORBIDDEN_DOLLAR.test(text)).toBe(arenaDisplayText(text) !== text);
  });

  it('accepts the VIP price the app writes and refuses a bare one', () => {
    expect(vipUsd(1)).toContain('$');
    expect(FORBIDDEN_DOLLAR.test(vipUsd(1))).toBe(false);
    expect(FORBIDDEN_DOLLAR.test('$1')).toBe(true);
  });
});

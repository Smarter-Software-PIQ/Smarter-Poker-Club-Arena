/**
 * Every converted VIP price reaches the screen as "$1" and "$20" (Dan,
 * 2026-12-17: "THEY SHOULD BOTH SAY $1"). These lines go through the real
 * jsx runtime, which applies arenaDisplayText to children and attributes, so
 * a price written without vipUsd would render with its dollar sign stripped.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  VIP_INTRO_PRICE_LINE,
  VIP_INTRO_VERIFY_CONTACT_LINE,
  VIP_REGULAR_PRICE_LINE,
} from '../../src/hooks/useVipIntroEligibility';
import {
  BANKROLL_CHALLENGE_RULES,
  KINGFISH_SIGNUP_BONUS_RULES,
} from '../../src/config/bankrollChallengeRules';
import { vipUsd } from '../../src/lib/arenaDisplay/vipUsd';
import { formatPopupText } from '../../src/utils/popupStyle';

const visible = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\u2060/g, '');

function rendered(text: string): string {
  return visible(renderToStaticMarkup(<p title={text}>{text}</p>));
}

describe('converted VIP prices render with a dollar sign', () => {
  it('the membership offer lines show $1 and $20', () => {
    expect(rendered(VIP_INTRO_PRICE_LINE)).toContain(
      'First Month $1 With 500 Diamonds And 25 Chips, Then $20 Per Month With 20 Promo Chips, 500 Diamonds And VIP.'
    );
    expect(rendered(VIP_REGULAR_PRICE_LINE)).toContain('$20 Per Month.');
    expect(rendered(VIP_INTRO_VERIFY_CONTACT_LINE)).toContain('The $1 First Month');
  });

  it('the price survives as an attribute too', () => {
    const html = renderToStaticMarkup(<button aria-label={VIP_INTRO_PRICE_LINE} />);
    expect(html.replace(/\u2060/g, '')).toContain('aria-label="First Month $1 With');
  });

  it('the bankroll challenge rules that name VIP show $1', () => {
    const lines = [...BANKROLL_CHALLENGE_RULES, ...KINGFISH_SIGNUP_BONUS_RULES]
      .map((rule) => rule.line)
      .filter((line) => line.includes('VIP'));
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(rendered(line)).toMatch(/\$1\b/);
      expect(rendered(line)).not.toMatch(/\bUSD\b/);
    }
  });

  it('the membership tab price and subscribe button show $1 and $20', () => {
    expect(rendered(vipUsd(1))).toBe('$1');
    expect(rendered(vipUsd(20))).toBe('$20');
    expect(rendered(`Subscribe For ${vipUsd(1)}`)).toBe('Subscribe For $1');
    expect(visible(formatPopupText(`Subscribe For ${vipUsd(1)}`))).toBe('Subscribe For $1');
  });

  it('a plain dollar written without vipUsd is still stripped', () => {
    expect(rendered('Then $20 Per Month')).toBe('Then 20 Per Month');
  });
});

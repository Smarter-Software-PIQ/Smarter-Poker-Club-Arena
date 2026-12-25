/**
 * Dan, 2026-12-25: "THERE IS NO $10 VIP PRICE". VIP by card is the $1 first
 * month, then $20 a month. A `comeback` state at $10 reached the menu row on
 * 2026-11-27 (World Hub PR #3135) without his order; nobody was ever charged
 * it. It is removed, and this keeps it and any other invented price out.
 *
 * Dan, the same day, on returning members: "THEY PAY $20 OR DON'T GET IT, THEY
 * CAN QUIT ANYTIME THEY WANT, BUT WE AREN'T REDUCING THE PRICE EVER."
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VIP_MENU_AFTER_TERM_STATES,
  VIP_MENU_OFFER_STATES,
  VIP_MENU_PRICE_CENTS,
  parseVipMenuOffer,
  vipSignupRowCopy,
  type VipMenuOffer,
} from '../src/lib/vipMenuOffer';

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

describe('VIP has two card prices: $1 for the first month, then $20', () => {
  it('knows no price but those two', () => {
    expect(VIP_MENU_PRICE_CENTS).toEqual({ intro: 100, regular: 2000 });
    expect(VIP_MENU_OFFER_STATES).not.toContain('comeback');
    expect(VIP_MENU_AFTER_TERM_STATES).toEqual(['intro', 'regular', 'unknown']);
  });

  it('reads a server answer that names the retired $10 state as unknown, with no price', () => {
    const base = { version: 1, regularCents: 2000, termEndsAt: null, afterTermState: null };
    const retired = parseVipMenuOffer({ ...base, state: 'comeback', firstPeriodCents: 1000 });
    expect(retired.state).toBe('unknown');
    const after = parseVipMenuOffer({
      ...base,
      state: 'term_ending',
      firstPeriodCents: 1000,
      termEndsAt: '2026-12-24T18:00:00Z',
      afterTermState: 'comeback',
    });
    expect(after.state).toBe('unknown');
    // A $10 first month is refused under every state that names a price.
    for (const state of ['intro', 'regular']) {
      expect(parseVipMenuOffer({ ...base, state, firstPeriodCents: 1000 }).state).toBe('unknown');
    }
    for (const offer of [retired, after]) {
      const copy = vipSignupRowCopy(offer, { variant: 'a', native: false });
      expect(copy.pill).toBeNull();
      expect(copy.line).not.toMatch(/\$/);
    }
  });

  it('offers a member who used the $1 month the full $20 and nothing cheaper', () => {
    const base = { version: 1, state: 'regular', regularCents: 2000 };
    const extra = { termEndsAt: null, afterTermState: null };
    const returning = parseVipMenuOffer({ ...base, ...extra, firstPeriodCents: 2000 });
    expect(returning.state).toBe('regular');
    const copy = vipSignupRowCopy(returning, { variant: 'a', native: false });
    expect((copy.pill ?? '').replace(/\u2060/g, '')).toBe('$20/Month');
    // Any reduced first month for that member is refused, whatever the amount.
    for (const firstPeriodCents of [100, 500, 1000, 1500, 1900]) {
      expect(parseVipMenuOffer({ ...base, ...extra, firstPeriodCents }).state).toBe('unknown');
    }
  });

  it('prints only $1 and $20 in any words the row can say', () => {
    const offer = (state: string, cents: number | null, afterTermState: string | null = null) =>
      ({
        state,
        firstPeriodCents: cents,
        regularCents: 2000,
        termEndsAt: afterTermState ? '2026-12-24T18:00:00Z' : null,
        afterTermState,
      }) as VipMenuOffer;
    const all = [
      offer('intro', 100),
      offer('verify', null),
      offer('regular', 2000),
      offer('update_card', null),
      offer('term_ending', 100, 'intro'),
      offer('term_ending', 2000, 'regular'),
      offer('term_ending', null, 'unknown'),
      offer('unknown', null),
    ];
    for (const o of all) {
      for (const variant of ['a', 'b'] as const) {
        const c = vipSignupRowCopy(o, { variant, native: false });
        const amounts = `${c.line} ${c.pill ?? ''}`.replace(/\u2060/g, '').match(/\$\d+/g) ?? [];
        for (const amount of amounts)
          expect(['$1', '$20'], `${o.state}: ${amount}`).toContain(amount);
      }
    }
  });

  it('carries no comeback price anywhere in the client source', () => {
    for (const file of sources('src')) {
      const text = readFileSync(file, 'utf8');
      // The one file that states the ruling may name what was removed, in a comment.
      const code = file.endsWith(join('lib', 'vipMenuOffer.ts'))
        ? text.replace(/\/\*[\s\S]*?\*\//g, '')
        : text;
      // The word alone is not banned: only beside VIP, where it named the $10 price.
      if (/vip/i.test(file) || /vip/i.test(code)) expect(code, file).not.toMatch(/comeback/i);
      expect(code, file).not.toMatch(/vipUsd\(10\)/);
    }
  });
});

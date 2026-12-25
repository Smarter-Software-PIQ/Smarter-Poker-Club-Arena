import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cssDecls, cssRules } from '../helpers/cssDecls';

/**
 * The Cashier's Send Out / Send Ticket amount field is a transparent input on
 * a painted plate that is about 33px tall on a phone. Post-deploy run
 * 46083886144 measured the field itself at 30.3px. The field keeps a 44px
 * touch target centred on the plate (the plate is a centring flex row), so
 * its text stays where the plate paints it.
 */
const css = readFileSync('src/pages/CashierTradePage.module.css', 'utf8');
const FIELDS = ['.console input.entryInput', '.console select.entrySelect'];

/* PARSED, NOT SEARCHED (2026-12-24): this read the first rule with the name and
   never the ones after it, which included the rule the live dress uses. */
describe('the Cashier amount field is a 44px touch target', () => {
  it.each(FIELDS)('%s keeps a 44px minimum height on every screen', (field) => {
    expect(cssDecls(css, field)['min-height']).toBe('44px');
  });

  it('the live #SmarterDesign dress keeps it too', () => {
    const live = cssDecls(
      css,
      '.console:global(.sc--sd) .entryRow :is(input.entryInput, select.entrySelect, select.walletSelect)'
    );
    expect(live['min-height']).toBe('44px');
  });

  it('no rule in any media block shrinks it', () => {
    const rules = cssRules(
      css,
      (s) => /\.(entryInput|entrySelect)\b[^ ]*$/.test(s) || /\.entryInput,/.test(s)
    );
    expect(rules.length).toBeGreaterThan(2);
    for (const { decls, media, selectors } of rules)
      for (const prop of ['min-height', 'max-height', 'height']) {
        const px = /^([\d.]+)(px)?$/.exec(decls[prop] ?? '');
        if (px)
          expect(
            Number(px[1]),
            `${media.join()} ${selectors.join()} ${prop}`
          ).toBeGreaterThanOrEqual(44);
      }
  });

  it('the plate still centres the field, so the taller target paints nothing new', () => {
    expect(cssDecls(css, '.console .entryRowPlate')).toMatchObject({
      display: 'flex',
      'align-items': 'center',
    });
    for (const field of FIELDS)
      expect(cssDecls(css, field)).toMatchObject({ background: 'transparent', border: '0' });
  });
});

/**
 * LAW: nothing in the Poker Arena drawer is squeezed.
 *
 * The drawer (.drawer in HamburgerMenu.module.css) is a scrolling flex column.
 * A child left at the default flex-shrink: 1 is pressed down to its min-height
 * and its content is cut off instead of the drawer scrolling. That has shipped
 * twice: the utility rail (CLOSE hanging 4px over the first row) and, on
 * 2026-12-17, the Sign Up For VIP plate, whose second line ran out of the
 * plate and whose "$1" price pill was clipped away on the live site. Unit
 * tests (jsdom) do no layout and the plate's renders were taken outside the
 * drawer, so neither could see it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const MENU = strip(
  readFileSync(resolve(__dirname, '../src/components/navigation/HamburgerMenu.module.css'), 'utf8')
);
const PLATE = strip(
  readFileSync(resolve(__dirname, '../src/components/vip/VipSignupPlate.module.css'), 'utf8')
);

describe('no drawer row is squeezed', () => {
  it('the drawer is the scrolling flex column this law exists for', () => {
    const drawer = MENU.match(/\n\.drawer\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(drawer).toMatch(/display:\s*flex/);
    expect(drawer).toMatch(/flex-direction:\s*column/);
    expect(drawer).toMatch(/overflow-y:\s*auto/);
  });

  it('every direct child of the drawer keeps its own height', () => {
    const rule = MENU.match(/\.drawer\s*>\s*\*\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/flex-shrink:\s*0/);
    // No later rule lets a drawer child shrink again.
    expect(MENU).not.toMatch(/flex-shrink:\s*[1-9]/);
  });

  it('the Sign Up For VIP plate never shrinks, wherever it is placed', () => {
    const plate = PLATE.match(/\n?\.plate\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(plate).toMatch(/flex:\s*0 0 auto/);
  });
});

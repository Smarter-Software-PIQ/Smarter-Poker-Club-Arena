/** Preserve a continuous diffusion layer while restoring room detail (2026-12-30). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import postcss from 'postcss';

const read = (p: string) => readFileSync(resolve(__dirname, '../', p), 'utf8');

function declarations(css: string, selector: string) {
  const out: Record<string, string> = {};
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector === selector) rule.walkDecls((d) => (out[d.prop] = d.value));
  });
  return out;
}

describe('the table room is blurred', () => {
  const css = read('src/pages/TablePage.css');
  const page = read('src/pages/TablePage.tsx');

  it('one full-page layer keeps fine detail without a seam behind the dock', () => {
    expect(declarations(css, '.table-room-blur')).toEqual({
      position: 'absolute',
      inset: '0',
      'z-index': '0',
      'pointer-events': 'none',
      background: 'rgba(2, 6, 12, 0.1)',
      '-webkit-backdrop-filter': 'blur(1px) saturate(1.08) contrast(1.04)',
      'backdrop-filter': 'blur(1px) saturate(1.08) contrast(1.04)',
    });
  });

  it('composites the sharpened static skin independently of moving game elements', () => {
    const art = declarations(css, '.table-art');
    expect(art['will-change']).toBe('opacity');
    expect(art.filter).toContain('var(--sp-felt-detail');
    expect(declarations(css, '.table-felt').filter).toBeUndefined();
  });

  it('the room filter never affects the felt or controls', () => {
    const container = declarations(css, '.table-container');
    expect(container['z-index']).toBe('1');
    expect(container['backdrop-filter']).toBeUndefined();
    expect(page).toContain('<div className="table-room-blur" aria-hidden="true" />');
  });
});

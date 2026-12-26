import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import config from '../postcss.config.cjs';

const input = `
  .row { border: 5px solid transparent; border-image: url('/chrome-row.webp') 13 / 6px stretch; border-radius: 0; }
  .tab::after { border-image-source: var(--arena-stat) !important; }
  .other { border-image: url('/button.png') 12 fill; }
  .contrast { border-image: none !important; }
`;
test('Matte Silver V2 preserves spacing, pseudo elements and header/footer fallbacks', async () => {
  const { css } = await postcss(config.plugins).process(input, { from: undefined });
  expect(css).toContain('border: 5px solid transparent');
  expect(css).toContain(
    "border-image: var(--sd-body-image, url('/chrome-row.webp') 13 / 6px stretch)"
  );
  expect(css).toContain('border-radius: var(--sd-body-radius, 0)');
  expect(css).toContain('border-image-source: var(--sd-body-image, var(--arena-stat)) !important');
  expect(css).toContain('outline: var(--sd-body-outline, revert) !important');
  expect(css).toContain(".other { border-image: url('/button.png') 12 fill; }");
  expect(css).toContain('.contrast { border-image: none !important; }');
  const tokens = readFileSync('src/styles/club-engine.css', 'utf8');
  expect(tokens).toContain('--sd-body-outline: 2px solid #a3b2be');
  expect(tokens).toContain('--sd-body-radius: 10px');
  expect(tokens).toMatch(/:is\(\s*header,\s*footer,/);
  expect(tokens.split('/* Matte Silver V2.')[1]).not.toMatch(/\n:focus-visible\s*\{/);
  expect(tokens).toContain('--sd-body-image: initial');
});

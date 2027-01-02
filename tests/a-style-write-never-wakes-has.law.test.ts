/**
 * LAW: A STYLE WRITE NEVER WAKES :has() (2027-01-02).
 *
 * One rule in SeatSlot.css asked `.seat__avatar-wrap:has(> .seat__avatar[style*=...])`.
 * A stylesheet that looks at the `style` attribute inside any :has() makes the
 * browser re-read the page's :has() rules, from the changed element up to the
 * root, after EVERY inline style write on the page. The table's placement pass
 * makes hundreds, and nine in ten of its milliseconds on a phone were this:
 * clearing and restoring the portraits' paint cost 2.16 ms with the rule and
 * 0.46 ms without it. `class` is the same trap: [class*=...] inside :has() is
 * woken by every class change. Name the class itself, or reach the element as a
 * sibling or a child.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The argument of every :has() in a stylesheet, comments removed. */
function hasArguments(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (let at = text.indexOf(':has('); at >= 0; at = text.indexOf(':has(', at + 1)) {
    let depth = 0;
    for (let i = at + 4; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')' && --depth === 0) {
        found.push(
          text
            .slice(at + 5, i)
            .replace(/\s+/g, ' ')
            .trim()
        );
        break;
      }
    }
  }
  return found;
}
const wakes = (argument: string) => /\[\s*(?:style|class)\b/.test(argument);

describe('a style write never wakes :has()', () => {
  it('no stylesheet asks for an inline style or a class attribute inside :has()', () => {
    const files = execFileSync('git', ['ls-files', '--', 'src/*.css'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(100);
    const all = files.flatMap((file) =>
      hasArguments(readFileSync(file, 'utf8')).map((argument) => ({ file, argument }))
    );
    // The reader reads: the app has well over a hundred of them.
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter(({ argument }) => wakes(argument))).toEqual([]);
  });

  it('refuses the rule that shipped', () => {
    const shipped = `.table-page
      .seat__avatar-wrap:has(> .seat__avatar[style*='--sp-mobile-art-scale'])
      .seat__sitout-badge { top: auto; }`;
    expect(hasArguments(shipped).filter(wakes)).toHaveLength(1);
    expect(hasArguments(".a:has(:is([class*='x'], b)) {}").filter(wakes)).toHaveLength(1);
    expect(hasArguments("/* :has([style]) */ .a:has(> .b[data-c='6']) {}").filter(wakes)).toEqual(
      []
    );
  });

  it('the badge of an enlarged portrait keeps its rule, as a sibling', () => {
    const css = readFileSync('src/components/table/SeatSlot.css', 'utf8').replace(/\s+/g, ' ');
    expect(css).toContain(
      ".table-page .seat__avatar-wrap > .seat__avatar[style*='--sp-mobile-art-scale'] ~ .seat__sitout-badge { top: auto; bottom: 2px;"
    );
  });
});

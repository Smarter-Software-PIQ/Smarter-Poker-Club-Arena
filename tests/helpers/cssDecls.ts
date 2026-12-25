/**
 * What a stylesheet says about one selector, and WHERE it says it (2026-12-24).
 * A search for a rule's text cannot tell a base rule from one inside a media
 * block, and stops at the first match while the last one wins.
 */
import postcss from 'postcss';

export interface CssRule {
  /** Enclosing at-rules, outermost first. Empty for a rule that always applies. */
  media: string[];
  selectors: string[];
  decls: Record<string, string>;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

export function cssRules(css: string, wants: (selector: string) => boolean): CssRule[] {
  const found: CssRule[] = [];
  postcss.parse(css).walkRules((rule) => {
    const selectors = rule.selectors.map(squash);
    if (!selectors.some(wants)) return;
    const media: string[] = [];
    for (let up = rule.parent; up && up.type !== 'root'; up = up.parent as typeof up)
      if (up.type === 'atrule')
        media.unshift(squash(`@${(up as postcss.AtRule).name} ${(up as postcss.AtRule).params}`));
    const decls: Record<string, string> = {};
    rule.each((node) => {
      if (node.type === 'decl') decls[node.prop] = squash(node.value);
    });
    found.push({ media, selectors, decls });
  });
  return found;
}

/** The declarations that win for one exact selector in one exact context. */
export function cssDecls(css: string, selector: string, media: string[] = []) {
  const rules = cssRules(css, (s) => s === squash(selector)).filter(
    (rule) => rule.media.join('|') === media.map(squash).join('|')
  );
  if (!rules.length) throw new Error(`no rule ${selector} in ${media.join(' ') || 'the base'}`);
  return Object.assign({}, ...rules.map((rule) => rule.decls)) as Record<string, string>;
}

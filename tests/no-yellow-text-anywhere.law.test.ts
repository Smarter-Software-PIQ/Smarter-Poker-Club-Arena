/**
 * NO YELLOW TEXT ANYWHERE
 *
 * Dan, 2026-12-31: "change all yellow font to another color". 2026-12-17: "we
 * don't use yellow anywhere on smarter.poker".
 *
 * WHY IT BROKE. Every screen typed its own gold, amber or cream by hand
 * (#ffd700, #fbbf24, #d6ad52, #ffe98a and dozens more), often behind a variable
 * named gold or brass. Single screens had a colour test, the app had none, so
 * nothing read the colour of the next one.
 *
 * WHAT HOLDS IT. Every stylesheet and source file under src/ is read, so a new
 * file is covered the day it lands.
 *   CSS:   the ink of every rule (color, text fill, stroke, decoration, and the
 *          gradient of text clipped to a gradient), with var() followed to its
 *          value. No stylesheet is exempt.
 *   TS/JS: every colour literal. ARTWORK lists the files that paint pictures
 *          (coins, chips, confetti, paper); even there a property that names
 *          text ink (color, ink, textColor) may not be yellow, except the
 *          printed colour of a physical chip.
 * Meaning picks the replacement: a problem or warning is red #ff8a93, waiting
 * or emphasis is ice blue #86daff, a gain is green #4dc660, a plain value is
 * white #f4f8ff or silver #bdd0e2.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';

const ROOT = resolve(__dirname, '..');

/** Pictures, not words. A file belongs here only if it draws an object. */
const ARTWORK: Array<[RegExp, string]> = [
  [/^src\/throwables\/rigs\//, 'throwable items drawn in SVG'],
  [/^src\/services\/ThrowableService\.ts$/, 'particle colours of the throwable items'],
  [/^src\/components\/motion\//, 'bounty medal, chest coins and chest light'],
  [/^src\/components\/tournament\/CoinShower\.tsx$/, 'gold coins'],
  [/\/(ConfettiEffect|ConfettiCanvas|ParticleSystem|BBJCelebration)\.tsx$/, 'confetti and sparks'],
  [
    /^src\/components\/table\/(BombWick|RoyalSweatFigure|SeatKnockout)\.tsx$/,
    'fuse, card art, flash',
  ],
  [/\/(PlayerNoteMarker|SeatNoteGlyph|SeatSlot)\.tsx$/, 'the post-it paper on a noted seat'],
  [/^src\/services\/PlayerNotesService\.ts$/, 'the swatch of the Yellow note a player picks'],
  [/^src\/components\/customization\/AvatarCustomizer\.tsx$/, 'avatar colours a player picks'],
  [/^src\/components\/table\/ThemeSettingsModal\.tsx$/, 'thumbnail of the dealer button art'],
  [/^src\/lib\/tableTheme\.ts$/, 'thumbnails of the felt art'],
  [/^src\/lib\/mttArtworkDraft\.ts$|\/mttStyles\.ts$/, 'scene light of the tournament art'],
  [/^src\/lib\/chipDenominations\.ts$/, 'the printed colour of the 1K chip'],
  [/^src\/services\/ClubCardGenerator\.ts$/, 'line work on the generated club card'],
];
/** Here `color` is the plastic of a chip, not ink. */
const CHIP_FILE = 'src/lib/chipDenominations.ts';

const TEXT_PROP =
  /^(color|-webkit-text-fill-color|caret-color|text-decoration(-color)?|-webkit-text-stroke(-color)?)$/;
const TEXT_KEY = /^(color|ink|\w+Ink|textColor|labelColor)$/;

function isYellow([r, g, b]: number[]) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0 || d / max <= 0.11 || max <= 110) return false;
  if (max !== r && max !== g) return false;
  const h = max === r ? 60 * ((g - b) / d) : 60 * ((b - r) / d + 2);
  return h >= 34 && h <= 70;
}

const COLOUR =
  /(?<!&)#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(([^()]*)\)|hsla?\(\s*([\d.]+)|(?:text|bg|border|from|to)-(?:yellow|amber)-\d+/gi;
const NAMED = /(?<![-\w])(yellow|gold|goldenrod|darkgoldenrod|khaki|amber)(?![-\w])/gi;

/** Every yellow in a value. Colour names count only where the value is a colour. */
function yellows(value: string, names = true): string[] {
  const found: string[] = names ? [...value.matchAll(NAMED)].map((m) => m[0]) : [];
  for (const m of value.matchAll(COLOUR)) {
    if (m[1]) {
      const hex = m[1].length < 6 ? m[1].replace(/./g, '$&$&') : m[1];
      if (isYellow([0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)))) found.push(m[0]);
    } else if (m[2]) {
      const rgb = (m[2].match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      if (rgb.length === 3 && isYellow(rgb)) found.push(m[0]);
    } else if (m[3]) {
      if (+m[3] >= 34 && +m[3] <= 70) found.push(m[0]);
    } else found.push(m[0]);
  }
  return found;
}

type Definition = { file: string; value: string };
type Definitions = Map<string, Definition[]>;

function definitions(sheets: Map<string, postcss.Root>): Definitions {
  const defs: Definitions = new Map();
  for (const [file, root] of sheets)
    root.walkDecls(/^--/, (d) => {
      defs.set(d.prop, [...(defs.get(d.prop) ?? []), { file, value: d.value }]);
    });
  return defs;
}

/** The yellows a value can paint: its own, its fallbacks and its variables'. */
function painted(value: string, file: string, defs: Definitions, seen = new Set<string>()) {
  const found = yellows(value.replace(/var\(\s*--[\w-]+/g, 'var('));
  for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const all = defs.get(name) ?? [];
    const own = all.filter((d) => d.file === file);
    for (const d of own.length ? own : all)
      found.push(...painted(d.value, d.file, defs, seen).map((y) => `${name} = ${y}`));
  }
  return found;
}

function cssFindings(sheets: Map<string, postcss.Root>) {
  const defs = definitions(sheets);
  const bad: string[] = [];
  for (const [file, root] of sheets)
    root.walkDecls((d) => {
      const clipped =
        /^background(-image)?$/.test(d.prop) &&
        d.parent?.nodes.some(
          (n) => n.type === 'decl' && /background-clip$/.test(n.prop) && /\btext\b/.test(n.value)
        );
      if (!TEXT_PROP.test(d.prop) && !clipped) return;
      for (const y of painted(d.value, file, defs))
        bad.push(`${file}:${d.source?.start?.line} ${d.prop}: ${y}`);
    });
  return bad;
}

/** The nearest property, attribute, variable or function a literal belongs to. */
function owner(node: ts.Node): string {
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    const name = (p as { name?: ts.Node }).name;
    if (name && name !== node) return name.getText().replace(/^['"]|['"]$/g, '');
  }
  return '';
}

function sourceFindings(file: string, source: string) {
  if (!yellows(source).length) return [];
  const artwork = ARTWORK.some(([pattern]) => pattern.test(file));
  const bad: string[] = [];
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      const key = owner(node);
      const ink = TEXT_KEY.test(key) && file !== CHIP_FILE;
      if (ink || !artwork)
        // `ink: 'gold'` is the name of a console ink, which renders ice blue.
        for (const y of yellows(node.text, key === 'color'))
          bad.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${y}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return bad;
}

const FILES = readdirSync(resolve(ROOT, 'src'), { recursive: true })
  .map((f) => `src/${String(f).replaceAll('\\', '/')}`)
  .filter((f) => /\.(css|tsx?|jsx?|mjs)$/.test(f) && !/\.(test|spec)\./.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(ROOT, f), 'utf8');
const sheet = (css: string) => new Map([['a.css', postcss.parse(css)]]);

describe('no yellow text anywhere', () => {
  it('catches the yellows that shipped, in every form they took', () => {
    for (const c of ['#ffd700', '#fbbf24', '#f5a623', '#d6ad52', '#fff6d8', '#a07a1e', 'gold'])
      expect(cssFindings(sheet(`a { color: ${c}; }`)), c).toHaveLength(1);
    for (const css of [
      ':root { --brass: #d6ad52; } a { color: var(--brass); }',
      'a { color: var(--missing, #ffd700); }',
      'a { color: rgb(255 215 0 / 60%); }',
      'a { background: linear-gradient(#fff, #ffd25b); background-clip: text; }',
    ])
      expect(cssFindings(sheet(css)), css).toHaveLength(1);
    for (const code of [
      "const s = { color: late ? '#fbbf24' : '#fff' };",
      "const TONE = { warn: '#f59e0b' };",
      "ctx.fillStyle = '#ffda89';",
      "const s = { color: 'yellow' };",
    ])
      expect(sourceFindings('src/a.tsx', code), code).toHaveLength(1);
    expect(
      sourceFindings('src/components/table/SeatSlot.tsx', "const s = { color: '#ffd700' };")
    ).toHaveLength(1);
  });

  it('lets the palette, a fill that is not text and an ink called gold through', () => {
    for (const c of ['#ff8a93', '#86daff', '#4dc660', '#f4f8ff', '#bdd0e2', '#45adff', '#0b5c93'])
      expect(cssFindings(sheet(`a { color: ${c}; }`)), c).toEqual([]);
    expect(cssFindings(sheet('a { background: #ffd700; }'))).toEqual([]);
    expect(sourceFindings('src/a.tsx', "const row = { ink: 'gold' };")).toEqual([]);
  });

  it('no stylesheet paints a word yellow', () => {
    const css = FILES.filter((f) => f.endsWith('.css'));
    expect(css.length).toBeGreaterThan(200);
    expect(cssFindings(new Map(css.map((f) => [f, postcss.parse(read(f))])))).toEqual([]);
  });

  it('no component, service or canvas does either', () => {
    const code = FILES.filter((f) => !f.endsWith('.css'));
    expect(code.length).toBeGreaterThan(500);
    expect(code.flatMap((f) => sourceFindings(f, read(f)))).toEqual([]);
  }, 60_000);

  it('every artwork exemption still has artwork to exempt', () => {
    for (const [pattern, reason] of ARTWORK)
      expect(
        FILES.some((f) => pattern.test(f) && yellows(read(f)).length > 0),
        `${reason}: remove this exemption`
      ).toBe(true);
  });
});

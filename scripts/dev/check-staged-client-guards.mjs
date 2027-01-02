#!/usr/bin/env node
// Fast staged-file client guard (<50 ms, zero whole-tree scan).
//
// Runs from lint-staged on touched src/ .ts/.tsx/.css files ONLY (keeping
// .husky/pre-push untouched per tests/a-push-runs-no-tests.law.test.ts):
//   1. Verifies every styles.<className> read in a staged .ts/.tsx file
//      exists in its imported ./*.module.css (inlining relative @imports).
//   2. Verifies no staged non-artwork .ts/.tsx or .css text rule introduces
//      a forbidden yellow hex/colour (tests/no-yellow-text-anywhere.law.test.ts).

import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ARTWORK = [
  /^src\/throwables\/rigs\//,
  /^src\/services\/ThrowableService\.ts$/,
  /^src\/components\/motion\//,
  /^src\/components\/tournament\/CoinShower\.tsx$/,
  /\/(ConfettiEffect|ConfettiCanvas|ParticleSystem|BBJCelebration)\.tsx$/,
  /^src\/components\/table\/(BombWick|RiverPeel|SeatKnockout)\.tsx$/,
  /\/(PlayerNoteMarker|SeatNoteGlyph|SeatSlot)\.tsx$/,
  /^src\/services\/PlayerNotesService\.ts$/,
  /^src\/components\/customization\/AvatarCustomizer\.tsx$/,
  /^src\/components\/table\/ThemeSettingsModal\.tsx$/,
  /^src\/lib\/tableTheme\.ts$/,
  /^src\/lib\/mttArtworkDraft\.ts$|\/mttStyles\.ts$/,
  /^src\/lib\/chipDenominations\.ts$/,
  /^src\/services\/ClubCardGenerator\.ts$/,
];

const COLOUR =
  /(?<!&)#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(([^()]*)\)|hsla?\(\s*([\d.]+)|(?:text|bg|border|from|to)-(?:yellow|amber)-\d+/gi;

export function isYellowRgb([r, g, b]) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0 || d / max <= 0.11 || max <= 110) return false;
  if (max !== r && max !== g) return false;
  const h = max === r ? 60 * ((g - b) / d) : 60 * ((b - r) / d + 2);
  return h >= 34 && h <= 70;
}

export function findYellowLiterals(value) {
  const found = [];
  for (const m of value.matchAll(COLOUR)) {
    if (m[1]) {
      const hex = m[1].length < 6 ? m[1].replace(/./g, '$&$&') : m[1];
      if (isYellowRgb([0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)))) found.push(m[0]);
    } else if (m[2]) {
      const rgb = (m[2].match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      if (rgb.length === 3 && isYellowRgb(rgb)) found.push(m[0]);
    } else if (m[3]) {
      if (+m[3] >= 34 && +m[3] <= 70) found.push(m[0]);
    } else {
      found.push(m[0]);
    }
  }
  return found;
}

function readStylesheet(file, seen = new Set()) {
  if (seen.has(file)) return '';
  seen.add(file);
  return readFileSync(file, 'utf8').replace(
    /^@import\s+['"](\.[^'"]+)['"]\s*;\s*$/gm,
    (_match, rel) => readStylesheet(resolve(dirname(file), rel), seen)
  );
}

export function checkCssModuleReferences(filePath, sourceText, loadSheet = readStylesheet) {
  const failures = [];
  const imp = sourceText.match(/import\s+(\w+)\s+from\s+['"]([^'"]+\.module\.css)['"]/);
  if (!imp) return failures;
  const [, binding, rel] = imp;
  let css;
  try {
    css = loadSheet(resolve(dirname(filePath), rel));
  } catch {
    failures.push(`${filePath}: imports ${rel}, which does not exist`);
    return failures;
  }
  const defined = new Set([...css.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)].map((m) => m[1]));
  const accessRe = new RegExp(`\\b${binding}\\.([A-Za-z_$][A-Za-z0-9_$]*)\\b`, 'g');
  const missing = new Set();
  for (const m of sourceText.matchAll(accessRe)) {
    if (!defined.has(m[1])) missing.add(m[1]);
  }
  for (const cls of missing) {
    failures.push(`${filePath}: uses ${binding}.${cls}, but ${rel} defines no .${cls}`);
  }
  return failures;
}

export function checkStagedFiles(files, rootDir = process.cwd()) {
  const failures = [];
  for (const raw of files) {
    const abs = resolve(rootDir, raw);
    const rel = relative(rootDir, abs).replace(/\\/g, '/');
    if (!rel.startsWith('src/')) continue;
    let content;
    try {
      content = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (/\.tsx?$/.test(rel)) {
      failures.push(...checkCssModuleReferences(abs, content));
      if (!ARTWORK.some((re) => re.test(rel))) {
        const stripped = content.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const hit of findYellowLiterals(stripped)) {
          failures.push(`${rel}: forbidden yellow colour literal ${hit}`);
        }
      }
    } else if (/\.css$/.test(rel)) {
      const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const decl of stripped.matchAll(
        /(?:^|[;{]\s*)(color|-webkit-text-fill-color|caret-color|text-decoration(?:-color)?|-webkit-text-stroke(?:-color)?)\s*:\s*([^;}]+)/gim
      )) {
        for (const hit of findYellowLiterals(decl[2])) {
          failures.push(`${rel}: forbidden yellow text colour ${hit} on ${decl[1]}`);
        }
      }
    }
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = checkStagedFiles(process.argv.slice(2));
  if (failures.length) {
    console.error('[check-staged-client-guards] FAILED:');
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }
}

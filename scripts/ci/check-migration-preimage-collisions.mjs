#!/usr/bin/env node
/**
 * Guardrail #5: Pre-merge pre-image MD5 freshness check.
 *
 * Migrations frequently pin the expected `md5(pg_get_functiondef(...))` pre-image
 * of a PostgreSQL function before patching or replacing it. When two migrations
 * touch the same function and the later migration still pins an older pre-image
 * MD5 `X` even though an earlier/concurrent migration already rewrites that
 * exact function to post-image MD5 `Y` (`Y != X`), the later migration is
 * guaranteed to fail with "pre-image drifted" at install time.
 *
 * This static analyzer walks `supabase/migrations/` in chronological order,
 * tracks each migration's declared post-image MD5s (`VALUES (sig, pre, post, ...)`,
 * `DO $post$` assertions, and `-- @live-proof:` MD5 assertions), and checks
 * every migration with timestamp >= 20261120000000: if a migration pins a
 * function `schema.fn(args)` to expected pre-image `X` while an earlier
 * migration already produces post-image `Y != X` (and the later migration does
 * not accept `Y`), it fails BEFORE merge with both filenames and hashes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  classifyMigration,
  loadManifest,
  migrationVersion as recordedVersion,
} from './recording-only.mjs';

export const PREIMAGE_COLLISION_CHECKED_FROM = '20261120000000';

const MIGRATION_VERSION_RE = /(?:^|\/)(\d{14})_[^/]+\.sql$/;

export function migrationVersion(file) {
  const m = MIGRATION_VERSION_RE.exec(String(file).replace(/\\/g, '/'));
  return m ? m[1] : null;
}

export function isPreimageCollisionChecked(file) {
  const version = migrationVersion(file);
  return version !== null && version >= PREIMAGE_COLLISION_CHECKED_FROM;
}

/**
 * Normalize a PostgreSQL function signature for exact comparison across
 * `regprocedure` / `to_regprocedure` spellings.
 */
export function normalizeSignature(sig) {
  const cleaned = String(sig).trim().toLowerCase().replace(/"/g, '').replace(/\s+/g, ' ');

  const openIdx = cleaned.indexOf('(');
  const closeIdx = cleaned.lastIndexOf(')');
  if (openIdx < 0 || closeIdx < openIdx) return cleaned;

  let name = cleaned.slice(0, openIdx).replace(/\s+/g, '');
  if (!name.includes('.')) name = `public.${name}`;

  const rawArgs = cleaned.slice(openIdx + 1, closeIdx).trim();
  if (!rawArgs) return `${name}()`;

  const normArgs = rawArgs
    .split(',')
    .map((arg) =>
      arg
        .trim()
        .replace(/\btimestamptz\b/g, 'timestamp with time zone')
        .replace(/\btimetz\b/g, 'time with time zone')
        .replace(
          /^timestamp\b(?!\s+(?:with|without)\s+time\s+zone\b)/,
          'timestamp without time zone'
        )
        .replace(/^time\b(?!\s+(?:with|without)\s+time\s+zone\b)/, 'time without time zone')
        .replace(/\bint4\b/g, 'integer')
        .replace(/\bint\b/g, 'integer')
        .replace(/\bint8\b/g, 'bigint')
        .replace(/\bint2\b/g, 'smallint')
        .replace(/\bbool\b/g, 'boolean')
        .replace(/\bfloat8\b/g, 'double precision')
        .replace(/\bfloat4\b/g, 'real')
        .replace(/\bdecimal\b/g, 'numeric')
        .replace(/\bvarchar\b/g, 'character varying')
        .replace(/\s+/g, ' ')
    )
    .join(',');

  return `${name}(${normArgs})`;
}

function buildLineStarts(text) {
  const starts = [0];
  let idx = text.indexOf('\n');
  while (idx >= 0) {
    starts.push(idx + 1);
    idx = text.indexOf('\n', idx + 1);
  }
  return starts;
}

function lineNumberAtOffset(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function readDollarTag(src, pos) {
  if (src[pos] !== '$') return null;
  let j = pos + 1;
  if (j < src.length && src[j] === '$') return '$$';
  if (j < src.length && /[A-Za-z_]/.test(src[j])) {
    j += 1;
    while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1;
    if (j < src.length && src[j] === '$') return src.slice(pos, j + 1);
  }
  return null;
}

function precedingKeywordFromChunks(chunks, src, chunkStart, pos) {
  let endWord = -1;
  let word = '';
  const scanStr = (s, fromIdx) => {
    for (let idx = fromIdx; idx >= 0; idx -= 1) {
      const c = s[idx];
      if (endWord < 0) {
        if (/\s/.test(c)) continue;
        if (!/[A-Za-z0-9_]/.test(c)) return true;
        endWord = idx;
        word = c;
      } else {
        if (/[A-Za-z0-9_]/.test(c)) word = c + word;
        else return true;
      }
    }
    return false;
  };
  if (pos > chunkStart) {
    if (scanStr(src.slice(chunkStart, pos), pos - chunkStart - 1)) return word.toLowerCase();
  }
  for (let cIdx = chunks.length - 1; cIdx >= 0; cIdx -= 1) {
    const seg = chunks[cIdx];
    if (seg.length === 0) continue;
    if (scanStr(seg, seg.length - 1)) return word.toLowerCase();
  }
  return word.toLowerCase();
}

/**
 * Strip SQL comments while preserving newlines so character offsets map 1:1
 * to 1-based line numbers in the original SQL. Respects single-quoted string
 * literals ('...' / E'...'), double-quoted identifiers ("..."), and nested
 * data dollar-quoted string literals ($tag$...$tag$) so `--` or `/*` inside
 * literals never corrupt or swallow surrounding SQL.
 */
function stripCommentsPreservingLines(sql) {
  const src = String(sql);
  if (!src.includes('--') && !src.includes('/*')) return src;
  const chunks = [];
  let chunkStart = 0;
  const codeDollarStack = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    // Single-quoted string literal (with '' and E'...' backslash escapes)
    if (ch === "'") {
      const prev = i > 0 ? src[i - 1] : '';
      const prevPrev = i > 1 ? src[i - 2] : '';
      const isEscapeStr = (prev === 'e' || prev === 'E') && !/[A-Za-z0-9_$]/.test(prevPrev);
      i += 1;
      while (i < src.length) {
        if (isEscapeStr && src[i] === '\\' && i + 1 < src.length) {
          i += 2;
          continue;
        }
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      i += 1;
      while (i < src.length) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    // Dollar-quoted delimiter
    if (ch === '$') {
      const tag = readDollarTag(src, i);
      if (tag) {
        if (codeDollarStack.length > 0 && codeDollarStack[codeDollarStack.length - 1] === tag) {
          codeDollarStack.pop();
          i += tag.length;
          continue;
        }
        const kw = precedingKeywordFromChunks(chunks, src, chunkStart, i);
        if (kw === 'do' || kw === 'as') {
          // PL/pgSQL / SQL code body: strip comments inside while protecting its string literals
          codeDollarStack.push(tag);
          i += tag.length;
          continue;
        }
        // Data dollar-quoted string literal: copy verbatim through closing tag
        const closeIdx = src.indexOf(tag, i + tag.length);
        i = closeIdx >= 0 ? closeIdx + tag.length : src.length;
        continue;
      }
    }
    if (ch === '-' && src[i + 1] === '-') {
      if (i > chunkStart) chunks.push(src.slice(chunkStart, i));
      const nl = src.indexOf('\n', i + 2);
      const end = nl >= 0 ? nl : src.length;
      chunks.push(' '.repeat(end - i));
      if (nl >= 0) {
        chunks.push('\n');
        i = nl + 1;
      } else {
        i = src.length;
      }
      chunkStart = i;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      if (i > chunkStart) chunks.push(src.slice(chunkStart, i));
      const commentStart = i;
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      chunks.push(src.slice(commentStart, i).replace(/[^\n]/g, ' '));
      chunkStart = i;
      continue;
    }
    i += 1;
  }
  if (chunkStart === 0) return src;
  if (chunkStart < src.length) chunks.push(src.slice(chunkStart));
  return chunks.join('');
}

function findDoBlocks(code) {
  const blocks = [];
  const openRe = /\bdo\s+(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)/gi;
  let m;
  while ((m = openRe.exec(code)) !== null) {
    const delimiter = m[1];
    const tag = delimiter.slice(1, -1);
    const bodyStart = m.index + m[0].length;
    // Scan forward respecting single-quoted strings and nested data dollar-quotes
    let i = bodyStart;
    let bodyEnd = -1;
    while (i < code.length) {
      const ch = code[i];
      if (ch === "'") {
        i += 1;
        while (i < code.length) {
          if (code[i] === "'") {
            if (code[i + 1] === "'") {
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === '$') {
        const curTag = readDollarTag(code, i);
        if (curTag) {
          if (curTag === delimiter) {
            bodyEnd = i;
            break;
          }
          const innerClose = code.indexOf(curTag, i + curTag.length);
          if (innerClose >= 0) {
            i = innerClose + curTag.length;
            continue;
          }
        }
      }
      i += 1;
    }
    if (bodyEnd >= 0) {
      blocks.push({
        tag,
        openStart: m.index,
        bodyStart,
        bodyEnd,
        closeEnd: bodyEnd + delimiter.length,
        body: code.slice(bodyStart, bodyEnd),
      });
      openRe.lastIndex = bodyEnd + delimiter.length;
    }
  }
  return blocks;
}

function isPostImageAssertionContext(
  code,
  matchOffset,
  matchLength,
  normalizedSig,
  doBlocks,
  createFnOffsets,
  inPlaceRewriteOffsets,
  alterFnOffsets
) {
  const enclosing = doBlocks.find((b) => matchOffset >= b.bodyStart && matchOffset < b.bodyEnd);
  if (enclosing && /post/i.test(enclosing.tag)) return true;

  const afterLimit = enclosing
    ? Math.min(enclosing.bodyEnd, matchOffset + matchLength + 400)
    : matchOffset + matchLength + 400;
  const after = code.slice(matchOffset + matchLength, afterLimit);

  // Check immediate RAISE EXCEPTION message for post-image wording (within enclosing DO block)
  const raiseMatch = /\braise\s+exception\s+'([^']*)'/i.exec(after);
  if (raiseMatch && /post[-_ ]?image/i.test(raiseMatch[1])) return true;

  // Check if CREATE OR REPLACE FUNCTION, ALTER FUNCTION SET/RESET/..., or an in-place DO rewrite
  // for this EXACT normalized signature (never a sibling overload!) appeared earlier in this file.
  const createEnd = createFnOffsets.get(normalizedSig);
  if (createEnd !== undefined && createEnd <= matchOffset) return true;
  const alterEnd = alterFnOffsets?.get(normalizedSig);
  if (alterEnd !== undefined && alterEnd <= matchOffset) return true;
  const rewriteEnd = inPlaceRewriteOffsets.get(normalizedSig);
  if (rewriteEnd !== undefined && rewriteEnd <= matchOffset) return true;

  return false;
}

const MULTI_WORD_PG_TYPES = [
  'timestamp with time zone',
  'timestamp without time zone',
  'time with time zone',
  'time without time zone',
  'double precision',
  'character varying',
  'bit varying',
];

function splitTopLevelParams(raw) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'" && raw[i + 1] === "'") {
        cur += raw[i + 1];
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
    } else if (ch === '(') {
      depth += 1;
      cur += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function stripDefaultClause(param) {
  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < param.length; i += 1) {
    const ch = param[i];
    if (inSingle) {
      if (ch === "'" && param[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      if (ch === '=') return param.slice(0, i).trim();
      if (
        (ch === 'd' || ch === 'D') &&
        /^default\b/i.test(param.slice(i)) &&
        (i === 0 || /\s/.test(param[i - 1]))
      ) {
        return param.slice(0, i).trim();
      }
    }
  }
  return param.trim();
}

function extractParamType(rawParam) {
  let s = stripDefaultClause(rawParam).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (/^out\b/i.test(s)) return null; // OUT params are not part of regprocedure identity
  s = s.replace(/^(?:in|inout|variadic)\s+/i, '').trim();
  // Remove type modifiers like numeric(12,2) or varchar(64)
  s = s
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Preserve array suffix [] cleanly
  const lower = s.toLowerCase().replace(/"/g, '');
  for (const multi of MULTI_WORD_PG_TYPES) {
    const re = new RegExp(`(?:^|\\s)(${multi}(?:\\s*\\[\\s*\\])*)$`, 'i');
    const match = re.exec(lower);
    if (match) return match[1].replace(/\s*\[\s*\]/g, '[]');
  }
  // Otherwise the type is the trailing token (e.g. `p_day date` -> `date`, `uuid[]` -> `uuid[]`)
  const tokens = lower
    .replace(/\s*\[\s*\]/g, '[]')
    .split(/\s+/)
    .filter(Boolean);
  return tokens.length > 0 ? tokens[tokens.length - 1] : null;
}

function extractCreateFunctionFirstOffsets(code) {
  const offsets = new Map();
  if (!/\bfunction\b/i.test(code)) return offsets;
  const createFnRe =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+(?:(?:"?([A-Za-z_][A-Za-z0-9_]*)"?)\s*\.\s*)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(/gi;
  let cm;
  while ((cm = createFnRe.exec(code)) !== null) {
    const schema = (cm[1] || 'public').toLowerCase();
    const fn = cm[2].toLowerCase();
    // Walk balanced parens starting right after '('
    let i = cm.index + cm[0].length;
    let depth = 1;
    let inSingle = false;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (inSingle) {
        if (ch === "'" && code[i + 1] === "'") i += 1;
        else if (ch === "'") inSingle = false;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    if (depth !== 0) continue;
    const rawParams = code.slice(cm.index + cm[0].length, i - 1);
    const paramTypes = splitTopLevelParams(rawParams)
      .map(extractParamType)
      .filter((t) => t !== null);
    const sig = normalizeSignature(`${schema}.${fn}(${paramTypes.join(',')})`);
    if (!offsets.has(sig)) offsets.set(sig, i);
  }
  return offsets;
}

/**
 * ALTER FUNCTION statements that mutate pg_get_functiondef() output (e.g. SET/RESET
 * GUC config like work_mem/statement_timeout/search_path, SECURITY, volatility,
 * STRICT, PARALLEL, COST, ROWS, LEAKPROOF) invalidate any earlier tracked
 * post-image MD5 for that exact signature unless this migration also declares
 * the new post-image MD5.
 */
function extractAlterFunctionFirstOffsets(code) {
  const offsets = new Map();
  if (!/\balter\s+function\b/i.test(code)) return offsets;
  const alterFnRe =
    /\balter\s+function\s+(?:(?:"?([A-Za-z_][A-Za-z0-9_]*)"?)\s*\.\s*)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(/gi;
  let am;
  while ((am = alterFnRe.exec(code)) !== null) {
    const schema = (am[1] || 'public').toLowerCase();
    const fn = am[2].toLowerCase();
    let i = am.index + am[0].length;
    let depth = 1;
    let inSingle = false;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (inSingle) {
        if (ch === "'" && code[i + 1] === "'") i += 1;
        else if (ch === "'") inSingle = false;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    if (depth !== 0) continue;
    const tail = code.slice(i, i + 120);
    if (
      !/^\s*(?:set\s+(?!schema\b)|reset\b|security\b|immutable\b|stable\b|volatile\b|strict\b|called\s+on\s+null\b|returns\s+null\b|parallel\b|cost\b|rows\b|(?:not\s+)?leakproof\b)/i.test(
        tail
      )
    ) {
      continue;
    }
    const rawParams = code.slice(am.index + am[0].length, i - 1);
    const paramTypes = splitTopLevelParams(rawParams)
      .map(extractParamType)
      .filter((t) => t !== null);
    const sig = normalizeSignature(`${schema}.${fn}(${paramTypes.join(',')})`);
    if (!offsets.has(sig)) offsets.set(sig, i);
  }
  return offsets;
}

/**
 * Extract declared pre-image MD5 pins and post-image MD5 outputs from a
 * single SQL migration.
 */
/**
 * Functions a DO block rewrites in place by anchored substitution: the block
 * reads pg_get_functiondef, replace()s text and EXECUTEs the result. Such a
 * block may pin no MD5 at all (20261206055414 patched
 * reliability_proved_source_resolution that way), so its post-image is unknown
 * here; like a CREATE FUNCTION without a declared post-image, it must clear the
 * earlier known post-image, or a later migration that correctly pins the live
 * pre-image is reported as a collision (20261211142136). A block that only
 * reads a definition for an assertion is not a rewrite.
 */
function extractInPlaceRewriteFirstOffsets(code, precomputedBlocks) {
  const offsets = new Map();
  if (!/pg_get_functiondef/i.test(code)) return offsets;
  const blocks = precomputedBlocks ?? findDoBlocks(code);
  const readOnlyMd5DefRe =
    /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'[^']+'\s*\)|'[^']+'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure|[A-Za-z_][A-Za-z0-9_]*(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)\s*\)/gi;

  const recordRewrite = (sig, closeEnd) => {
    const norm = normalizeSignature(sig);
    if (!offsets.has(norm)) offsets.set(norm, closeEnd);
  };

  for (const block of blocks) {
    const body = block.body;
    if (!/pg_get_functiondef/i.test(body) || !/\bEXECUTE\b/i.test(body)) continue;
    // Strip read-only md5(pg_get_functiondef(...)) dependency pins before deciding
    // whether this block actually fetches a definition to rewrite it in place.
    const bodyWithoutMd5Pins = body.replace(readOnlyMd5DefRe, '/*md5-pin*/');
    if (!/pg_get_functiondef\s*\(/i.test(bodyWithoutMd5Pins)) continue;
    // Require evidence of body rewriting (replace(), string concat ||, overlay(), regexp_replace())
    if (!/(?:\breplace\s*\(|\bregexp_replace\s*\(|\boverlay\s*\(|\|\|)/i.test(bodyWithoutMd5Pins)) {
      continue;
    }

    // 1. Direct non-md5 pg_get_functiondef('sig'::regprocedure | to_regprocedure('sig'))
    const directRewriteRe =
      /\b(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)\s*\)/gi;
    let m;
    while ((m = directRewriteRe.exec(bodyWithoutMd5Pins)) !== null) {
      recordRewrite(m[1] || m[2], block.closeEnd);
    }

    // 2. Single-hop variable-bound regprocedure or plain-text signature passed into
    //    non-md5 pg_get_functiondef(var[::regprocedure]) or pg_get_functiondef(to_regprocedure(var))
    const varBindings = new Map();
    const bindRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:constant\s+)?(?:regprocedure|text))?\s*:=\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)/gi;
    while ((m = bindRe.exec(bodyWithoutMd5Pins)) !== null) {
      varBindings.set(m[1].toLowerCase(), m[2] || m[3]);
    }
    const varDefRe =
      /\b(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)|([A-Za-z_][A-Za-z0-9_]*)(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)/gi;
    while ((m = varDefRe.exec(bodyWithoutMd5Pins)) !== null) {
      const boundSig = varBindings.get((m[1] || m[2]).toLowerCase());
      if (boundSig) recordRewrite(boundSig, block.closeEnd);
    }

    // 3. VALUES-loop in-place rewrites (e.g. 20261110214134) where the signature
    //    string literal lives in a VALUES tuple and the loop casts a row field
    //    (`r.sig::regprocedure` or `to_regprocedure(r.sig)`) into non-md5 pg_get_functiondef.
    if (
      /\bVALUES\b/i.test(bodyWithoutMd5Pins) &&
      /\b(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\s*\)|[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)/i.test(
        bodyWithoutMd5Pins
      )
    ) {
      const outerBody = bodyWithoutMd5Pins.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, "''");
      const valSigRe = /'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'/g;
      while ((m = valSigRe.exec(outerBody)) !== null) recordRewrite(m[1], block.closeEnd);
    }

    // 3b. Catalog-row rewrites (e.g. 20261217154650): the definition is read as
    //     pg_get_functiondef(p.oid) from the pg_proc row named by its signature,
    //     then changed by EXECUTE replace(...).
    if (
      /pg_get_functiondef\s*\(\s*(?:\w+\.)?oid\s*\)/i.test(bodyWithoutMd5Pins) &&
      /\bexecute\s+(?:pg_catalog\.)?replace\s*\(/i.test(bodyWithoutMd5Pins)
    ) {
      const rowRe = /\boid\s*=\s*'([^']+)'\s*::\s*regprocedure/gi;
      let rm;
      while ((rm = rowRe.exec(bodyWithoutMd5Pins)) !== null) recordRewrite(rm[1], block.closeEnd);
    }

    // 3c. The same catalog row named by a VALUES loop field (e.g. 20261228150743):
    //     SELECT pg_get_functiondef(oid) INTO body FROM pg_proc WHERE oid = r.sig::regprocedure,
    //     then body := replace(body, ...) and EXECUTE body.
    if (
      /\bVALUES\b/i.test(bodyWithoutMd5Pins) &&
      /pg_get_functiondef\s*\(\s*(?:\w+\.)?oid\s*\)[\s\S]*?\boid\s*=\s*\w+\.\w+\s*::\s*regprocedure/i.test(
        bodyWithoutMd5Pins
      ) &&
      /(\b[A-Za-z_]\w*)\s*:=\s*(?:pg_catalog\.)?replace\s*\(\s*\1\b[\s\S]*\bexecute\s+\1\s*;/i.test(
        bodyWithoutMd5Pins
      )
    ) {
      const outerBody = bodyWithoutMd5Pins.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, "''");
      const valSigRe =
        /\(\s*(?:\d+\s*,\s*)?'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'/g;
      while ((m = valSigRe.exec(outerBody)) !== null) recordRewrite(m[1], block.closeEnd);
    }

    // 4. Temp-table-driven in-place rewrites (e.g. 20261211015845 / 20261211232145):
    //    migration inserts signatures into `pg_temp.<tbl>` and this DO block loops
    //    `FROM pg_temp.<tbl>` and rewrites each via pg_get_functiondef + EXECUTE.
    const tempTblRe = /\bFROM\s+pg_temp\.([A-Za-z_][A-Za-z0-9_]*)\b/gi;
    const prefixBeforeBlock = code.slice(0, block.openStart);
    while ((m = tempTblRe.exec(bodyWithoutMd5Pins)) !== null) {
      const tbl = m[1];
      const insRe = new RegExp(`\\bINSERT\\s+INTO\\s+pg_temp\\.${tbl}\\b[\\s\\S]*?;`, 'gi');
      let im;
      while ((im = insRe.exec(prefixBeforeBlock)) !== null) {
        const valSigRe = /'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'/g;
        let sm;
        while ((sm = valSigRe.exec(im[0])) !== null) recordRewrite(sm[1], block.closeEnd);
      }
    }
  }
  return offsets;
}

/**
 * Functions a DO block rewrites by bare name (20261229134951, 20261230213520): a VALUES loop of
 * ('name', '<pre-image md5>', needle, replacement) reads pg_get_functiondef(oid) from the pg_proc row
 * `proname = r.name`, refuses any other md5, replaces the text and EXECUTEs it. A bare name has no
 * signature to clear, so the pre-image it pins is returned with it: that exact image is installed no
 * longer, and what replaced it is unknown here. No other overload and no other image is forgotten.
 */
function extractImagesRewrittenByName(blocks) {
  const out = [];
  for (const { body } of blocks) {
    if (
      !/\bVALUES\b/i.test(body) ||
      !/pg_get_functiondef\s*\(\s*(?:\w+\.)?oid\s*\)[\s\S]*?\bproname\s*=\s*\w+\.\w+/i.test(body) ||
      !/\bmd5\s*\(\s*\w+\s*\)\s*(?:<>|!=|is\s+distinct\s+from)\s*\w+\.\w+/i.test(body) ||
      !/(\b[A-Za-z_]\w*)\s*:=\s*(?:pg_catalog\.)?replace\s*\(\s*\1\b[\s\S]*\bexecute\s+\1\s*;/i.test(
        body
      )
    ) {
      continue;
    }
    for (const m of body.matchAll(/\(\s*'([A-Za-z_]\w*)'\s*,\s*'([0-9a-f]{32})'\s*,/gi)) {
      out.push({ name: m[1].toLowerCase(), md5: m[2].toLowerCase() });
    }
  }
  return out;
}

export function extractMigrationMd5Pins(sql) {
  const src = String(sql);
  const hasMd5 = /[0-9a-f]{32}/i.test(src);
  const hasFn = /\bfunction\b/i.test(src);
  const hasGetDef = /pg_get_functiondef/i.test(src);
  if (!hasMd5 && !hasFn && !hasGetDef) {
    return { preImages: [], postImages: [], redefinedSigs: new Set() };
  }
  const code = stripCommentsPreservingLines(src);
  const doBlocks = hasMd5 || hasGetDef ? findDoBlocks(code) : [];
  const createFnOffsets = hasFn ? extractCreateFunctionFirstOffsets(code) : new Map();
  const alterFnOffsets = hasFn ? extractAlterFunctionFirstOffsets(code) : new Map();
  const inPlaceRewriteOffsets = hasGetDef
    ? extractInPlaceRewriteFirstOffsets(code, doBlocks)
    : new Map();
  const redefinedSigs = new Set(createFnOffsets.keys());
  for (const sig of alterFnOffsets.keys()) redefinedSigs.add(sig);
  for (const sig of inPlaceRewriteOffsets.keys()) redefinedSigs.add(sig);
  if (!hasMd5) {
    return { preImages: [], postImages: [], redefinedSigs };
  }
  const lineStarts = buildLineStarts(src);
  const preImages = [];
  const postImages = [];

  // 1. Anchored substitution VALUES tuples (optional leading ordinal, 3+ columns):
  //    ('schema.fn(args)', '<pre_md5>', '<post_md5>', ...)
  //    (1, 'schema.fn(args)', '<pre_md5>', '<post_md5>')
  const tupleRe =
    /\(\s*(?:\d+\s*,\s*)?'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*,\s*'([0-9a-f]{32})'\s*,\s*'([0-9a-f]{32})'\s*[,)]/gi;
  const twoMd5TupleOffsets = new Set();
  let m;
  while ((m = tupleRe.exec(code)) !== null) {
    twoMd5TupleOffsets.add(m.index);
    const sig = m[1];
    const normalizedSig = normalizeSignature(sig);
    const preMd5 = m[2].toLowerCase();
    const postMd5 = m[3].toLowerCase();
    const line = lineNumberAtOffset(lineStarts, m.index);

    preImages.push({
      sig,
      normalizedSig,
      md5: preMd5,
      acceptedMd5s: [preMd5],
      line,
      kind: 'values-tuple',
    });
    postImages.push({
      sig,
      normalizedSig,
      md5: postMd5,
      line,
      kind: 'values-tuple',
    });
  }

  // 1b. Single-MD5 VALUES tuples inside DO blocks whose body hashes function
  //     definitions via md5(pg_get_functiondef(...)), e.g. DO $postimage$ loops:
  //     ('schema.fn(args)', '<expected_md5>', ...)
  const singleTupleRe =
    /\(\s*(?:\d+\s*,\s*)?'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*,\s*'([0-9a-f]{32})'\s*[,)]/gi;
  for (const block of doBlocks) {
    const body = block.body;
    if (
      !/\bVALUES\b/i.test(body) ||
      !/\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(/i.test(body)
    ) {
      continue;
    }
    singleTupleRe.lastIndex = 0;
    while ((m = singleTupleRe.exec(body)) !== null) {
      const absOffset = block.bodyStart + m.index;
      if (twoMd5TupleOffsets.has(absOffset)) continue;
      const sig = m[1];
      const normalizedSig = normalizeSignature(sig);
      const md5 = m[2].toLowerCase();
      const line = lineNumberAtOffset(lineStarts, absOffset);
      if (
        isPostImageAssertionContext(
          code,
          absOffset,
          m[0].length,
          normalizedSig,
          doBlocks,
          createFnOffsets,
          inPlaceRewriteOffsets,
          alterFnOffsets
        )
      ) {
        postImages.push({
          sig,
          normalizedSig,
          md5,
          line,
          kind: 'values-single-post',
        });
      } else {
        preImages.push({
          sig,
          normalizedSig,
          md5,
          acceptedMd5s: [md5],
          line,
          kind: 'values-single-pre',
          blockStart: block.bodyStart,
        });
      }
    }
  }

  // 2 & 2b. Direct md5(pg_get_functiondef(...)) comparisons and single-hop
  //     variable-bound pins inside DO blocks, collected and processed in
  //     source order so unchanged-dependency re-assertions in a later DO block
  //     are recognized regardless of direct vs variable-bound syntax.
  const pinObservations = [];

  const directRe =
    /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+)'\s*\)|'([^']+)'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)\s*\)\s*\)\s*(?:(is\s+distinct\s+from|<>|!=)\s*'([0-9a-f]{32})'|not\s+in\s*\(([^)]+)\))/gi;
  while ((m = directRe.exec(code)) !== null) {
    const sig = m[1] || m[2];
    if (!sig || !sig.includes('(')) continue;
    let hashes = [];
    if (m[4]) {
      hashes = [m[4].toLowerCase()];
    } else if (m[5]) {
      hashes = [...m[5].matchAll(/'([0-9a-f]{32})'/gi)].map((h) => h[1].toLowerCase());
    }
    if (hashes.length === 0) continue;
    pinObservations.push({
      sig,
      hashes,
      absOffset: m.index,
      matchLen: m[0].length,
      preKind: 'direct-pin',
    });
  }

  for (const block of doBlocks) {
    const body = block.body;
    if (!/pg_get_functiondef/i.test(body) || !/[0-9a-f]{32}/i.test(body)) continue;
    const regprocVars = new Map();
    const defVars = new Map();
    const hashVars = new Map();

    // Collect ordered events within the DO block so sequential reassignments work accurately.
    const events = [];
    const regBindRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:constant\s+)?(?:regprocedure|text))?\s*:=\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)/gi;
    while ((m = regBindRe.exec(body)) !== null) {
      events.push({ pos: m.index, type: 'reg', varName: m[1].toLowerCase(), sig: m[2] || m[3] });
    }
    const defAssignRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:constant\s+)?text)?\s*:=\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure|([A-Za-z_][A-Za-z0-9_]*)(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)/gi;
    while ((m = defAssignRe.exec(body)) !== null) {
      events.push({
        pos: m.index,
        type: 'def',
        varName: m[1].toLowerCase(),
        sig: m[2] || m[3] || null,
        srcVar: m[4] ? m[4].toLowerCase() : null,
      });
    }
    const hashAssignRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:constant\s+)?text)?\s*:=\s*md5\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure|([A-Za-z_][A-Za-z0-9_]*)(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)|([A-Za-z_][A-Za-z0-9_]*))\s*\)/gi;
    while ((m = hashAssignRe.exec(body)) !== null) {
      events.push({
        pos: m.index,
        type: 'hash',
        varName: m[1].toLowerCase(),
        sig: m[2] || m[3] || null,
        regVar: m[4] ? m[4].toLowerCase() : null,
        defVar: m[5] ? m[5].toLowerCase() : null,
      });
    }
    const selectHashIntoRe =
      /\bselect\s+md5\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+\([^']*\))'\s*\)|'([A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\([^')]*\))'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure|([A-Za-z_][A-Za-z0-9_]*)(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?)\s*\)|([A-Za-z_][A-Za-z0-9_]*))\s*\)\s+into\s+(?:strict\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi;
    while ((m = selectHashIntoRe.exec(body)) !== null) {
      events.push({
        pos: m.index,
        type: 'hash',
        varName: m[5].toLowerCase(),
        sig: m[1] || m[2] || null,
        regVar: m[3] ? m[3].toLowerCase() : null,
        defVar: m[4] ? m[4].toLowerCase() : null,
      });
    }
    const cmpMd5RegVarRe =
      /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)?\s*\)\s*\)\s*(?:(is\s+distinct\s+from|<>|!=)\s*'([0-9a-f]{32})'|not\s+in\s*\(([^)]+)\))/gi;
    while ((m = cmpMd5RegVarRe.exec(body)) !== null) {
      const hashes = m[3]
        ? [m[3].toLowerCase()]
        : [...(m[4] || '').matchAll(/'([0-9a-f]{32})'/gi)].map((h) => h[1].toLowerCase());
      events.push({
        pos: m.index,
        len: m[0].length,
        type: 'cmp-reg',
        varName: m[1].toLowerCase(),
        hashes,
      });
    }
    const cmpMd5DefVarRe =
      /\bmd5\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*(?:(is\s+distinct\s+from|<>|!=)\s*'([0-9a-f]{32})'|not\s+in\s*\(([^)]+)\))/gi;
    while ((m = cmpMd5DefVarRe.exec(body)) !== null) {
      const hashes = m[3]
        ? [m[3].toLowerCase()]
        : [...(m[4] || '').matchAll(/'([0-9a-f]{32})'/gi)].map((h) => h[1].toLowerCase());
      events.push({
        pos: m.index,
        len: m[0].length,
        type: 'cmp-def',
        varName: m[1].toLowerCase(),
        hashes,
      });
    }
    const cmpHashVarRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:(is\s+distinct\s+from|<>|!=)\s*'([0-9a-f]{32})'|not\s+in\s*\(([^)]+)\))/gi;
    while ((m = cmpHashVarRe.exec(body)) !== null) {
      const hashes = m[3]
        ? [m[3].toLowerCase()]
        : [...(m[4] || '').matchAll(/'([0-9a-f]{32})'/gi)].map((h) => h[1].toLowerCase());
      events.push({
        pos: m.index,
        len: m[0].length,
        type: 'cmp-hash',
        varName: m[1].toLowerCase(),
        hashes,
      });
    }

    events.sort((a, b) => a.pos - b.pos);
    for (const ev of events) {
      if (ev.type === 'reg') {
        regprocVars.set(ev.varName, ev.sig);
      } else if (ev.type === 'def') {
        const resolved = ev.sig ?? (ev.srcVar ? regprocVars.get(ev.srcVar) : null);
        if (resolved) defVars.set(ev.varName, resolved);
        else defVars.delete(ev.varName);
      } else if (ev.type === 'hash') {
        const resolved =
          ev.sig ??
          (ev.regVar ? regprocVars.get(ev.regVar) : null) ??
          (ev.defVar ? defVars.get(ev.defVar) : null);
        if (resolved) hashVars.set(ev.varName, resolved);
        else hashVars.delete(ev.varName);
      } else if (ev.type === 'cmp-reg') {
        const sig = regprocVars.get(ev.varName);
        if (sig && ev.hashes.length > 0) {
          pinObservations.push({
            sig,
            hashes: ev.hashes,
            absOffset: block.bodyStart + ev.pos,
            matchLen: ev.len,
            preKind: 'var-bound-pin',
          });
        }
      } else if (ev.type === 'cmp-def') {
        const sig = defVars.get(ev.varName);
        if (sig && ev.hashes.length > 0) {
          pinObservations.push({
            sig,
            hashes: ev.hashes,
            absOffset: block.bodyStart + ev.pos,
            matchLen: ev.len,
            preKind: 'var-bound-pin',
          });
        }
      } else if (ev.type === 'cmp-hash') {
        const sig = hashVars.get(ev.varName);
        if (sig && ev.hashes.length > 0) {
          pinObservations.push({
            sig,
            hashes: ev.hashes,
            absOffset: block.bodyStart + ev.pos,
            matchLen: ev.len,
            preKind: 'var-bound-pin',
          });
        }
      }
    }
  }

  pinObservations.sort((a, b) => a.absOffset - b.absOffset);
  for (const obs of pinObservations) {
    const { sig, hashes, absOffset, matchLen, preKind } = obs;
    if (!sig || !sig.includes('(') || hashes.length === 0) continue;
    const normalizedSig = normalizeSignature(sig);
    const line = lineNumberAtOffset(lineStarts, absOffset);
    const enclosing = doBlocks.find((b) => absOffset >= b.bodyStart && absOffset < b.bodyEnd);
    const blockStart = enclosing ? enclosing.bodyStart : -1;

    if (
      isPostImageAssertionContext(
        code,
        absOffset,
        matchLen,
        normalizedSig,
        doBlocks,
        createFnOffsets,
        inPlaceRewriteOffsets,
        alterFnOffsets
      )
    ) {
      if (hashes.length === 1) {
        postImages.push({
          sig,
          normalizedSig,
          md5: hashes[0],
          line,
          kind: 'post-assertion',
        });
      }
    } else if (
      blockStart >= 0 &&
      hashes.length === 1 &&
      !redefinedSigs.has(normalizedSig) &&
      preImages.some(
        (p) =>
          p.normalizedSig === normalizedSig &&
          p.blockStart !== undefined &&
          p.blockStart >= 0 &&
          p.blockStart < blockStart &&
          p.acceptedMd5s.includes(hashes[0])
      )
    ) {
      // A migration that pins an unchanged dependency function in an early DO block
      // and re-asserts that exact same MD5 in a later contract-proof DO block
      // without redefining that overload is proving its post-image stayed identical.
      postImages.push({
        sig,
        normalizedSig,
        md5: hashes[0],
        line,
        kind: 'unchanged-post-assertion',
      });
    } else {
      preImages.push({
        sig,
        normalizedSig,
        md5: hashes[0],
        acceptedMd5s: hashes,
        line,
        kind: preKind,
        blockStart,
      });
    }
  }

  // 3. `-- @live-proof:` comment post-image MD5 assertions:
  //    -- @live-proof: ... md5(pg_get_functiondef('schema.fn(args)'::regprocedure)) = '<md5>'
  const lines = src.split('\n');
  const liveProofRe =
    /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+)'\s*\)|'([^']+)'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)\s*\)\s*\)\s*=\s*'([0-9a-f]{32})'/gi;
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (!/^\s*--\s*@live-proof:/i.test(lines[idx])) continue;
    let lpMatch;
    liveProofRe.lastIndex = 0;
    while ((lpMatch = liveProofRe.exec(lines[idx])) !== null) {
      const sig = lpMatch[1] || lpMatch[2];
      if (!sig || !sig.includes('(')) continue;
      const normalizedSig = normalizeSignature(sig);
      postImages.push({
        sig,
        normalizedSig,
        md5: lpMatch[3].toLowerCase(),
        line: idx + 1,
        kind: 'live-proof',
      });
    }
  }

  // 3b. The catalog-row spelling of the same assertion (on main since
  //     20261118024233): the MD5 is taken from the row's own oid and the
  //     function is named by the row filter.
  //    -- @live-proof: (SELECT md5(pg_get_functiondef(oid))='<md5>' ... FROM pg_proc WHERE oid='schema.fn(args)'::regprocedure)
  const liveProofRowMd5Re =
    /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*(?:[a-z_]+\s*\.\s*)?oid\s*\)\s*\)\s*=\s*'([0-9a-f]{32})'/gi;
  const liveProofRowSigRe =
    /\boid\s*=\s*(?:(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'([^']+)'\s*\)|'([^']+)'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure)/gi;
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (!/^\s*--\s*@live-proof:/i.test(lines[idx])) continue;
    const md5s = [...lines[idx].matchAll(liveProofRowMd5Re)].map((m) => m[1].toLowerCase());
    const sigs = [...lines[idx].matchAll(liveProofRowSigRe)]
      .map((m) => m[1] || m[2])
      .filter((sig) => sig && sig.includes('('));
    // One function and one MD5 on the line, or the pairing is not known.
    if (md5s.length !== 1 || sigs.length !== 1) continue;
    postImages.push({
      sig: sigs[0],
      normalizedSig: normalizeSignature(sigs[0]),
      md5: md5s[0],
      line: idx + 1,
      kind: 'live-proof',
    });
  }

  return {
    preImages,
    postImages,
    redefinedSigs,
    rewrittenByName: extractImagesRewrittenByName(doBlocks),
  };
}

/**
 * WHAT A RECORDING LEFT INSTALLED IS DECLARED IN ITS MANIFEST ROW (2026-12-11).
 *
 * A verified recording (scripts/ci/recording-only.mjs: a manifest row, and the
 * file byte-identical to the SQL production ran) cannot gain a post-image
 * declaration in its own text without ceasing to be byte-identical. Three
 * recordings of 2026-12-10 (20261210160620, 20261210163403, 20261210164850)
 * pin functions by pre-image md5 and were refused by the post-image law for a
 * declaration they can never carry in-file. The declaration lives beside the
 * rest of the recording's live evidence instead: the manifest row's
 * `postImages`, a list of `{ "function": "schema.fn(args)", "md5": "<md5>" }`
 * read from production (md5(pg_get_functiondef(...))) when the row was written.
 * Only the classifier's exact "recorded" answer admits a row: for new work, an
 * edited recording or an unreadable manifest this returns nothing and the
 * in-file rule binds unchanged.
 */
export function recordedPostImages(file, { repo, manifest } = {}) {
  const name = basename(String(file));
  const rel = `supabase/migrations/${name}`;
  let loaded;
  try {
    loaded = manifest ?? loadManifest(repo ?? process.cwd());
    if (loaded.error) return [];
    if (classifyMigration(rel, { repo, manifest: loaded })?.state !== 'recorded') return [];
  } catch {
    return [];
  }
  const row = loaded.rows.get(String(recordedVersion(rel)));
  const list = Array.isArray(row?.postImages) ? row.postImages : [];
  const out = [];
  for (const entry of list) {
    const sig = typeof entry?.function === 'string' ? entry.function : '';
    const md5 = String(entry?.md5 ?? '').toLowerCase();
    if (!/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\(.*\)$/.test(sig)) continue;
    if (!/^[0-9a-f]{32}$/.test(md5)) continue;
    out.push({
      sig,
      normalizedSig: normalizeSignature(sig),
      md5,
      line: 0,
      kind: 'recorded-manifest',
    });
  }
  return out;
}

/**
 * Analyze an ordered list of `{ file, sql }` migrations for pre-image MD5
 * collisions. Only migrations matching `isPreimageCollisionChecked(file)`
 * (timestamp >= 20261120000000) are flagged, while earlier migrations still
 * contribute their post-image MD5s to the function state table.
 */
export function findPreimageCollisions(migrations) {
  const ordered = [...migrations].sort((a, b) => a.file.localeCompare(b.file));
  const latestPostBySig = new Map();
  const collisions = [];

  for (const migration of ordered) {
    const pins = migration._pins ?? extractMigrationMd5Pins(migration.sql);
    const { preImages, redefinedSigs } = pins;
    // A recording's manifest row declares what it left installed (recordedPostImages).
    const postImages = [...pins.postImages, ...(migration.recordedPostImages ?? [])];

    if (isPreimageCollisionChecked(migration.file)) {
      // Collect all accepted pre-image MD5s per normalized signature in this migration.
      const acceptedBySig = new Map();
      for (const pre of preImages) {
        if (!acceptedBySig.has(pre.normalizedSig)) {
          acceptedBySig.set(pre.normalizedSig, new Set());
        }
        const set = acceptedBySig.get(pre.normalizedSig);
        for (const h of pre.acceptedMd5s) set.add(h);
      }

      const reportedForFileSig = new Set();
      for (const pre of preImages) {
        const latest = latestPostBySig.get(pre.normalizedSig);
        if (!latest) continue;

        const accepted = acceptedBySig.get(pre.normalizedSig);
        if (accepted && accepted.has(latest.md5)) continue;

        const dedupeKey = `${pre.normalizedSig}::${pre.md5}::${latest.md5}`;
        if (reportedForFileSig.has(dedupeKey)) continue;
        reportedForFileSig.add(dedupeKey);

        collisions.push({
          file: migration.file,
          line: pre.line,
          signature: pre.sig,
          normalizedSignature: pre.normalizedSig,
          expectedPreMd5: pre.md5,
          acceptedPreMd5s: [...(accepted ?? [pre.md5])],
          earlierFile: latest.file,
          earlierLine: latest.line,
          earlierPostMd5: latest.md5,
        });
      }
    }

    // Clear stale earlier post-images only for the exact function overload
    // fully redefined here without an explicit post-image MD5; sibling
    // overloads keep their tracked post-images, and declared postImages below
    // restore the new known post-image if present.
    for (const sig of redefinedSigs) {
      latestPostBySig.delete(sig);
    }
    for (const { name, md5 } of pins.rewrittenByName ?? []) {
      for (const [sig, latest] of latestPostBySig) {
        if (latest.md5 === md5 && bareFunctionName(sig) === name) latestPostBySig.delete(sig);
      }
    }

    // Advance the known post-image state after checking this migration's pre-images.
    for (const post of postImages) {
      latestPostBySig.set(post.normalizedSig, {
        md5: post.md5,
        file: migration.file,
        line: post.line,
        sig: post.sig,
      });
    }
  }

  return collisions;
}

function bareFunctionName(normalizedSig) {
  const openIdx = normalizedSig.indexOf('(');
  const full = openIdx >= 0 ? normalizedSig.slice(0, openIdx) : normalizedSig;
  const dotIdx = full.lastIndexOf('.');
  return dotIdx >= 0 ? full.slice(dotIdx + 1) : full;
}

function candidateHistoricalFilesViaGit(migrationsDir, fnNames) {
  if (fnNames.length === 0) return [];
  const args = ['grep', '-l', '-i', '-F', '--cached'];
  for (const name of fnNames) {
    args.push('-e', name);
  }
  args.push('--', '.');
  try {
    const out = execFileSync('git', args, {
      cwd: migrationsDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.endsWith('.sql'))
      .map((line) => basename(line));
  } catch (err) {
    if (err && typeof err === 'object' && err.status === 1) return [];
    return null;
  }
}

/**
 * Scan all SQL migrations in a directory and report pre-image collisions for
 * migrations >= PREIMAGE_COLLISION_CHECKED_FROM.
 */
export function checkMigrationsDir(migrationsDir) {
  if (!existsSync(migrationsDir)) {
    return { totalCount: 0, checkedCount: 0, collisions: [] };
  }
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const checkedNames = [];
  const earlierNames = [];
  for (const name of files) {
    if (isPreimageCollisionChecked(name)) checkedNames.push(name);
    else earlierNames.push(name);
  }

  // Always read all checked migrations (>= 20261120000000) directly from disk.
  const repo = join(migrationsDir, '..', '..');
  let manifest;
  try {
    manifest = loadManifest(repo);
  } catch {
    manifest = undefined;
  }
  const checkedMigrations = checkedNames.map((name) => ({
    file: `supabase/migrations/${name}`,
    sql: readFileSync(join(migrationsDir, name), 'utf8'),
    recordedPostImages: manifest ? recordedPostImages(name, { repo, manifest }) : [],
  }));

  const pinnedFnNames = new Set();
  for (const m of checkedMigrations) {
    m._pins = extractMigrationMd5Pins(m.sql);
    for (const pre of m._pins.preImages) {
      const fnName = bareFunctionName(pre.normalizedSig);
      if (fnName) pinnedFnNames.add(fnName);
    }
  }

  if (pinnedFnNames.size === 0) {
    return { totalCount: files.length, checkedCount: checkedNames.length, collisions: [] };
  }

  let relevantEarlierNames = earlierNames;
  if (earlierNames.length > 200) {
    const gitCandidates = candidateHistoricalFilesViaGit(migrationsDir, [...pinnedFnNames]);
    if (gitCandidates !== null) {
      const earlierSet = new Set(earlierNames);
      const selected = new Set(gitCandidates.filter((name) => earlierSet.has(name)));
      // Also include any earlier recorded migration whose manifest postImages names a pinned function.
      if (manifest?.rows) {
        for (const name of earlierNames) {
          if (selected.has(name)) continue;
          const ver = migrationVersion(name);
          const row = ver ? manifest.rows.get(ver) : null;
          if (!Array.isArray(row?.postImages)) continue;
          if (
            row.postImages.some((entry) => {
              const fn = bareFunctionName(normalizeSignature(String(entry?.function ?? '')));
              return fn && pinnedFnNames.has(fn);
            })
          ) {
            selected.add(name);
          }
        }
      }
      relevantEarlierNames = [...selected].sort();
    }
  }

  const earlierMigrations = relevantEarlierNames.map((name) => ({
    file: `supabase/migrations/${name}`,
    sql: readFileSync(join(migrationsDir, name), 'utf8'),
    recordedPostImages: manifest ? recordedPostImages(name, { repo, manifest }) : [],
  }));

  const collisions = findPreimageCollisions([...earlierMigrations, ...checkedMigrations]);
  return { totalCount: files.length, checkedCount: checkedNames.length, collisions };
}

function main() {
  const dirArg = process.argv[2] || join(process.cwd(), 'supabase', 'migrations');
  const { totalCount, checkedCount, collisions } = checkMigrationsDir(dirArg);

  if (collisions.length > 0) {
    console.error(
      `[check-migration-preimage-collisions] FAIL: ${collisions.length} pre-image MD5 collision(s) detected:`
    );
    for (const c of collisions) {
      console.error(`  ${c.file}:${c.line} pins ${c.signature} to pre-image ${c.expectedPreMd5}`);
      console.error(
        `    but earlier migration ${c.earlierFile}:${c.earlierLine} already produces post-image ${c.earlierPostMd5}`
      );
    }
    console.error(
      '\nRebase this migration on top of the earlier migration and pin its post-image MD5 instead.'
    );
    process.exit(1);
  }

  console.log(
    `[check-migration-preimage-collisions] OK: ${checkedCount} migration(s) >= ${PREIMAGE_COLLISION_CHECKED_FROM} checked against ${totalCount} total migrations (${basename(dirArg)}).`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

/**
 * A REPLAY READS A JSON FILE OF ANY SIZE (2026-12-26, PLO lead-27 worker harden29).
 *
 * Node holds no string longer than 0x1fffffe8 characters. `JSON.parse(readFileSync(path, 'utf8'))` therefore works on
 * the one-day file a tool is developed against and throws "Cannot create a string longer than 0x1fffffe8 characters"
 * on the same file for the whole window, before the first hand is replayed. That is how the one-shot reraise25 grade
 * ended at 3:25 AM on 2026-12-26 (TOOL_CRASH: its replay read `work/ctx.json` of a three-day window as one string),
 * after its development proof had only ever used one day. The job's own script was repaired by hand that morning; the
 * repository's replay tools still read `--job` the same way, so every job pinned to them carried the same ceiling.
 *
 * `readJsonOfAnySize` answers exactly what `JSON.parse` answers. A file under `wholeLimit` bytes is read as before, in
 * one piece. A larger file is read in pieces and split where a reader of hands needs it split: the members of the
 * top-level object are parsed one at a time, and where a member is an array (a job's `hands`) its elements are parsed
 * one at a time; a top-level array likewise. The longest string ever made is one member or one element, so the file's
 * size no longer bounds the window. A single member or element that is itself too long is refused by name.
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';

/** The longest string Node can hold, in characters. */
export const NODE_STRING_LIMIT = 0x1fffffe8;
/** Files of this many bytes or more are read in pieces. Far under the limit: one byte is at most one character. */
export const WHOLE_FILE_LIMIT = 256 * 1024 * 1024;
const PIECE = 64 * 1024 * 1024;

export interface JsonOfAnySizeOptions {
  /** Read in pieces from this many bytes on (default WHOLE_FILE_LIMIT). */
  readonly wholeLimit?: number;
  /** Bytes read from the file at a time (default 64 MiB). */
  readonly piece?: number;
  /** Told the byte length of every piece of text that is parsed on its own. */
  readonly onSlice?: (bytes: number) => void;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const isSpace = (c: number): boolean => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

const BARE = Symbol('a bare value');

function put(target: Record<string, unknown>, key: string, value: unknown): void {
  // As JSON.parse does: an own property, even for "__proto__".
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** What `JSON.parse(readFileSync(path, 'utf8'))` answers, for a file of any size. */
export function readJsonOfAnySize(path: string, options: JsonOfAnySizeOptions = {}): unknown {
  const wholeLimit = options.wholeLimit ?? WHOLE_FILE_LIMIT;
  const fd = openSync(path, 'r');
  try {
    if (fstatSync(fd).size < wholeLimit) return JSON.parse(readFileSync(fd, 'utf8'));
    const split = readInPieces(fd, path, options.piece ?? PIECE, options.onSlice);
    // A bare value (a number, a string) has no members to split: read it as before.
    return split === BARE ? JSON.parse(readFileSync(path, 'utf8')) : split;
  } finally {
    closeSync(fd);
  }
}

function readInPieces(
  fd: number,
  path: string,
  pieceBytes: number,
  onSlice: ((bytes: number) => void) | undefined
): unknown {
  const bad = (what: string): Error => new SyntaxError(`${path}: not one JSON document (${what})`);
  const piece = Buffer.allocUnsafe(Math.max(1, pieceBytes));
  let top: Record<string, unknown> | unknown[] | null = null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let done = false;
  // The array member of the top-level object that is being read element by element.
  let array: unknown[] | null = null;
  let arrayKey = '';
  let afterArray = false;
  // How many members or elements the container being split has given so far, and whether a comma is owed one more.
  let given = 0;
  let owed = false;
  let parts: Buffer[] = [];
  let from = 0;
  let n = 0;

  const take = (to: number): string => {
    if (to > from) parts.push(piece.subarray(from, to));
    const bytes = parts.reduce((sum, p) => sum + p.length, 0);
    if (bytes >= NODE_STRING_LIMIT)
      throw new RangeError(
        `${path}: one member or element is ${bytes} bytes, longer than a string can be; it must be split further`
      );
    const text = (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString('utf8');
    parts = [];
    if (text.trim() !== '') onSlice?.(bytes);
    return text;
  };
  /** One finished member of the top-level object or element of an array; `last` when its container closes. */
  const give = (text: string, last: boolean, into: 'top' | 'array'): void => {
    if (text.trim() === '') {
      if (!last || owed) throw bad('an empty member or element');
      return;
    }
    if (into === 'array') array!.push(JSON.parse(text));
    else if (Array.isArray(top)) top.push(JSON.parse(text));
    else {
      const member = JSON.parse(`{${text}}`) as Record<string, unknown>;
      for (const key of Object.keys(member)) put(top!, key, member[key]);
    }
    given++;
    owed = !last;
  };

  for (;;) {
    n = readSync(fd, piece, 0, piece.length, null);
    if (n <= 0) break;
    from = 0;
    for (let i = 0; i < n; i++) {
      const c = piece[i]!;
      if (done) {
        if (!isSpace(c)) throw bad('text after its end');
        continue;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (c === BACKSLASH) escaped = true;
        else if (c === QUOTE) inString = false;
        continue;
      }
      if (depth === 0) {
        if (isSpace(c)) continue;
        if (c !== OPEN_OBJECT && c !== OPEN_ARRAY) return BARE;
        top = c === OPEN_OBJECT ? {} : [];
        depth = 1;
        from = i + 1;
        continue;
      }
      if (c === QUOTE) {
        inString = true;
      } else if (c === OPEN_OBJECT || c === OPEN_ARRAY) {
        depth++;
        if (depth === 2 && c === OPEN_ARRAY && !Array.isArray(top) && array === null) {
          // `"key": [` : the key is everything of this member so far.
          if (afterArray) throw bad('two values for one member');
          const head = take(i).trim();
          if (!head.endsWith(':')) throw bad('an array where a member name was expected');
          const key: unknown = JSON.parse(head.slice(0, -1));
          if (typeof key !== 'string') throw bad('a member name that is not a string');
          arrayKey = key;
          if (given > 0 && !owed) throw bad('a missing comma');
          array = [];
          given = 0;
          owed = false;
          from = i + 1;
        }
      } else if (c === CLOSE_OBJECT || c === CLOSE_ARRAY) {
        if (array !== null && depth === 2) {
          if (c !== CLOSE_ARRAY) throw bad('an array closed as an object');
          give(take(i), true, 'array');
          put(top as Record<string, unknown>, arrayKey, array);
          array = null;
          afterArray = true;
          given = 1;
          owed = false;
          from = i + 1;
        } else if (depth === 1) {
          if ((c === CLOSE_ARRAY) !== Array.isArray(top))
            throw bad('closed with the wrong bracket');
          const text = take(i);
          if (afterArray) {
            if (text.trim() !== '') throw bad('text after an array member');
          } else give(text, true, 'top');
          done = true;
        }
        depth--;
      } else if (c === COMMA) {
        if (array !== null && depth === 2) {
          give(take(i), false, 'array');
          from = i + 1;
        } else if (depth === 1) {
          const text = take(i);
          if (afterArray) {
            if (text.trim() !== '') throw bad('text after an array member');
            afterArray = false;
            owed = true;
          } else give(text, false, 'top');
          from = i + 1;
        }
      }
    }
    if (!done && depth >= 1 && from < n) parts.push(Buffer.from(piece.subarray(from, n)));
  }
  if (top === null) return BARE; // empty or all spaces: JSON.parse refuses it by its own words
  if (!done) throw bad('it ends before its end');
  return top;
}

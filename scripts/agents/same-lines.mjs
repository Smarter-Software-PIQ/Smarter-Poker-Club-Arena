/**
 * Do two changes touch the same lines? (2026-12-31)
 *
 * #15357 and #15362 rewrote the same six lines of IdentityDNA.ts ten minutes
 * apart. "The same file" is no answer: 259 pairs of the last 260 pull requests
 * share a file and six of them were worth a word. This compares the places two
 * patches touch, by the text around them, so it holds when main has moved between
 * them. Read by who-else.mjs (before a push) and tell-same-lines.mjs (on the
 * pull request). Pure: patches in, places out.
 */

/** Files everybody adds a line to, and files a machine writes. Meeting there says nothing about the work. */
export const SHARED_FILES = [
  /^(docs|artifacts|\.github)\//,
  /^(CLAUDE|AGENTS)\.md$/,
  /\.(json|jsonl|md|txt|snap|lock|svg|sha256)$/,
  /(^|\/)dist\//,
];
export const isShared = (path) => SHARED_FILES.some((p) => p.test(path));

/** Branches that hold a copy of work, not work. */
export const NOT_WORK =
  /^(main|agent-claims|push-to-live-records|HEAD)$|^(backup|rescue|bookmark|handoff|wip|probe|ci-marker|horse-evidence|dependabot|renovate|preview)\//;
export const laneOf = (branch) => /^(agent\/[^/]+)\//.exec(branch)?.[1] ?? branch;

/** The same place in two files that main has moved apart by at most this many lines. */
const DRIFT = 300;
/** One equal new line is chance; two are the same edit. A shorter one says nothing. */
const SAME_NEW_LINES = 2;
const LONG_ENOUGH = 25;
const words = (text, length) => text.length >= length && /[A-Za-z]{3}/.test(text);

/**
 * What one file's patch touches. `places`: two old lines next to each other, as
 * text, when one of them was removed or something was put between them; so an
 * edit, its neighbour and an insertion at the same spot all meet. `added`: new lines.
 */
export function readPatch(patch) {
  const places = new Map();
  const added = new Set();
  let line = 0;
  let before = null; // { text, touched } the last old line
  let inserted = false;
  for (const row of String(patch ?? '').split('\n')) {
    const start = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(row);
    if (start) {
      line = Number(start[1]);
      before = null;
      inserted = false;
      continue;
    }
    const text = row.slice(1).trim();
    if (row[0] === '+') {
      added.add(text);
      inserted = true;
    } else if (line > 0 && (row[0] === '-' || row[0] === ' ')) {
      const touched = row[0] === '-';
      if (before && (touched || before.touched || inserted) && words(before.text + text, 16))
        places.set(`${before.text}\n${text}`, touched || !before.touched ? line : line - 1);
      before = { text, touched };
      inserted = false;
      line += 1;
    }
  }
  return { places, added };
}

/** What main holds at a path now, as places and lines; null when it has no such file. */
export function readMain(text) {
  if (text === null || text === undefined) return null;
  const rows = String(text)
    .split('\n')
    .map((row) => row.trim());
  return {
    lines: new Set(rows),
    places: new Set(rows.slice(1).map((row, i) => `${rows[i]}\n${row}`)),
  };
}

/**
 * Where change `a` meets change `b`. Each: [{ path, patch, isNew }].
 * `main(path)` answers the file's text on main now, or null: a place main has
 * already changed, or a line it already holds, is a landed change that one of
 * them has not merged yet, not two people at one task.
 * Answers [{ path, lines, same, bothNew }]: line numbers of the old file as `a`
 * read it, and how many new lines are word for word the same.
 */
export async function overlap(a, b, main) {
  const theirs = new Map(b.map((file) => [file.path, file]));
  const out = [];
  for (const file of a) {
    const other = theirs.get(file.path);
    if (!other || isShared(file.path)) continue;
    const mine = readPatch(file.patch);
    const them = readPatch(other.patch);
    let places = [...mine.places].filter(
      ([place, at]) => Math.abs((them.places.get(place) ?? Infinity) - at) <= DRIFT
    );
    let same = [...mine.added].filter(
      (text) =>
        words(text, LONG_ENOUGH) &&
        !/^(\/\/|\*|\/\*|--|#|import\b)/.test(text) &&
        them.added.has(text)
    );
    const bothNew = Boolean(file.isNew && other.isNew);
    if (places.length === 0 && same.length < SAME_NEW_LINES && !bothNew) continue;
    const now = readMain(await main(file.path));
    // A rewrite can leave one old pair standing by chance: most of them must still be there.
    const standing = places.filter(([place]) => now?.places.has(place));
    places = standing.length * 2 >= places.length ? standing : [];
    same = same.filter((text) => !now?.lines.has(text));
    if (places.length === 0 && same.length < SAME_NEW_LINES && !(bothNew && !now)) continue;
    out.push({
      path: file.path,
      lines: [...new Set(places.map(([, at]) => at))].sort((x, y) => x - y),
      same: same.length,
      bothNew: bothNew && !now,
    });
  }
  return out;
}

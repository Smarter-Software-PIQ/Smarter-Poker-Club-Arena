#!/usr/bin/env node
// EVERY PLACE A HORSE DECISION READS AN OPPONENT, COUNTED FROM THE SOURCE (shared memory swarm, worker shm-verify,
// 2026-12-27).
//
// On Dec 27 a Horse knew nothing of a player the platform held 20+ hands of at 55% of first decisions, and the
// platform's record reached a decision only where one option carried it. Each opponent read was written on the
// Horse's own short memory, many behind a hand floor a short match never reaches (a 15-hand gate in a heads-up match
// the owner won in 18). The shared read (server/src/engine/opponentKnowledge/decisionOpponentKnowledge.ts and the
// opponent record read) is the one door. This scanner is what the law
// tests/a-new-opponent-read-goes-through-the-shared-read.law.test.ts compares with docs/horse-opponent-read-inventory.json:
//   methods  every static method of HorseMind, each listed as an opponent read or not (a new one must be listed)
//   reads    per source file, the calls of HorseMind opponent-read methods (a new call must go through the shared
//            read, or be added here with the reason it cannot)
//   floors   per source file, the comparisons of a hand count with a floor (`hands >= 8`, `hands < MIN_...`): a new
//            floor needs a recorded reason, because a floor is where a read goes silent on a known player
// Usage: node scripts/ci/opponent-read-inventory.mjs [--root dir] [--write]   (prints the scan; --write refreshes
// the counts in the inventory and keeps every recorded reason). Reads source text only.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INVENTORY_PATH = 'docs/horse-opponent-read-inventory.json';
export const HORSE_MIND_PATH = 'server/src/engine/HorseMind.ts';
export const SCANNED_DIRS = ['server/src/engine', 'server/src/services', 'server/src/lightning'];
/** A HorseMind method whose name says it answers something about a player's recorded play. */
export const READ_NAME =
  /^(opponentRead\w*|getStats|getScopedStats|getPair|getExploitCounters|currentExploitCounters|getFlopStabCounters|targetingOf|bandFor|bandsForOpponents|isLagBully|exploit|tableExploit|styleRead\w*|foldVsAggressionRate|evFoldMul|postflopFoldShift|\w+(Of|Read|Rate|Tendency))$/;
const NOT_READ_NAME =
  /^(set|import|export|note|apply|learn|arm|drop|clear|enable|mark|replace|requeue|merge|begin|take|create)/;
export const FLOOR = /\b[\w.?]*[hH]ands\s*(>=|<=|<|>)\s*(\d+|[A-Z][A-Z0-9_]{2,})\b/g;

const isSource = (name) =>
  name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts');

function walk(root, dir, out) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1
  )) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== '__fixtures__' && e.name !== 'testing')
        walk(root, rel, out);
    } else if (isSource(e.name)) out.push(rel);
  }
}

export function horseMindMethods(root) {
  const src = readFileSync(join(root, HORSE_MIND_PATH), 'utf8');
  const at = src.indexOf('export class HorseMind {');
  const body = at >= 0 ? src.slice(at) : '';
  const names = new Set();
  for (const m of body.matchAll(/^  static (?:async )?(?:get |set )?([a-zA-Z_]\w*)\s*[(<]/gm))
    names.add(m[1]);
  return [...names].sort();
}

export const looksLikeRead = (name) => READ_NAME.test(name) && !NOT_READ_NAME.test(name);

/** The scan of a tree: { methods, reads: { file: n }, floors: { file: n } }. `readMethods` decides what a read is. */
export function scan(root, readMethods) {
  const methods = horseMindMethods(root);
  const readSet = new Set(readMethods ?? methods.filter(looksLikeRead));
  const files = [];
  for (const d of SCANNED_DIRS) walk(root, d, files);
  const reads = {};
  const floors = {};
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    if (f !== HORSE_MIND_PATH) {
      let n = 0;
      for (const m of text.matchAll(/\bHorseMind\.([a-zA-Z_]\w*)\s*\(/g))
        if (readSet.has(m[1])) n += 1;
      if (n > 0) reads[f] = n;
    }
    const k = [...text.matchAll(FLOOR)].length;
    if (k > 0) floors[f] = k;
  }
  return { methods, reads, floors };
}

/** What the law reports: every way the tree has more than the inventory allows. Empty = clean. */
export function compare(found, inventory) {
  const problems = [];
  const listed = new Set([...(inventory.readMethods ?? []), ...(inventory.otherMethods ?? [])]);
  for (const m of found.methods)
    if (!listed.has(m))
      problems.push(
        `HorseMind.${m} is new: list it under readMethods (it answers something about a player's play) or otherMethods in ${INVENTORY_PATH}`
      );
  for (const kind of ['reads', 'floors']) {
    for (const [file, n] of Object.entries(found[kind])) {
      const e = inventory[kind]?.[file];
      const allowed = e && typeof e.count === 'number' ? e.count : 0;
      const reason = e && typeof e.reason === 'string' ? e.reason.trim() : '';
      if (n > allowed)
        problems.push(
          kind === 'reads'
            ? `${file}: ${n} direct HorseMind opponent reads, ${allowed} recorded. A new decision path reads an opponent through the shared read (decisionOpponentKnowledge / the opponent record read); if it cannot, record the count and the reason in ${INVENTORY_PATH}`
            : `${file}: ${n} hand-count floors, ${allowed} recorded. A floor silences a read on a known player: record the count and the reason in ${INVENTORY_PATH}`
        );
      else if (allowed > 0 && reason.length < 12)
        problems.push(`${file}: the recorded ${kind} entry has no reason`);
    }
  }
  return problems;
}

export function refreshed(found, inventory, reason) {
  const keep = (kind) =>
    Object.fromEntries(
      Object.entries(found[kind])
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([f, n]) => [f, { count: n, reason: inventory?.[kind]?.[f]?.reason ?? reason }])
    );
  const known = new Set([...(inventory?.readMethods ?? []), ...(inventory?.otherMethods ?? [])]);
  const readMethods = found.methods.filter((m) =>
    known.has(m) ? inventory.readMethods.includes(m) : looksLikeRead(m)
  );
  return {
    note: inventory?.note ?? '',
    readMethods,
    otherMethods: found.methods.filter((m) => !readMethods.includes(m)),
    reads: keep('reads'),
    floors: keep('floors'),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const ri = args.indexOf('--root');
  const root = resolve(ri >= 0 ? args[ri + 1] : join(fileURLToPath(import.meta.url), '../../..'));
  const invPath = join(root, INVENTORY_PATH);
  const inventory = existsSync(invPath) ? JSON.parse(readFileSync(invPath, 'utf8')) : null;
  const found = scan(root, inventory?.readMethods);
  if (args.includes('--write')) {
    const next = refreshed(
      scan(root, inventory?.readMethods ?? undefined),
      inventory,
      'present on 2026-12-27, before the shared read reached every game: the shared memory swarm moves it to the shared read or records why it stays'
    );
    writeFileSync(invPath, `${JSON.stringify(next, null, 2)}\n`);
    process.stdout.write(`wrote ${INVENTORY_PATH}\n`);
  } else {
    const problems = inventory ? compare(found, inventory) : ['no inventory'];
    process.stdout.write(
      `${JSON.stringify({ methods: found.methods.length, readFiles: Object.keys(found.reads).length, readCalls: Object.values(found.reads).reduce((a, b) => a + b, 0), floorFiles: Object.keys(found.floors).length, floors: Object.values(found.floors).reduce((a, b) => a + b, 0), problems }, null, 2)}\n`
    );
    process.exitCode = problems.length > 0 ? 1 : 0;
  }
}

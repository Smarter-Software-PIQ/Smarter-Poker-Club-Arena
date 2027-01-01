/**
 * Writes builtinExports.json: what the oldest Node of the hosted checks really has. Run it WITH that Node:
 *
 *   ~/.nvm/versions/node/v20.x/bin/node server/src/testing/oldestCiNode/writeBuiltinExports.mjs
 *
 * It refuses any other major than the lowest `node-version:` in .github/workflows/ci.yml, so the list is never
 * taken from a newer Node by mistake. Read by oldestCiNode.ts and its law (aServerSourceStartsOnTheOldestCiNode).
 */
import { builtinModules } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ci = readFileSync(
  join(HERE, '..', '..', '..', '..', '.github', 'workflows', 'ci.yml'),
  'utf8'
);
const majors = [...ci.matchAll(/^\s*node-version:\s*['"]?(\d+)/gm)].map((m) => Number(m[1]));
const oldest = Math.min(...majors);
const mine = Number(process.versions.node.split('.')[0]);
if (mine !== oldest) {
  console.error(
    `run this with Node ${oldest} (the lowest node-version in ci.yml); this is ${process.version}`
  );
  process.exit(1);
}

/** Calls of newer JavaScript that read like a static method, so a scan can see them. Probed here, never typed. */
const STATIC_CALLS = [
  'Object.groupBy',
  'Map.groupBy',
  'Promise.withResolvers',
  'Promise.try',
  'Array.fromAsync',
  'RegExp.escape',
  'Error.isError',
  'Iterator.from',
  'Math.sumPrecise',
  'Uint8Array.fromBase64',
  'Uint8Array.fromHex',
];
const modules = {};
// builtinModules leaves out the ones that exist only with the node: prefix on an older Node; each is tried by name
const SCHEME_ONLY = ['test', 'test/reporters', 'sea', 'sqlite'];
const names = new Set([...builtinModules, ...SCHEME_ONLY].map((n) => n.replace(/^node:/, '')));
for (const bare of [...names].filter((n) => !n.startsWith('_')).sort()) {
  try {
    modules[bare] = Object.keys(await import(`node:${bare}`)).sort();
  } catch {
    // not loadable without a flag on this Node: as good as absent
  }
}
const staticCalls = {};
for (const call of STATIC_CALLS) {
  const [owner, method] = call.split('.');
  staticCalls[call] = typeof globalThis[owner]?.[method] === 'function';
}
writeFileSync(
  join(HERE, 'builtinExports.json'),
  `${JSON.stringify({ node: process.version, major: mine, staticCalls, modules }, null, 1)}\n`
);
console.log(`builtinExports.json: ${process.version}, ${Object.keys(modules).length} modules`);

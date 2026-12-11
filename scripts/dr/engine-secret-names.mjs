#!/usr/bin/env node
/**
 * ENGINE SECRET NAMES, NEVER VALUES (2026-12-11, restore readiness gap 4).
 *
 * The engine's runtime secrets live in /opt/club-arena/server/.env on
 * engine-01 and, offline, in ONE encrypted copy on the Mac
 * (scripts/dr/backup-engine-secrets.sh, last refreshed 2026-09-01). Before an
 * owner escrows a second copy (docs/dr/ENGINE-SECRETS-ESCROW.md) somebody has
 * to know WHICH names there are, which the engine code reads, and which of
 * them the platform also holds in a GitHub Actions environment. This tool
 * answers that with names only. It never reads, prints or moves a value:
 *
 *   expected                 names the engine code reads that are secret-like
 *                            (server/src, non-test) plus server/.env.example
 *   host-probe               prints a shell snippet that, run ON the engine
 *                            host, answers "<NAME> present|absent" for each
 *                            expected name and a count of NAME= lines. It
 *                            prints nothing taken from the file but a yes/no
 *                            per name we already know, and one number.
 *                            From the Mac:  node scripts/dr/engine-secret-names.mjs host-probe \
 *                                             | ssh ca-engine bash -s > /tmp/engine-presence.txt
 *   report --host-presence F [--actions F | --gh]
 *                            the comparison table. --gh lists Actions
 *                            environment secret NAMES with the GitHub CLI
 *                            (the API never returns values).
 *
 * Exit codes: 0 report written, 1 a REQUIRED secret is absent on the host,
 * 2 usage, 3 could not tell (an input missing or unreadable, CLAUDE.md 10.86).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ENGINE_ENV = '/opt/club-arena/server/.env';
const SECRETISH = /KEY|SECRET|TOKEN|PASS|PRIVATE|DATABASE_URL|_DSN|CRED|LISTEN_URL/;
const NAME = /^[A-Z][A-Z0-9_]*$/;
const REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
// The engine refuses to serve without these (server/.env.example, src/index.ts);
// every other secret-like name is optional and its absence is reported only.
export const REQUIRED = new Set([
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'INTERNAL_API_KEY',
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '__tests__') continue;
      walk(p, out);
    } else if (/\.(ts|mts|js|mjs)$/.test(entry) && !/\.(test|spec)\.|\.law\./.test(entry))
      out.push(p);
  }
  return out;
}

export function expectedNames(root = ROOT) {
  const names = new Map();
  const re = /process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\])/g;
  for (const file of walk(join(root, 'server/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(re)) {
      const n = m[1] || m[2];
      if (SECRETISH.test(n)) {
        if (!names.has(n)) names.set(n, new Set());
        names.get(n).add(relative(root, file));
      }
    }
  }
  try {
    for (const line of readFileSync(join(root, 'server/.env.example'), 'utf8').split('\n')) {
      const m = /^([A-Z][A-Z0-9_]*)=/.exec(line);
      if (m && SECRETISH.test(m[1]) && !names.has(m[1]))
        names.set(m[1], new Set(['server/.env.example']));
    }
  } catch {
    /* the example is optional; the code is the authority */
  }
  return new Map([...names.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function hostProbe(names) {
  for (const n of names) if (!NAME.test(n)) throw new Error(`refusing a non-name: ${n}`);
  return [
    'set -u',
    `f=${ENGINE_ENV}`,
    '[ -r "$f" ] || { echo "__unreadable"; exit 0; }',
    `for n in ${names.join(' ')}; do`,
    '  if grep -q "^$n=" "$f"; then echo "$n present"; else echo "$n absent"; fi',
    'done',
    'echo "__total $(grep -cE \'^[A-Z][A-Z0-9_]*=\' "$f")"',
    '',
  ].join('\n');
}

/** Parse the host's answer. Anything that is not "<NAME> present|absent" or the
 *  total is refused, so a value can never ride along into a report. */
export function parsePresence(text) {
  const out = new Map();
  let total = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line === '__unreadable') throw new Error('the engine env file was unreadable on the host');
    const t = /^__total (\d+)$/.exec(line);
    if (t) {
      total = Number(t[1]);
      continue;
    }
    const m = /^([A-Z][A-Z0-9_]*) (present|absent)$/.exec(line);
    if (!m) throw new Error('refusing a host answer line that is not "<NAME> present|absent"');
    out.set(m[1], m[2] === 'present');
  }
  if (total === null) throw new Error('the host answer has no total; it is incomplete');
  return { presence: out, total };
}

export function parseActions(text) {
  // "<environment> <NAME>" per line
  const out = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\S+) ([A-Z][A-Z0-9_]*)$/.exec(line);
    if (!m) throw new Error('refusing an Actions line that is not "<environment> <NAME>"');
    if (!out.has(m[2])) out.set(m[2], []);
    out.get(m[2]).push(m[1]);
  }
  return out;
}

function ghActions() {
  const gh = (path) =>
    execFileSync('gh', ['api', path, '--jq', '.environments[]?.name // .secrets[]?.name'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\n')
      .filter(Boolean);
  const lines = [];
  for (const n of gh(`repos/${REPO}/actions/secrets`)) lines.push(`repository ${n}`);
  for (const env of gh(`repos/${REPO}/environments`))
    for (const n of gh(`repos/${REPO}/environments/${env}/secrets`)) lines.push(`${env} ${n}`);
  return lines.join('\n');
}

export function report(expected, presence, total, actions) {
  const rows = [
    '| Secret name | Read by | On engine host | Also in GitHub Actions (write-only, not a recovery copy) |',
    '| --- | --- | --- | --- |',
  ];
  let missing = 0;
  for (const [name, files] of expected) {
    const on = presence.get(name);
    if (on === false && REQUIRED.has(name)) missing++;
    rows.push(
      `| \`${name}\` | ${[...files].slice(0, 2).join(', ')}${files.size > 2 ? ` (+${files.size - 2})` : ''} | ${
        on === undefined
          ? 'not asked'
          : on
            ? 'present'
            : REQUIRED.has(name)
              ? '**ABSENT (required)**'
              : 'absent (optional)'
      } | ${(actions.get(name) ?? []).join(', ') || '-'} |`
    );
  }
  rows.push(
    '',
    `Host env file holds ${total} NAME= line(s); ${expected.size} secret-like name(s) are read by the engine code.`
  );
  return { text: rows.join('\n'), missing };
}

function main(argv) {
  const cmd = argv[0];
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (cmd === 'expected') {
    for (const [n, files] of expectedNames()) console.log(`${n}\t${[...files].join(',')}`);
    return 0;
  }
  if (cmd === 'host-probe') {
    process.stdout.write(hostProbe([...expectedNames().keys()]));
    return 0;
  }
  if (cmd === 'report') {
    const hostFile = opt('--host-presence');
    if (!hostFile) {
      console.error('usage: report --host-presence <file> [--actions <file> | --gh]');
      return 2;
    }
    let parsed, actions;
    try {
      parsed = parsePresence(readFileSync(hostFile, 'utf8'));
      const actionsText = argv.includes('--gh')
        ? ghActions()
        : opt('--actions')
          ? readFileSync(opt('--actions'), 'utf8')
          : '';
      actions = parseActions(actionsText);
    } catch (e) {
      console.error(`UNKNOWN: ${e.message}`);
      return 3;
    }
    const { text, missing } = report(expectedNames(), parsed.presence, parsed.total, actions);
    console.log(text);
    return missing ? 1 : 0;
  }
  console.error(
    'usage: engine-secret-names.mjs expected | host-probe | report --host-presence <file> [--actions <file> | --gh]'
  );
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));

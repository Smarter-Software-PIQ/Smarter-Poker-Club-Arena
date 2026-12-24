#!/usr/bin/env node
// The power of a grade bar "mean - k SE > 0" at a planned window, before the grade.
//   node scripts/ops/horse-grade-bar-power.mjs --bar B5 --effect 0.70 --se-per-day 0.24 --days 1 [--k 2] [--floor 0.95]
// Exit 0: the bar passes a right option at least `floor` of the time. Exit 1: it does not (lengthen the window).
// Exit 2: bad arguments. Arithmetic only; reads nothing.
import { pathToFileURL } from 'node:url';
import { barPowerStatement } from './horse-grade-bar-power-lib.mjs';

const KNOWN = new Set(['--bar', '--effect', '--se-per-day', '--days', '--k', '--floor']);

export function parseBarPowerArgs(argv) {
  const out = { bar: 'bar', k: 2, floor: 0.95 };
  for (let i = 0; i < argv.length; i += 2) {
    const a = argv[i];
    if (!KNOWN.has(a)) throw new Error(`unknown argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    const v = argv[i + 1];
    if (a === '--bar') out.bar = v;
    else {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`${a} needs a number, got ${v}`);
      out[
        {
          '--effect': 'effect',
          '--se-per-day': 'sePerDay',
          '--days': 'days',
          '--k': 'k',
          '--floor': 'floor',
        }[a]
      ] = n;
    }
  }
  for (const need of ['effect', 'sePerDay', 'days'])
    if (out[need] === undefined)
      throw new Error(`missing --${need === 'sePerDay' ? 'se-per-day' : need}`);
  return out;
}

export function runBarPower(argv, write = (s) => process.stdout.write(s)) {
  let args;
  try {
    args = parseBarPowerArgs(argv);
  } catch (e) {
    write(`horse-grade-bar-power: ${e.message}\n`);
    return 2;
  }
  let s;
  try {
    s = barPowerStatement(args);
  } catch (e) {
    write(`horse-grade-bar-power: ${e.message}\n`);
    return 2;
  }
  write(`${s.text}\n`);
  return s.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(runBarPower(process.argv.slice(2)));

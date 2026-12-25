#!/usr/bin/env node
// The read of cheap calls that keep losing: wins against the price, never the mean of the losses.
//   node scripts/ops/horse-cheap-call-read.mjs --n 17 --wins 1 --price 0.128 [--claimed 0.25] [--alpha 0.025]
// Exit 0: not shown, or only the rule's claimed win share is refuted. Exit 1: the calls win less often than their price.
// Exit 2: bad arguments. Arithmetic only; reads nothing.
import { pathToFileURL } from 'node:url';
import { cheapCallRead } from './horse-cheap-call-read-lib.mjs';

const KNOWN = {
  '--n': 'n',
  '--wins': 'wins',
  '--price': 'price',
  '--claimed': 'claimed',
  '--alpha': 'alpha',
};

export function parseCheapCallArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const a = argv[i];
    if (!(a in KNOWN)) throw new Error(`unknown argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    const n = Number(argv[i + 1]);
    if (!Number.isFinite(n)) throw new Error(`${a} needs a number, got ${argv[i + 1]}`);
    out[KNOWN[a]] = n;
  }
  for (const need of ['n', 'wins', 'price'])
    if (out[need] === undefined) throw new Error(`missing --${need}`);
  return out;
}

export function runCheapCallRead(argv, write = (s) => process.stdout.write(s)) {
  let r;
  try {
    r = cheapCallRead(parseCheapCallArgs(argv));
  } catch (e) {
    write(`horse-cheap-call-read: ${e.message}\n`);
    return 2;
  }
  write(`${r.text}\n`);
  return r.losing ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(runCheapCallRead(process.argv.slice(2)));

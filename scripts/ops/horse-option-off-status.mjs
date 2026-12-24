#!/usr/bin/env node
// scripts/ops/horse-option-off-status.mjs
// Read-only: lists the Off status of every option authority file and the booked grades whose date has passed.
// Usage: node scripts/ops/horse-option-off-status.mjs [--today YYYY-MM-DD] [--json]
// Exit 0 = no overdue booking, 10 = overdue bookings (run or rebook them), 2 = bad input. Reads files only.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OFF_STATUS_KINDS,
  overdueBookings,
  parseOffStatus,
} from './horse-option-off-status-lib.mjs';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/horse-option-authority.d');
const args = process.argv.slice(2);
let today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
let json = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') json = true;
  else if (args[i] === '--today' && /^\d{4}-\d{2}-\d{2}$/.test(args[i + 1] ?? ''))
    today = args[++i];
  else {
    console.error('Usage: horse-option-off-status.mjs [--today YYYY-MM-DD] [--json]');
    process.exit(2);
  }
}
const statuses = [];
for (const f of readdirSync(DIR).sort()) {
  if (!/^[A-Za-z0-9]+\.md$/.test(f) || f === 'README.md') continue;
  const s = parseOffStatus(readFileSync(join(DIR, f), 'utf8'));
  if (!s.error) statuses.push({ option: f.slice(0, -3), ...s });
}
const overdue = overdueBookings(statuses, today);
if (json) console.log(JSON.stringify({ today, statuses, overdue }, null, 2));
else {
  for (const kind of OFF_STATUS_KINDS)
    console.log(`${kind}: ${statuses.filter((s) => s.kind === kind).length}`);
  for (const s of overdue) console.log(`OVERDUE ${s.date} ${s.option}: ${s.reason}`);
}
process.exit(overdue.length ? 10 : 0);

#!/usr/bin/env node
// Register a planted decoy credential (2026-12-11, migration 20261211234233).
//
//   printf '%s' "$VALUE" | node scripts/ops/register-decoy-credential.mjs \
//       --label <short-name> --where '<repository and file>'
//
// The VALUE is read from stdin only (never argv, never printed) and only its
// SHA-256 is sent, to public.fn_security_decoy_register, with the service role
// from SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in the environment. Which
// values are decoys is recorded in the database and nowhere else: do not write
// labels, locations or fingerprints into any repository file.
//
// --dry-run prints the fingerprint prefix and sends nothing.
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? undefined : args[i + 1];
};
const label = opt('--label');
const where = opt('--where');
const dry = args.includes('--dry-run');
if (!label || !where) {
  console.error(
    'usage: printf %s "$VALUE" | node scripts/ops/register-decoy-credential.mjs --label <name> --where <location> [--dry-run]'
  );
  process.exit(2);
}
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const value = Buffer.concat(chunks)
  .toString('utf8')
  .replace(/\r?\n$/, '');
if (value.length < 16 || /\s/.test(value)) {
  console.error('refused: the value must be one token of at least 16 characters on stdin');
  process.exit(2);
}
const fingerprint = createHash('sha256').update(value, 'utf8').digest('hex');
if (dry) {
  console.log(`dry run: ${label} fingerprint ${fingerprint.slice(0, 8)}...`);
  process.exit(0);
}
const url = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(
  /\/$/,
  ''
);
const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
if (!url || !key) {
  console.error(
    'refused: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in the environment'
  );
  process.exit(2);
}
const res = await fetch(`${url}/rest/v1/rpc/fn_security_decoy_register`, {
  method: 'POST',
  headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ p_fingerprint: fingerprint, p_label: label, p_planted_where: where }),
});
if (!res.ok) {
  console.error(`refused by the database (HTTP ${res.status})`);
  process.exit(1);
}
console.log(
  `registered ${label} (fingerprint ${fingerprint.slice(0, 8)}..., id ${await res.json()})`
);

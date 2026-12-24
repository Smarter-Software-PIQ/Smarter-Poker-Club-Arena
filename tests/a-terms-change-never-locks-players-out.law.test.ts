/**
 * 2026-12-23: a migration moved the one terms revision the database accepts
 * forty minutes before the client that sends it was published. Until then
 * nobody could accept the terms, and so nobody new could enter Club Arena.
 * Either order fails unless the database accepts both during the change.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TERMS_REVISION } from '../src/components/legal/legalDates';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const BODY =
  /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_accept_terms_revision\([\s\S]*?\$(\w*)\$[\s\S]*?\$\1\$/i;
const REVISION = /\d{4}-\d{2}-\d{2}-[0-9a-f]{16}/g;

/** The revisions each installed version of the function names, oldest first. */
const versions = readdirSync(DIR)
  .filter((name) => /^20261(1[1-9]|2)\d+_.*\.sql$|^202[7-9]\d+_.*\.sql$/.test(name))
  .sort()
  .map((name) => readFileSync(join(DIR, name), 'utf8').match(BODY)?.[0])
  .filter((body): body is string => Boolean(body))
  .map((body) => [...new Set(body.match(REVISION) ?? [])]);

it('the database accepts the revision this client sends and the one before it', () => {
  const latest = versions.at(-1) ?? [];
  expect(latest).toContain(TERMS_REVISION);
  const before = versions.flat().filter((revision) => revision !== TERMS_REVISION);
  expect(before.length).toBeGreaterThan(0);
  expect(latest).toContain(before.sort().at(-1));
});

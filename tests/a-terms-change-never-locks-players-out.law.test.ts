/**
 * 2026-12-23: a migration moved the one terms revision the database accepts
 * forty minutes before the client that sends it was published. Until then
 * nobody could accept the terms, and so nobody new could enter Club Arena.
 * Either order fails unless the database accepts both during the change.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  coversPublishedTerms,
  TERMS_ASKED_SINCE,
  TERMS_REVISION,
} from '../src/components/legal/legalDates';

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

it('a player who accepted newer terms is let in by a client that was rolled back', () => {
  const dated = (days: number, digest = 'abcdef0123456789', from = TERMS_ASKED_SINCE) => {
    const day = new Date(`${from.slice(0, 10)}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + days);
    return `${day.toISOString().slice(0, 10)}-${digest}`;
  };
  expect(coversPublishedTerms(TERMS_REVISION)).toBe(true);
  expect(coversPublishedTerms(TERMS_ASKED_SINCE)).toBe(true);
  expect(coversPublishedTerms(dated(1))).toBe(true);
  expect(coversPublishedTerms(dated(1, undefined, TERMS_REVISION))).toBe(true);
  // Older terms, other words on the same day, and anything unreadable are asked again.
  expect(coversPublishedTerms(dated(-1))).toBe(false);
  expect(coversPublishedTerms(dated(0))).toBe(false);
  for (const unreadable of [null, undefined, '', 'old-terms', '9999-12-31', '9999-12-31-xyz'])
    expect(coversPublishedTerms(unreadable)).toBe(false);
});

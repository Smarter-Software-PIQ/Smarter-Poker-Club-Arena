/**
 * LAW: NO FUNCTION STORES A CARD ROOM'S ADDRESS FOR A CLUB (2027-01-01).
 *
 * A club's page is /hub/club-arena/clubs/<id>. /club/<id> is World Hub's page of a card room and answers
 * a club's id with "Venue Not Found". Three functions stored it, and 505 rakeback notices carried it: the
 * route check reads the app's own links, and nobody read the addresses the database writes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../supabase/migrations');
const HEAD = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+((?:"?\w+"?\.)?"?\w+"?)\s*\(/gi;

/** Every address a body builds from '/club/' and what it puts after it. */
export function clubAddresses(body: string): string[] {
  const code = body.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return [
    ...code.matchAll(
      /'(?:https:\/\/smarter\.poker)?(?:\/hub\/club-arena)?\/club\/'\s*\|\|\s*([\w.]+)/gi
    ),
    ...code.matchAll(/'[^'\n]*?(?<!creatives)\/club\/(%s|%I|%L)/gi),
  ].map(([, value]) => value.toLowerCase());
}

/** The newest body of every function, by name. */
function newestBodies(): Map<string, string> {
  const bodies = new Map<string, string>();
  for (const file of readdirSync(DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    for (const match of sql.matchAll(HEAD)) {
      const rest = sql.slice(match.index! + match[0].length);
      const quote = /\bAS\s+(\$\w*\$)/i.exec(rest);
      if (!quote) continue;
      const from = quote.index + quote[0].length;
      bodies.set(
        match[1]
          .toLowerCase()
          .replace(/"/g, '')
          .replace(/^public\./, ''),
        rest.slice(from, rest.indexOf(quote[1], from))
      );
    }
  }
  return bodies;
}

describe('the address of a club', () => {
  it('is never built as a card room page, except where a page of World Hub is meant', () => {
    const found = [...newestBodies()].flatMap(([name, body]) =>
      clubAddresses(body).map((value) => `${name}: ${value}`)
    );
    expect(found.sort()).toEqual([
      // page_type and page_id: a notice about a page of World Hub.
      'fn_notification_action_url: v_pageid',
      // The address the notice trigger reads in order to replace it.
      ...Array(4).fill('fn_notification_fill_action_url: v_club'),
      // It pays the weekly rakeback and was left alone; the trigger above corrects what it stores.
      'smarter_private.weekly_payout_finalize: x.club_id',
    ]);
  });

  it('sees every way one is written, and no picture folder', () => {
    expect(clubAddresses("link := '/club/' || NEW.club_id;")).toEqual(['new.club_id']);
    expect(clubAddresses("'/hub/club-arena/club/'||r.club_id::text")).toEqual(['r.club_id']);
    expect(clubAddresses("format('/hub/club-arena/club/%s', c.id)")).toEqual(['%s']);
    expect(clubAddresses("-- '/club/' || v_club")).toEqual([]);
    expect(clubAddresses("'/hub/club-arena/clubs/' || v_club")).toEqual([]);
    expect(clubAddresses("like ('/ad-creatives/club/' || p_club_id::text || '/%')")).toEqual([]);
  });

  it('the trigger that corrects the payout stays ahead of the push', () => {
    const fill = newestBodies().get('fn_notification_fill_action_url')!;
    expect(fill).toContain("NEW.link := '/hub/club-arena/clubs/' || v_club;");
    expect(fill).toContain("NEW.action_url := '/hub/club-arena/clubs/' || v_club;");
  });
});

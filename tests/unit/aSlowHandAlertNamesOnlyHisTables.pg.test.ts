import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  HIS_CLUB,
  OTHER_CLUB,
  migration,
  startOwnerAlertRoute,
  type OwnerAlertRoute,
} from '../helpers/ownerAlertRoute';

/**
 * A SLOW HAND ALERT NAMES ONLY HIS OWN TABLES, on real isolated PostgreSQL
 * (owner, Dan, 2026-12-30: "do not give me random notification's from random
 * clubs I am not a part of"). The delay itself still reaches him.
 */
const HIS = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
let db: OwnerAlertRoute;
let seq = 0;
beforeAll(() => {
  db = startOwnerAlertRoute('owner-slow-hand');
  db.sql(migration('20261231162055_'));
  db.sql(`INSERT INTO public.tables (id, name, club_id, status) VALUES
    ('${HIS}', 'NLH 1/2 Classic', '${HIS_CLUB}', 'running'),
    ('${OTHER}', 'POW 0.25/0.50 Game', '${OTHER_CLUB}', 'running');`);
}, 60_000);
afterAll(() => db?.stop());

const slow = (table: string, name: string, tail = ' Slowest phase: Fold (3001 ms).') => {
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL,
            window_started_at = NULL, pages_in_window = 0, held_since_page = 0;`);
  const before = Number(db.one('SELECT count(*) FROM public.social_messages'));
  const payload = {
    original_event: {
      context: {
        kind: 'cash',
        shape: 'fold',
        table_id: table,
        sustained_minutes: 15,
        unintended_p95_ms: 900,
        budget_ms: 250,
        attribution: `Over budget in 15 min: 40 hands. Top table: ${name}.${tail}`,
      },
    },
  };
  db.one(
    `SELECT public.fn_record_operational_alert('financial-alerts-backfill', 'slow-${++seq}', 'fn_ca_hand_gap_watch', 'firing', 'critical', $j$${JSON.stringify(payload)}$j$)`
  );
  expect(Number(db.one('SELECT count(*) FROM public.social_messages'))).toBe(before + 1);
  return (
    db.one('SELECT content FROM public.social_messages ORDER BY id DESC LIMIT 1') +
    db.one(
      'SELECT message || data::text FROM public.notifications ORDER BY created_at DESC LIMIT 1'
    )
  );
};

it('BEFORE: the slowest table of another club was named and linked', () => {
  const said = slow(OTHER, 'POW 0.25/0.50 Game');
  expect(said).toContain('POW 0.25/0.50 Game');
  expect(said).toContain(OTHER);
});

it('still says the delay, without the other club, its table or its link', () => {
  db.sql(migration('20261231171138_'));
  for (const tail of [' Slowest phase: Fold (3001 ms).', '']) {
    const said = slow(OTHER, 'POW 0.25/0.50 Game', tail);
    expect(said).toContain('Cash Fold hands have been delayed for 15 minutes');
    expect(said).toContain('Over budget in 15 min: 40 hands.');
    if (tail) expect(said).toContain('Slowest phase: Fold (3001 ms).');
    expect(said).not.toContain('POW');
    expect(said).not.toContain('Top table');
    expect(said).not.toContain(OTHER);
    expect(said).not.toContain(OTHER.slice(0, 8) + ']');
  }
});

it('names and links a table of his as before', () => {
  const said = slow(HIS, 'NLH 1/2 Classic');
  expect(said).toContain('Top table: NLH 1/2 Classic.');
  expect(said).toContain('/hub/club-arena/table/' + HIS);
});

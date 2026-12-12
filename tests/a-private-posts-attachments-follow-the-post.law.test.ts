/**
 * ===========================================================================
 *  LAW: A POST'S MEDIA, COMMENTS, LIKES AND STORY VIEWS ARE ONLY AS VISIBLE
 *       AS THE POST
 * ===========================================================================
 *
 * WHAT WAS WRONG (2026-12-11, security attack-copy scan). social_posts hides a
 * post from anyone its audience excludes, but social_media, social_post_comments,
 * social_likes and social_story_views each had a SELECT policy of plain `true`
 * for every role. On a local copy of production's schema a signed-out caller
 * and an unrelated player read the attachment path of another player's only_me
 * post, which social_posts itself refused them.
 *
 * THE FIX (20261211235439): a row that belongs to a post is visible when the
 * caller can see the post (an EXISTS that runs under the caller's own RLS on
 * social_posts), or when it is the caller's own row; unposted media only to its
 * uploader; story views only to the viewer and the story's author; check-ins
 * (venue_checkins) only to their owner and accepted friends. Proved on a
 * real PostgreSQL with production's fn_can_view_post by
 * tests/sql/post-owned-social-rows-2026-12-11/run.sh (11 cases fail before).
 *
 * HOW IT IS PINNED: the migration drops the four plain-true read policies and
 * adds the post-following ones, and NO LATER migration may give any of these
 * four tables a read policy of plain `true` again.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const OURS = '20261211235439_a_private_post_s_media_comments_likes_and_story_views_follow.sql';
const TABLES = [
  'social_media',
  'social_post_comments',
  'social_likes',
  'social_story_views',
  'venue_checkins',
];
const code = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const sql = code(readFileSync(resolve(DIR, OURS), 'utf8'));

describe('post-owned social rows follow the post', () => {
  it('is one transaction with short lock and statement budgets', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
  });

  it('drops every plain-true read policy it replaces', () => {
    expect(sql).toMatch(/DROP POLICY IF EXISTS "Public read access" ON public\.social_media;/);
    expect(sql).toMatch(
      /DROP POLICY IF EXISTS social_post_comments_select ON public\.social_post_comments;/
    );
    expect(sql).toMatch(/DROP POLICY IF EXISTS "Public read access" ON public\.social_likes;/);
    expect(sql).toMatch(
      /DROP POLICY IF EXISTS "Users can see views" ON public\.social_story_views;/
    );
  });

  it('asks social_posts itself whether the post is visible', () => {
    for (const t of ['social_media', 'social_post_comments', 'social_likes']) {
      const at = sql.indexOf(`ON public.${t}\n  FOR SELECT`);
      expect(at, t).toBeGreaterThan(0);
      const policy = sql.slice(at, sql.indexOf(');', at));
      expect(policy).toMatch(
        new RegExp(
          `EXISTS \\(SELECT 1 FROM public\\.social_posts p WHERE p\\.id = ${t}\\.post_id\\)`
        )
      );
      expect(policy).not.toMatch(/USING \(true\)/i);
    }
    const views = sql.slice(sql.indexOf('ON public.social_story_views\n  FOR SELECT'));
    expect(views).toMatch(/viewer_id = \(SELECT auth\.uid\(\)\)/);
    expect(views).toMatch(/s\.author_id = \(SELECT auth\.uid\(\)\)/);
  });

  it('keeps check-ins to the owner and accepted friends', () => {
    expect(sql).toMatch(/DROP POLICY IF EXISTS venue_checkins_select ON public\.venue_checkins;/);
    const at = sql.indexOf('ON public.venue_checkins\n  FOR SELECT TO authenticated');
    expect(at).toBeGreaterThan(0);
    const policy = sql.slice(at, sql.indexOf(');\n', at));
    expect(policy).toMatch(/user_id = \(SELECT auth\.uid\(\)\)/);
    expect(policy).toMatch(/f\.status = 'accepted'/);
  });

  it('no later migration gives these tables a plain-true read policy again', () => {
    const later = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > OURS);
    for (const f of later) {
      const body = code(readFileSync(resolve(DIR, f), 'utf8'));
      for (const t of TABLES) {
        const re = new RegExp(
          `CREATE\\s+POLICY[^;]*ON\\s+(?:public\\.)?${t}\\b[^;]*USING\\s*\\(\\s*true\\s*\\)`,
          'i'
        );
        expect(re.test(body), `${f} reopens ${t}`).toBe(false);
      }
    }
  });

  it('has its native proof beside it', () => {
    expect(
      existsSync(resolve(process.cwd(), 'tests/sql/post-owned-social-rows-2026-12-11/run.sh'))
    ).toBe(true);
  });
});

/**
 * WRITE ONE NOTE ON A RESERVED FIXTURE PLAYER (2026-12-30).
 *
 * Player listings and the member page show only listed players
 * (`fn_ca_listed_player`, migration 20261230174418), and a certification
 * identity is never one. A spec that opened the fixture's member page to use
 * its nickname field therefore got `identity.user_id: null`, correctly, on
 * every run after that migration (post-deploy runs 52821736199, 52829738967).
 *
 * The write itself is not a listing. `ca_club_member_notes_update` decides by
 * the signed-in staff member's authority over the club and audits the actor,
 * so this sends that same call with the page's own session. It adds no
 * authority: an account that may not edit notes is refused here too.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test';

export type MemberApiSession = { origin: string; headers: Record<string, string> };

/** The page's own REST session, read from a request it makes. Never logged. */
export async function observeMemberApiSession(page: Page): Promise<MemberApiSession> {
  const request = await page.waitForRequest(
    (candidate) => {
      const url = new URL(candidate.url());
      return (
        url.hostname.endsWith('.supabase.co') &&
        url.pathname.startsWith('/rest/v1/') &&
        candidate.serviceWorker() === null &&
        /^Bearer [^.]+\.[^.]+\.[^.]+$/.test(candidate.headers().authorization || '')
      );
    },
    { timeout: 45_000 }
  );
  const { authorization, apikey } = request.headers();
  return { origin: new URL(request.url()).origin, headers: { authorization, apikey } };
}

export async function saveReservedMemberNickname(
  request: APIRequestContext,
  session: MemberApiSession,
  clubId: string,
  userId: string,
  nickname: string
): Promise<void> {
  const response = await request.post(`${session.origin}/rest/v1/rpc/ca_club_member_notes_update`, {
    headers: session.headers,
    data: {
      p_club_id: clubId,
      p_target_user_id: userId,
      p_nickname: nickname,
      p_remark: '',
      p_request_id: crypto.randomUUID(),
    },
    timeout: 30_000,
  });
  expect(response.status(), 'The reserved note update must be authorized').toBe(200);
  const result = await response.json();
  expect(result.success).toBe(true);
  expect(result.replayed).toBe(false);
  expect(result.nickname === (nickname || null)).toBe(true);
}

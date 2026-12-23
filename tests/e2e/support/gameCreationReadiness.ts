import type { Page, Request, Response } from '@playwright/test';

/** Observe the route's own authorization request; never issue a second RPC. */
export function matchesGameCreationRead(request: Request, clubId: string): boolean {
  try {
    return (
      new URL(request.url()).pathname === '/rest/v1/rpc/fn_game_creation_access' &&
      request.method() === 'POST' &&
      request.postDataJSON()?.p_club_id === clubId
    );
  } catch {
    return false;
  }
}

/** DOMContentLoaded precedes the asynchronous GameCreationGuard decision. */
export async function waitForGameCreationAuthority(
  page: Pick<Page, 'waitForEvent'>,
  clubId: string,
  timeout: number
): Promise<Response> {
  // GameCreationGuard aborts its previous read on a route change. Chromium
  // can emit response headers before that abort, with no readable body.
  // Observe the first completed transfer, including HTTP errors, and keep
  // the original deadline even when no replacement request arrives.
  const request = await page.waitForEvent('requestfinished', {
    predicate: (candidate) => matchesGameCreationRead(candidate, clubId),
    timeout,
  });
  const response = await request.response();
  if (!response) throw new Error('Game creation permission completed without a response');
  if (!response.ok()) {
    throw new Error(`Game creation permission read failed: HTTP ${response.status()}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('Game creation permission returned invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Game creation permission returned malformed data');
  }
  const value = body as Record<string, unknown>;
  if (value.allowed === false && typeof value.reason === 'string') {
    throw new Error(`Game creation permission denied: ${value.reason}`);
  }
  if (value.allowed !== true || value.reason !== 'ok' || value.union_id !== null) {
    throw new Error('Game creation permission did not confirm the standalone club route');
  }
  return response;
}

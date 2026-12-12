/**
 * A REFUSED STAFF DOOR ASKS FOR THE CODE, THEN TRIES EXACTLY ONCE MORE
 * (2026-12-11).
 *
 * src/lib/supabase.ts sends every refused RPC (4xx) here. When the body is
 * the guard's P0428 SECOND_FACTOR_REQUIRED, the person is asked for their
 * authenticator code (or offered enrolment when they have no factor yet).
 * Only after a code verifies, and the session is aal2, is the same request
 * sent again, once, with the aal2 token. A cancelled prompt, a wrong code
 * the person gives up on, or any other refusal returns the original response
 * untouched, so every screen's existing error handling still runs.
 *
 * Retrying is safe because the guard is the first statement of each door:
 * a P0428 refusal rolled back before any chip, role or term moved, and the
 * resent body (idempotency keys included) is byte-for-byte the same.
 *
 * Several doors refused at once share ONE prompt.
 */
import { isSecondFactorRefusalBody } from './totp';

/** Resolves to the aal2 access token, or null when the person did not finish. */
export type AskForSecondFactor = () => Promise<string | null>;

/**
 * The dialog is registered by src/main.tsx as a lazy import, not imported
 * here: this module is reachable from src/lib/supabase.ts, and the dialog
 * pulls in React components and console CSS that must never ride (or break)
 * the Supabase client's own bundle (tests/auth-fetch-deadline.test.ts builds
 * it). With no dialog registered (a test, a worker) nobody is asked and the
 * refusal stands.
 */
export const ASK_SLOT = '__caAskSecondFactor';

const defaultAsk: AskForSecondFactor = async () => {
  const registered = (globalThis as Record<string, unknown>)[ASK_SLOT];
  return typeof registered === 'function' ? (registered as AskForSecondFactor)() : null;
};

let ask: AskForSecondFactor = defaultAsk;
let inFlight: Promise<string | null> | null = null;

/** Test seam only. */
export function _setAskForTests(next: AskForSecondFactor | null): void {
  ask = next || defaultAsk;
  inFlight = null;
}

function askOnce(): Promise<string | null> {
  if (!inFlight) {
    inFlight = ask()
      .catch(() => null)
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

export async function isSecondFactorRefusal(resp: Response): Promise<boolean> {
  if (resp.status < 400 || resp.status >= 500) return false;
  try {
    return isSecondFactorRefusalBody(await resp.clone().json());
  } catch {
    return false;
  }
}

type Send = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * `resend` must be the transport WITHOUT this step: a second refusal comes
 * straight back to the caller and never opens a second prompt.
 */
export async function stepUpWhenAsked(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  refused: Response,
  resend: Send
): Promise<Response> {
  if (!(await isSecondFactorRefusal(refused))) return refused;
  const token = await askOnce();
  if (!token || init?.signal?.aborted || (input instanceof Request && input.signal?.aborted)) {
    return refused;
  }
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  headers.set('Authorization', `Bearer ${token}`);
  return resend(input, { ...init, headers });
}

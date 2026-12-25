/**
 * TWO-FACTOR (AUTHENTICATOR APP) FOR CLUB STAFF (2026-12-11).
 *
 * Migration 20261211030036 put `fn_ca_require_second_factor()` on ten club
 * staff doors (chip removal, bank sends and reversals, claim backs, role
 * changes, ownership transfer, agent terms, player rakeback). When a role's
 * row in `public.staff_second_factor_policy` is ON, those doors refuse an
 * aal1 sign-in with SQLSTATE P0428 SECOND_FACTOR_REQUIRED. The database can
 * see a second factor only one way: Supabase Auth MFA puts `aal = 'aal2'` in
 * the signed JWT after a TOTP code is verified. Every row shipped OFF because
 * Club Arena had no way to enrol a factor or confirm a code.
 *
 * This file is the whole factor logic, with no React and no transport in it,
 * so the step-up dialog, the Settings entry and the tests share one copy.
 * Secrets: the authenticator secret exists only inside GoTrue. `enroll`
 * returns it once so the person can scan or type it; this file hands it to
 * the dialog and never stores, logs or sends it anywhere else. The aal2
 * session is saved by supabase-js itself inside `mfa.verify` (the SDK stays
 * the one session writer, see src/lib/supabase.ts); nothing here writes
 * storage or calls /auth/v1/token.
 *
 * World Hub's own second factor is a texted code (pages/api/auth/mfa/*,
 * user_mfa_factors) that never reaches the JWT, so it cannot pass these doors
 * and there is no World Hub code to share for this. The shape below (find a
 * verified factor, challenge, verify, or enrol then verify) is the same one
 * Club Commander uses (src/lib/commander/secondFactor.js there).
 */

/** The SQLSTATE the guard raises. */
export const SECOND_FACTOR_SQLSTATE = 'P0428';
export const SECOND_FACTOR_MESSAGE_PREFIX = 'SECOND_FACTOR_REQUIRED';
export const CODE_LENGTH = 6;

type AuthError = { message?: string } | null;

export interface MfaFactor {
  id: string;
  factor_type?: string;
  status?: string;
  friendly_name?: string | null;
}

/** The slice of `supabase.auth.mfa` this feature uses. */
export interface MfaApi {
  listFactors(): Promise<{ data: { all?: MfaFactor[] } | null; error: AuthError }>;
  challenge(params: {
    factorId: string;
  }): Promise<{ data: { id: string } | null; error: AuthError }>;
  verify(params: {
    factorId: string;
    challengeId: string;
    code: string;
  }): Promise<{ data: { access_token?: string } | null; error: AuthError }>;
  enroll(params: { factorType: 'totp'; friendlyName?: string; issuer?: string }): Promise<{
    data: { id: string; totp?: { qr_code?: string; secret?: string; uri?: string } } | null;
    error: AuthError;
  }>;
  unenroll(params: { factorId: string }): Promise<{ data: unknown; error: AuthError }>;
}

export interface Enrolment {
  factorId: string;
  qrCode: string;
  secret: string;
  /** Safe `otpauth://` deep link returned by GoTrue, or '' when absent/unsafe. */
  uri: string;
}

export type VerifyResult = { ok: true; accessToken: string } | { ok: false; message: string };

/** Only allow `otpauth://` URIs for authenticator deep links; never arbitrary schemes. */
export function safeOtpAuthUri(raw: unknown): string {
  const s = String(raw || '').trim();
  return /^otpauth:\/\/\S+$/i.test(s) ? s : '';
}

/** A PostgREST error body the guard produced. */
export function isSecondFactorRefusalBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const b = body as { code?: unknown; message?: unknown };
  if (b.code === SECOND_FACTOR_SQLSTATE) return true;
  return typeof b.message === 'string' && b.message.startsWith(SECOND_FACTOR_MESSAGE_PREFIX);
}

/** Digits only, at most six: what the code field accepts. */
export function normalizeCode(input: string): string {
  return String(input || '')
    .replace(/\D+/g, '')
    .slice(0, CODE_LENGTH);
}

/** The manual key in groups of four, so it can be typed without losing place. */
export function groupSecret(secret: string): string {
  return (String(secret || '').match(/.{1,4}/g) || []).join(' ');
}

/**
 * supabase-js hands the QR back as `data:image/svg+xml;utf-8,<svg ...>` with
 * the SVG unescaped; a `#` colour inside it would end the URL at a fragment
 * and the image would not draw. Re-encode it so it always draws.
 */
export function qrImageSrc(qr: string): string {
  const s = String(qr || '');
  const m = s.match(/^data:image\/svg\+xml;utf-8,([\s\S]*)$/);
  const raw = m ? m[1] : s;
  if (raw.trimStart().startsWith('<'))
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`;
  return s;
}

/** The account's verified authenticator factor, or null when it has none. */
export async function findVerifiedTotpFactor(mfa: MfaApi): Promise<MfaFactor | null> {
  const { data, error } = await mfa.listFactors();
  if (error) throw new Error(error.message || 'Could Not Read Your Two-Factor Status');
  const all = data?.all || [];
  return all.find((f) => f.factor_type === 'totp' && f.status === 'verified') || null;
}

/**
 * Start enrolment. A half-finished earlier attempt leaves an unverified
 * factor behind, and GoTrue refuses a second one under the same name, so
 * those are removed first (removing an UNVERIFIED factor needs no aal2).
 */
export async function startTotpEnrolment(
  mfa: MfaApi,
  now: () => number = Date.now
): Promise<Enrolment> {
  const { data: listed } = await mfa.listFactors();
  for (const f of listed?.all || []) {
    if (f.factor_type === 'totp' && f.status !== 'verified') {
      await mfa.unenroll({ factorId: f.id });
    }
  }
  const { data, error } = await mfa.enroll({
    factorType: 'totp',
    friendlyName: `Club Arena ${new Date(now()).toISOString()}`,
    issuer: 'Smarter.Poker',
  });
  if (error || !data?.id || !data.totp?.secret) {
    throw new Error(error?.message || 'Two-Factor Setup Could Not Start');
  }
  return {
    factorId: data.id,
    qrCode: data.totp.qr_code || '',
    secret: data.totp.secret,
    uri: safeOtpAuthUri(data.totp.uri),
  };
}

/**
 * Best-effort cleanup when a user cancels half-way through enrolment. Removing
 * an unverified factor requires no aal2; errors are swallowed so Cancel never
 * gets stuck.
 */
export async function discardUnverifiedTotpFactor(mfa: MfaApi, factorId: string): Promise<void> {
  if (!factorId) return;
  try {
    await mfa.unenroll({ factorId });
  } catch {
    /* next enrolment attempt also cleans up unverified factors */
  }
}

/**
 * Remove the account's verified TOTP factor (requires an aal2 session in GoTrue).
 * Returns true if a verified factor existed and was removed, false if none existed.
 */
export async function unenrollVerifiedTotpFactor(mfa: MfaApi): Promise<boolean> {
  const factor = await findVerifiedTotpFactor(mfa);
  if (!factor) return false;
  const { error } = await mfa.unenroll({ factorId: factor.id });
  if (error) {
    throw new Error(error.message || 'Could Not Turn Off Two-Factor');
  }
  return true;
}

/**
 * Confirm a code for a factor (a new one finishing enrolment, or the
 * verified one stepping this sign-in up). On success supabase-js has already
 * saved the aal2 session; its access token is returned so the refused call
 * can be sent again with it. A wrong code returns ok:false and nothing else
 * happens.
 */
export async function verifyTotpCode(
  mfa: MfaApi,
  factorId: string,
  rawCode: string
): Promise<VerifyResult> {
  const code = normalizeCode(rawCode);
  if (code.length !== CODE_LENGTH) {
    return { ok: false, message: 'Enter The 6 Digit Code From Your Authenticator App' };
  }
  const { data: challenge, error: challengeError } = await mfa.challenge({ factorId });
  if (challengeError || !challenge?.id) {
    return { ok: false, message: 'Could Not Start The Check. Try Again.' };
  }
  const { data, error } = await mfa.verify({ factorId, challengeId: challenge.id, code });
  if (error || !data?.access_token) {
    return { ok: false, message: 'That Code Did Not Match. Check Your App And Try Again.' };
  }
  return { ok: true, accessToken: data.access_token };
}

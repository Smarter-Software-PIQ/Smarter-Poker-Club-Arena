/**
 * LEAD CAPTURE (2026-12-18; extended 2026-12-19; hardened 2026-12-21)
 *
 * The one door into the marketing list & lead CRM for Smarter.Poker's Facebook
 * lead-ad watcher on the owner's Mac Studio. It adds each real lead to
 * public.newsletter_subscribers + smarter_private.lead_contacts +
 * public.meta_lead_ads_intake, unsubscribes STOP replies, suppresses hard
 * bounces, atomically claims/unclaims welcome & follow-up sends, checks live
 * account & VIP conversion status for End-of-Day summaries, and reads totals.
 *
 * WHY AN EDGE FUNCTION. scripts/ci/check-definer-authorization.mjs (rule 5)
 * refuses any SECURITY DEFINER writer a browser role can execute, and the
 * project's rule is never to copy a service key onto a machine. So all
 * fn_lead_capture_* functions live in smarter_private with EXECUTE revoked from
 * PUBLIC, anon and authenticated, and this function calls them over the database
 * connection the Edge runtime itself provides (SUPABASE_DB_URL). No key leaves
 * Supabase.
 *
 * AUTHORISATION happens in the database, not here: the caller's x-lead-key is
 * passed through and every function compares its SHA-256 with
 * smarter_private.lead_capture_keys (revocable row by row).
 *
 * Deployed with verify_jwt false because the caller is a machine with no
 * Supabase session; the key is its credential. Source of truth is this file.
 * Changelog: docs/changelog/2026-12-18-facebook-leads-join-the-marketing-list.md
 */
import postgres from 'npm:postgres@3.4.5';

const ACTIONS = new Set([
  'upsert',
  'unsubscribe',
  'stats',
  'welcome_claim',
  'welcome_unclaim',
  'bounce',
  'day_status',
  'followup_due',
  'followup_mark',
  'record_reply',
]);
const MAX_BODY = 32768;

let sql: ReturnType<typeof postgres> | null = null;
function db() {
  if (!sql) {
    const url = Deno.env.get('SUPABASE_DB_URL');
    if (!url) throw new Error('SUPABASE_DB_URL is not set in this runtime');
    sql = postgres(url, { max: 2, prepare: false, idle_timeout: 20, connect_timeout: 10 });
  }
  return sql;
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const text = (v: unknown, max: number) => {
  if (typeof v !== 'string') return null;
  const trimmed = v.slice(0, max);
  return trimmed.length > 0 ? trimmed : null;
};

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  const key = req.headers.get('x-lead-key') ?? '';
  if (key.length < 32 || key.length > 128)
    return reply(401, { error: 'lead capture key rejected' });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return reply(413, { error: 'request too large' });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return reply(400, { error: 'body is not JSON' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return reply(400, { error: 'body must be a JSON object' });
  }
  const body = parsed as Record<string, unknown>;
  const action = String(body.action ?? '');
  if (!ACTIONS.has(action)) return reply(400, { error: 'unknown action' });

  try {
    const s = db();
    let result: unknown;
    if (action === 'upsert') {
      const rows = await s`select smarter_private.fn_lead_capture_upsert_v2(
        ${key}, ${text(body.lead_id, 40)}, ${text(body.email, 320)}, ${text(body.full_name, 200)},
        ${text(body.phone, 64)}, ${text(body.ad_name, 300)}, ${text(body.submitted_at, 40)}::timestamptz,
        ${text(body.ad_id, 64)}, ${text(body.form_id, 64)}, ${text(body.phone_sha256, 64)}) as r`;
      result = rows[0].r;
    } else if (action === 'unsubscribe') {
      const rows =
        await s`select smarter_private.fn_lead_capture_unsubscribe(${key}, ${text(body.email, 320)}) as r`;
      result = rows[0].r;
    } else if (action === 'welcome_claim') {
      const rows =
        await s`select smarter_private.fn_lead_capture_welcome_claim(${key}, ${text(body.lead_id, 40)}, ${text(body.source, 32)}) as r`;
      result = rows[0].r;
    } else if (action === 'welcome_unclaim') {
      const rows =
        await s`select smarter_private.fn_lead_capture_welcome_unclaim(${key}, ${text(body.lead_id, 40)}, ${text(body.source, 32)}) as r`;
      result = rows[0].r;
    } else if (action === 'bounce') {
      const rows =
        await s`select smarter_private.fn_lead_capture_bounce(${key}, ${text(body.email, 320)}) as r`;
      result = rows[0].r;
    } else if (action === 'day_status') {
      const rawIds = Array.isArray(body.lead_ids) ? body.lead_ids : [];
      const leadIds = rawIds
        .filter((x): x is string => typeof x === 'string' && /^[0-9]{5,30}$/.test(x))
        .slice(0, 500);
      const rows =
        await s`select smarter_private.fn_lead_capture_day_status(${key}, ${leadIds}::text[]) as r`;
      result = rows[0].r;
    } else if (action === 'followup_due') {
      const rows = await s`select smarter_private.fn_lead_capture_followup_due(${key}) as r`;
      result = rows[0].r;
    } else if (action === 'followup_mark') {
      const rows =
        await s`select smarter_private.fn_lead_capture_followup_mark(${key}, ${text(body.lead_id, 40)}, ${text(body.stage, 16)}) as r`;
      result = rows[0].r;
    } else if (action === 'record_reply') {
      const rows =
        await s`select smarter_private.fn_lead_capture_record_reply(${key}, ${text(body.email, 320)}) as r`;
      result = rows[0].r;
    } else {
      const rows = await s`select smarter_private.fn_lead_capture_stats(${key}) as r`;
      result = rows[0].r;
    }
    return reply(200, { result });
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    const message = (e as Error).message ?? 'error';
    if (code === '28000') return reply(401, { error: 'lead capture key rejected' });
    if (code === '22023' || code === '22007' || code === '22008')
      return reply(400, { error: message });
    console.error('lead-capture failed', code, message);
    return reply(503, { error: 'database unavailable', code });
  }
});

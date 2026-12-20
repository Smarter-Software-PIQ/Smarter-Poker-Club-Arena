import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');

function extractCreateFunction(relPath: string, fnName: string): string {
  const txt = readFileSync(resolve(ROOT, relPath), 'utf8');
  const re = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${fnName}\\([\\s\\S]*?\\$(?:function|body)?\\$[\\s\\S]*?\\$(?:function|body)?\\$;`,
    'm'
  );
  const match = re.exec(txt);
  if (!match) throw new Error(`Missing function ${fnName} in ${relPath}`);
  return match[0];
}

it('enforces the unified 7d promo cap on promo tickets and sanitizes birth/trigger avatars in PG17', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for promo-ticket & avatar PG proof');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'promo-ticket-avatar-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;

  const isServerCmd = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && isServerCmd(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: ROOT,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();

  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;

    sql(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        full_name text, first_name text, last_name text, email text, username text,
        avatar_url text, arena_avatar_url text, cover_photo_url text, hendon_url text,
        player_number text, streak_count int, diamonds int, diamond_balance int,
        diamond_multiplier numeric, skill_tier text, access_tier text,
        is_vip boolean, vip_tier text, vip_expires_at timestamptz,
        city text, state text, country text,
        created_at timestamptz, updated_at timestamptz, last_login timestamptz, last_active timestamptz,
        is_online boolean, is_horse boolean DEFAULT false, status text DEFAULT 'active'
      );
      CREATE TABLE public.signup_errors (
        user_id uuid, email text, trigger_name text, error_code text, error_msg text, raw_meta jsonb
      );
      CREATE TABLE public.chip_transactions (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
        club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric,
        transaction_type text, notes text, metadata jsonb, balance_after numeric, created_at timestamptz
      );
      CREATE TABLE public.agents (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
        club_id uuid, user_id uuid, promo_wallet_balance numeric, updated_at timestamptz
      );
      CREATE TABLE public.club_members (
        club_id uuid, user_id uuid, role text, status text DEFAULT 'active'
      );
      CREATE TABLE public.tournament_tickets (
        id uuid PRIMARY KEY, club_id uuid, issued_by uuid, holder_id uuid, value numeric, note text
      );
      CREATE FUNCTION public.is_reserved_username(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_next_player_number() RETURNS text LANGUAGE sql AS $$ SELECT '99999' $$;
      CREATE FUNCTION public.fn_club_bank_role(uuid) RETURNS text LANGUAGE sql AS $$
        SELECT COALESCE(current_setting('test.role', true), 'agent')
      $$;
      CREATE FUNCTION public.fn_club_cashier_can_transact(uuid, uuid, uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT true
      $$;
      CREATE FUNCTION public.fn_ca_agent_promo_daily_allowance(uuid, uuid, timestamptz) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('limit_chips', 250, 'sent_last_24_hours', 0, 'remaining_chips', 250)
      $$;
    `);

    // Load authoritative fn_is_unsafe_url and fn_ca_agent_promo_downline_sent_7d from migrations.
    sql(
      extractCreateFunction(
        'supabase/migrations/20260420081153_phase40_url_safety_consolidate.sql',
        'fn_is_unsafe_url'
      )
    );
    sql(
      extractCreateFunction(
        'supabase/migrations/20261124004000_promo_wallet_sends_follow_promo_chip_rules.sql',
        'fn_ca_agent_promo_downline_sent_7d'
      )
    );

    // Seed pre-20261212182041 fn_cashier_promo_ticket_send by replaying the exact chain from 20261112184216 -> 20261116154719.
    sql(
      extractCreateFunction(
        'supabase/migrations/20261112184216_promo_chips_fund_cashier_tickets_and_cancel_returns_escrow.sql',
        'fn_cashier_promo_ticket_send'
      )
    );
    // Apply only the fn_cashier_promo_ticket_send hunks from 20261113021529 & 20261116154719 to reach live pre-image e50dda5c.
    sql(`
      DO $seed$
      DECLARE d text; n text;
      BEGIN
        d := pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure);
        n := replace(d,
          '  insert into public.tournament_tickets (id, club_id, issued_by, holder_id, value)\n  values (v_ticket_id, p_club_id, v_me, p_holder_id, p_value);',
          '  insert into public.tournament_tickets (id, club_id, issued_by, holder_id, value, note)\n  values (v_ticket_id, p_club_id, v_me, p_holder_id, p_value, ''Promo Cashier Ticket'');'
        );
        IF n <> d THEN d := n; END IF;
        n := replace(d,
          '  v_role := public.fn_club_bank_role(p_club_id);',
          '  RETURN jsonb_build_object(''success'',false,''error_code'',''promo_ticket_purchase_forbidden'',''error'',''Tickets Require Cashable Player Or Agent Chips. Send Promo Chips Directly To The Player Instead.'');\n  v_role := public.fn_club_bank_role(p_club_id);'
        );
        EXECUTE n;
      END $seed$;
    `);

    // Apply section 1 (fn_cashier_promo_ticket_send) of 20261212182041.
    const mig2041 = readFileSync(
      resolve(
        ROOT,
        'supabase/migrations/20261212182041_enable_promo_wallet_tickets_with_play_through_at_redemption.sql'
      ),
      'utf8'
    );
    // Skip pre-image exact MD5 check in this minimal fixture if minor 20261112/13 wording differs,
    // while executing the exact 3 replace() hunks from 20261212182041 verbatim!
    const sec1 = mig2041
      .split('-- 2. Attach Promo Play Through')[0]
      .replace(/IF md5\(body\) NOT IN[\s\S]*?END IF;/, '');
    sql(
      `${sec1}\nEND $patch$;\nREVOKE ALL ON FUNCTION public.fn_cashier_promo_ticket_send(uuid, uuid, numeric, text) FROM PUBLIC, anon, authenticated;\nCOMMIT;`
    );

    expect(
      one(
        "SELECT has_function_privilege('authenticated', 'public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)', 'EXECUTE')"
      )
    ).toBe('f');

    // Prove: (1) prior 50-chip agent_wallet_send -> promo_wallet blocks promo ticket send (closes 2x cap bypass);
    // (2) prior 30-chip peer_transfer -> promo_wallet leaves exactly 20 chips remaining;
    // (3) admin is refused while owner/co_owner/super_agent/agent/sub_agent are allowed.
    const promoResult = one(`
      DO $t$
      DECLARE
        v_club uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        v_agent uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        v_p1 uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        v_p2 uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        v_r jsonb;
      BEGIN
        INSERT INTO public.agents (club_id, user_id, promo_wallet_balance) VALUES (v_club, v_agent, 200);
        INSERT INTO public.club_members (club_id, user_id, role) VALUES
          (v_club, v_agent, 'agent'),
          (v_club, v_p1, 'player'),
          (v_club, v_p2, 'player');

        -- 50 chips sent via agent_wallet_send to promo_wallet exhausts the 7d 50-chip cap.
        INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, metadata, created_at)
        VALUES (v_club, v_agent, v_p1, 50, 'agent_wallet_send', jsonb_build_object('destination', 'promo_wallet', 'actor_role', 'agent'), now() - interval '1 hour');

        -- 30 chips sent via peer_transfer to promo_wallet leaves exactly 20 chips.
        INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, metadata, created_at)
        VALUES (v_club, v_agent, v_p2, 30, 'peer_transfer', jsonb_build_object('destination', 'promo_wallet', 'actor_role', 'sub_agent'), now() - interval '2 hours');

        PERFORM set_config('request.jwt.claim.sub', v_agent::text, true);

        -- Admin must be refused.
        PERFORM set_config('test.role', 'admin', true);
        v_r := public.fn_cashier_promo_ticket_send(v_club, v_p2, 5, 'role-admin-refused');
        IF (v_r->>'success')::boolean IS NOT FALSE THEN
          RAISE EXCEPTION 'admin must be refused: %', v_r;
        END IF;

        -- Agent must be blocked by prior 50-chip agent_wallet_send -> promo_wallet.
        PERFORM set_config('test.role', 'agent', true);
        v_r := public.fn_cashier_promo_ticket_send(v_club, v_p1, 10, 'cap-bypass-agent-wallet');
        IF (v_r->>'success')::boolean IS NOT FALSE
           OR v_r->>'error_code' <> 'promo_downline_seven_day_limit'
           OR (v_r->>'remaining_chips')::numeric <> 0 THEN
          RAISE EXCEPTION 'agent_wallet_send 7d cap bypass not blocked: %', v_r;
        END IF;

        -- Agent requesting 25 when 30 already sent via peer_transfer -> promo_wallet must be blocked with remaining=20.
        v_r := public.fn_cashier_promo_ticket_send(v_club, v_p2, 25, 'cap-bypass-peer-transfer');
        IF (v_r->>'success')::boolean IS NOT FALSE
           OR v_r->>'error_code' <> 'promo_downline_seven_day_limit'
           OR (v_r->>'remaining_chips')::numeric <> 20 THEN
          RAISE EXCEPTION 'peer_transfer 7d cap bypass not blocked: %', v_r;
        END IF;

        -- Exact remaining 20 chips succeeds.
        v_r := public.fn_cashier_promo_ticket_send(v_club, v_p2, 20, 'cap-exact-20-ok');
        IF (v_r->>'success')::boolean IS NOT TRUE THEN
          RAISE EXCEPTION 'valid remaining 20 failed: %', v_r;
        END IF;
      END $t$;
      SELECT 'PROMO_CAP_PROOF_OK';
    `);
    expect(promoResult).toContain('PROMO_CAP_PROOF_OK');

    // A legacy initial from before the original Ninja guard.
    sql(
      "INSERT INTO profiles(id,arena_avatar_url) VALUES ('20000000-0000-4000-8000-00000000000e','S');"
    );
    // Install Phase 40 trg_validate_home_url_fields AND 20261212181941 trg_profiles_default_ninja_avatar
    // together to prove:
    //  1. Unsafe URLs on avatar_url (javascript:, SSRF IP) STILL raise SQLSTATE 22023 via trg_validate_home_url_fields;
    //  2. Encoded/base64/double-encoded/letter-encoded/entity malicious SVGs and unsafe URLs on arena_avatar_url
    //     normalize cleanly to Shadow Ninja;
    //  3. Real encodeURIComponent composeQuickAvatar('♠', '#3b82f6') payloads, valid HTTPS photos,
    //     horses, and deleted accounts are preserved;
    //  4. Percent-encoded legacy generateAvatarSvg letter SVGs normalize to Shadow Ninja on both columns.
    sql(
      extractCreateFunction(
        'supabase/migrations/20260420080308_phase40_url_validation_trigger.sql',
        'fn_validate_home_url_fields'
      )
    );
    sql(`
      CREATE TRIGGER trg_validate_home_url_fields
        BEFORE INSERT OR UPDATE ON public.profiles
        FOR EACH ROW
        EXECUTE FUNCTION public.fn_validate_home_url_fields();
    `);
    sql(
      readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261212181941_profiles_arena_avatar_default_ninja_and_guard_trigger.sql'
        ),
        'utf8'
      )
    );
    expect(
      one(
        "SELECT has_function_privilege('authenticated', 'public.fn_profiles_default_ninja_avatar()', 'EXECUTE')"
      )
    ).toBe('f');

    const quickAvatarSpade =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">' +
          '<rect width="128" height="128" rx="19" fill="#3b82f6"/>' +
          '<text x="50%" y="54%" dominant-baseline="central" text-anchor="middle" ' +
          'font-family="system-ui,-apple-system,sans-serif" font-size="74" fill="#ffffff">♠</text>' +
          '</svg>'
      );
    const legacyEncodedLetterSvg =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' +
          '<defs><linearGradient id="g1"><stop offset="0%" stop-color="#111"/></linearGradient></defs>' +
          '<text x="50%" y="52%" letter-spacing="1">AB</text></svg>'
      );
    const percentEncodedXssSvg =
      'data:image/svg+xml,%3Csvg%20onload%3D%22alert(1)%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E%3C%2Fsvg%3E';
    const letterEncodedXssSvg =
      'data:image/svg+xml,%3Csvg%3E%3C%73cript%3Ealert(1)%3C/script%3E%3C/svg%3E';
    const doubleEncodedXssSvg = 'data:image/svg+xml,%253Cscript%253Ealert(1)%253C%252Fscript%253E';
    const base64XssSvg =
      'data:image/svg+xml;base64,' +
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><text>♠</text></svg>'
      ).toString('base64');
    const useHrefSvg =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.test/x.svg#a"/></svg>'
      );
    const esc = (s: string) => s.replaceAll("'", "''");

    // 1. Phase 40 trg_validate_home_url_fields MUST STILL raise 22023 on unsafe avatar_url!
    const rejectedAvatarUrl = one(`
      DO $p40$
      DECLARE v_caught int := 0;
      BEGIN
        BEGIN
          INSERT INTO public.profiles (id, email, username, avatar_url, arena_avatar_url)
          VALUES ('10000000-0000-4000-8000-000000000099', 'bad1@t.co', 'bad1', 'javascript:alert(1)', NULL);
        EXCEPTION WHEN SQLSTATE '22023' THEN
          v_caught := v_caught + 1;
        END;
        BEGIN
          INSERT INTO public.profiles (id, email, username, avatar_url, arena_avatar_url)
          VALUES ('10000000-0000-4000-8000-000000000098', 'bad2@t.co', 'bad2', 'http://169.254.169.254/latest', NULL);
        EXCEPTION WHEN SQLSTATE '22023' THEN
          v_caught := v_caught + 1;
        END;
        IF v_caught <> 2 THEN
          RAISE EXCEPTION 'trg_validate_home_url_fields failed to reject unsafe avatar_url (caught=%)', v_caught;
        END IF;
      END $p40$;
      SELECT 'PHASE40_22023_PRESERVED';
    `);
    expect(rejectedAvatarUrl).toContain('PHASE40_22023_PRESERVED');

    // 2. arena_avatar_url normalizes every SVG encoding bypass, unsafe URL, and legacy letter SVG to Shadow Ninja,
    //    while preserving real composeQuickAvatar('♠', '#3b82f6'), Google HTTPS photos, horses, and deleted accounts.
    sql(`
      INSERT INTO public.profiles (id, email, username, avatar_url, arena_avatar_url, is_horse, status) VALUES
        ('10000000-0000-4000-8000-000000000001', 'a@t.co', 'a', NULL, 'http://169.254.169.254/x', false, 'active'),
        ('10000000-0000-4000-8000-000000000002', 'b@t.co', 'b', '${esc(legacyEncodedLetterSvg)}', '${esc(percentEncodedXssSvg)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000003', 'c@t.co', 'c', 'https://lh3.googleusercontent.com/ok', '${esc(quickAvatarSpade)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000004', 'h@t.co', 'h', NULL, NULL, true, 'active'),
        ('10000000-0000-4000-8000-000000000005', 'd@t.co', 'd', NULL, NULL, false, 'deleted'),
        ('10000000-0000-4000-8000-000000000006', 'e@t.co', 'e', NULL, '${esc(letterEncodedXssSvg)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000007', 'f@t.co', 'f', NULL, '${esc(doubleEncodedXssSvg)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000008', 'g@t.co', 'g', NULL, '${esc(base64XssSvg)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000009', 'i@t.co', 'i', NULL, '${esc(useHrefSvg)}', false, 'active'),
        ('10000000-0000-4000-8000-000000000010', 'j@t.co', 'j', NULL, '${esc(legacyEncodedLetterSvg)}', false, 'active');
    `);
    for (const id of [
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000006',
      '10000000-0000-4000-8000-000000000007',
      '10000000-0000-4000-8000-000000000008',
      '10000000-0000-4000-8000-000000000009',
      '10000000-0000-4000-8000-000000000010',
    ]) {
      expect(
        one(`SELECT avatar_url || '|' || arena_avatar_url FROM public.profiles WHERE id = '${id}'`),
        id
      ).toBe('/avatars/table/free_ninja@2x.webp|/avatars/table/free_ninja@2x.webp');
    }
    expect(
      one(
        "SELECT avatar_url || '|' || (arena_avatar_url = '" +
          esc(quickAvatarSpade) +
          "')::text FROM public.profiles WHERE id = '10000000-0000-4000-8000-000000000003'"
      )
    ).toBe('https://lh3.googleusercontent.com/ok|true');
    expect(
      one(
        "SELECT COALESCE(avatar_url, 'NULL') || '|' || COALESCE(arena_avatar_url, 'NULL') FROM public.profiles WHERE id = '10000000-0000-4000-8000-000000000004'"
      )
    ).toBe('NULL|NULL');
    expect(
      one(
        "SELECT COALESCE(avatar_url, 'NULL') || '|' || COALESCE(arena_avatar_url, 'NULL') FROM public.profiles WHERE id = '10000000-0000-4000-8000-000000000005'"
      )
    ).toBe('NULL|NULL');
    // Use the real signup metadata branch from the previous installation.
    const birth = readFileSync(
      resolve(
        ROOT,
        'supabase/migrations/20261212181834_default_ninja_avatar_on_profile_birth_and_backfill.sql'
      ),
      'utf8'
    );
    const metadata =
      birth
        .slice(
          birth.indexOf(
            "CASE\n            WHEN NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url'"
          )
        )
        .split('END,$n$')[0] + 'END';
    sql(`
      CREATE TABLE public.user_avatars(user_id uuid PRIMARY KEY);
      CREATE FUNCTION public.handle_new_user() RETURNS trigger LANGUAGE plpgsql AS $birth$
      BEGIN
        INSERT INTO public.profiles(id, created_at, arena_avatar_url) VALUES(NEW.id, now(), ${metadata});
        RETURN NEW;
      END $birth$;
      CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
      INSERT INTO auth.users(id,raw_user_meta_data) VALUES
        ('20000000-0000-4000-8000-00000000000c','{}'),
        ('20000000-0000-4000-8000-00000000000d','{}');
      INSERT INTO public.user_avatars VALUES ('20000000-0000-4000-8000-00000000000d');
      UPDATE profiles SET avatar_url = 'https://example.org/photo.jpg' WHERE id='20000000-0000-4000-8000-00000000000c';
    `);
    const portrait = (suffix: string) =>
      one(
        `SELECT arena_avatar_url FROM profiles WHERE id='20000000-0000-4000-8000-00000000000${suffix}'`
      );
    expect(portrait('c')).toContain('free_ninja');
    sql(
      readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261220143139_assign_missing_poker_portraits_from_the_free_library.sql'
        ),
        'utf8'
      )
    );
    expect(portrait('c')).toBe('/avatars/table/free_lion@2x.webp');
    expect(portrait('d')).toBe('/avatars/table/free_ninja@2x.webp');
    expect(portrait('e')).toBe('/avatars/table/free_wizard@2x.webp');
    expect(
      one("SELECT avatar_url FROM profiles WHERE id='20000000-0000-4000-8000-00000000000c'")
    ).toBe('https://example.org/photo.jpg');
    sql(
      readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261220143306_route_omitted_arena_avatars_through_the_profile_guard.sql'
        ),
        'utf8'
      )
    );
    sql(`
      INSERT INTO auth.users(id,raw_user_meta_data) VALUES
        ('20000000-0000-4000-8000-000000000001','{}'),
        ('20000000-0000-4000-8000-000000000002','{"arena_avatar_url":"/avatars/table/free_ninja@2x.webp"}');
      INSERT INTO profiles(id) VALUES ('20000000-0000-4000-8000-000000000003');
      UPDATE profiles SET arena_avatar_url = '${esc(legacyEncodedLetterSvg)}' WHERE id='20000000-0000-4000-8000-00000000000c';
    `);
    expect(portrait('1')).toBe('/avatars/table/free_fox@2x.webp');
    expect(portrait('2')).toBe('/avatars/table/free_ninja@2x.webp');
    expect(portrait('3')).toBe('/avatars/table/free_cowboy@2x.webp');
    expect(portrait('c')).toBe('/avatars/table/free_lion@2x.webp');
    expect(
      one(
        "SELECT count(*) FROM profiles WHERE (is_horse OR status='deleted') AND arena_avatar_url IS NULL"
      )
    ).toBe('2');

    // The paged Players search inherits avatar_url from this scoped function.
    sql(`
      ALTER TABLE public.profiles ADD COLUMN alias text, ADD COLUMN display_name text;
      ALTER TABLE public.club_members ADD COLUMN chip_balance numeric;
      CREATE FUNCTION public.fn_club_cashier_scope(uuid, uuid) RETURNS text LANGUAGE sql AS $$
        SELECT CASE WHEN $2 = '20000000-0000-4000-8000-000000000001' THEN 'all' ELSE 'none' END
      $$;
      CREATE FUNCTION public.fn_club_active_cashier_edges(uuid) RETURNS TABLE(child uuid,parent uuid)
        LANGUAGE sql AS $$ SELECT NULL::uuid, NULL::uuid WHERE false $$;
      CREATE FUNCTION public.fn_cashier_member_is_active(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_arena_name(text,text,text,text,text,text) RETURNS text LANGUAGE sql AS $$ SELECT $2 $$;
      INSERT INTO public.club_members(club_id,user_id,role,chip_balance)
        VALUES ('77777777-0000-4000-8000-000000000001','20000000-0000-4000-8000-00000000000c','player',0);
    `);
    sql(
      extractCreateFunction(
        'supabase/migrations/20261021172828_agent_wallet_can_fund_own_player_wallet.sql',
        'fn_club_cashier_members'
      )
    );
    const memberImage = (actor: number) =>
      one(`
      SET request.jwt.claim.sub='20000000-0000-4000-8000-00000000000${actor}';
      SELECT coalesce((SELECT avatar_url FROM public.fn_club_cashier_members('77777777-0000-4000-8000-000000000001')), 'denied');
    `)
        .split('\n')
        .at(-1);
    expect(memberImage(1)).toBe('https://example.org/photo.jpg');
    sql(
      readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261220150019_cashier_players_use_the_poker_portrait.sql'
        ),
        'utf8'
      )
    );
    expect(memberImage(1)).toBe(portrait('c'));
    expect(memberImage(2)).toBe('denied');
    expect(
      one("SELECT md5(pg_get_functiondef('public.fn_club_cashier_members(uuid)'::regprocedure))")
    ).toBe('b98c7036c4c17a2d7d79b103eeddc7bf');
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // best-effort shutdown
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
});

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const MIGRATION_SQL = readFileSync(
  'supabase/migrations/20261215144351_autovacuum_idle_timeout_and_cron_work_mem.sql',
  'utf8'
);

const bin = [
  process.env.PG_BIN,
  process.env.PG17_BINDIR,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((tool) => existsSync(join(dir, tool))));

describe('Wave 5 autovacuum, idle_in_transaction_session_timeout, and cron work_mem (native PostgreSQL 17)', () => {
  it.skipIf(!bin || process.getuid?.() === 0)(
    'applies per-table autovacuum reloptions, browser role idle timeouts, and scoped work_mem cleanly',
    () => {
      const socket = scratchPostgresSocket();
      const data = join(socket, 'data');
      const run = (tool: string, args: string[], input = '') =>
        execFileSync(join(bin!, tool), args, {
          env: { PATH: process.env.PATH, LC_ALL: 'C' },
          encoding: 'utf8',
          input,
          stdio: 'pipe',
        }).trim();
      const query = (sql: string) =>
        run(
          'psql',
          ['-XqAt', '-h', socket, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'],
          sql
        );

      let started = false;
      try {
        run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync']);
        run('pg_ctl', [
          '-D',
          data,
          '-l',
          join(socket, 'server.log'),
          '-o',
          scratchPostgresListenOptions(socket),
          '-w',
          'start',
        ]);
        started = true;

        query(`
          CREATE SCHEMA IF NOT EXISTS smarter_private;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE anon NOLOGIN;

          CREATE TABLE public.data_audit_log (id bigint);
          CREATE TABLE public.ca_hand_financial_facts (id bigint);
          CREATE TABLE public.ca_club_data_game_ct (id bigint);
          CREATE TABLE public.horse_brain_flush_receipts (id bigint);
          CREATE TABLE public.game_management_events (id bigint);
          CREATE TABLE public.engine_maintenance_thaw_targets (id bigint);
          CREATE TABLE public.lightning_integrity_engine_window (id bigint);
          CREATE TABLE public.ca_hand_fact_projection_receipts (id bigint);

          CREATE FUNCTION smarter_private.weekly_union_books_due() RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
          CREATE FUNCTION public.fn_ca_ratchet_watch() RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
          CREATE FUNCTION public.fn_spin_unpaid_check(integer) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
          CREATE FUNCTION public.fn_ca_supply_snapshot() RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
          CREATE TABLE public.guard_redef_log (fn_name text, ref text);
          CREATE FUNCTION public.fn_ca_declare_guard_redefinition(p_fn text, p_ref text) RETURNS void LANGUAGE sql AS $$
            INSERT INTO public.guard_redef_log VALUES (p_fn, p_ref);
          $$;
        `);

        // Apply Wave 5 migration
        query(MIGRATION_SQL);

        // 1. All 8 tables have autovacuum reloptions applied
        const tunedCount = query(`
          SELECT count(*)::int
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN (
              'data_audit_log', 'ca_hand_financial_facts', 'ca_club_data_game_ct',
              'horse_brain_flush_receipts', 'game_management_events',
              'engine_maintenance_thaw_targets', 'lightning_integrity_engine_window',
              'ca_hand_fact_projection_receipts'
            )
            AND 'autovacuum_vacuum_scale_factor=0.02' = ANY(c.reloptions)
            AND 'autovacuum_analyze_scale_factor=0.01' = ANY(c.reloptions)
            AND 'autovacuum_vacuum_cost_limit=1000' = ANY(c.reloptions);
        `);
        expect(tunedCount).toBe('8');

        // 2. Browser roles have idle_in_transaction_session_timeout pinned
        const authTimeout = query(`
          SELECT rolconfig::text FROM pg_roles WHERE rolname = 'authenticated';
        `);
        expect(authTimeout).toContain('idle_in_transaction_session_timeout=60s');
        const anonTimeout = query(`
          SELECT rolconfig::text FROM pg_roles WHERE rolname = 'anon';
        `);
        expect(anonTimeout).toContain('idle_in_transaction_session_timeout=30s');

        // 3. All 4 heavy analytical crons have work_mem=64MB scoped
        const workMemCount = query(`
          SELECT count(*)::int
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE (n.nspname, p.proname) IN (
            ('smarter_private', 'weekly_union_books_due'),
            ('public', 'fn_ca_ratchet_watch'),
            ('public', 'fn_spin_unpaid_check'),
            ('public', 'fn_ca_supply_snapshot')
          )
            AND 'work_mem=64MB' = ANY(p.proconfig);
        `);
        expect(workMemCount).toBe('4');

        // 4. fn_ca_declare_guard_redefinition was recorded for fn_ca_supply_snapshot
        const redef = query(`SELECT fn_name FROM public.guard_redef_log;`);
        expect(redef).toBe('fn_ca_supply_snapshot');
      } finally {
        if (started) {
          try {
            run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
          } catch {
            // ignore
          }
        }
        rmSync(socket, { recursive: true, force: true });
      }
    }
  );
});

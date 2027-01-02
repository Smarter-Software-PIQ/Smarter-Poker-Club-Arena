import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrationCorpus } from '../helpers/migrationCorpus';
import { startScratchDatabase, type ScratchDatabase } from '../helpers/scratchDatabase';

/** DEVICE ROWS ARE WRITTEN BY THE SERVER (2027-01-02), on real PostgreSQL, as an ordinary signed-in player. */
const MIG = migrationCorpus().find((m) =>
  m.name.endsWith('_device_evidence_is_written_by_the_server.sql')
)!;
const P = 'a0000000-0000-4000-8000-000000000001';
const OTHER = 'a0000000-0000-4000-8000-000000000002';
const S = 'b0000000-0000-4000-8000-000000000001';
const S_OTHER = 'b0000000-0000-4000-8000-000000000002';
let db: ScratchDatabase;
const listed = (id = P) => db.asPlayer(id, `SELECT count(*) FROM public.user_sessions;`);

beforeAll(() => {
  db = startScratchDatabase('device-rows');
  db.sql(`
    CREATE TABLE public.user_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, device_name text,
      ip_address inet, user_agent text, last_active timestamptz, created_at timestamptz DEFAULT now());
    ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
    CREATE POLICY users_delete_own_sessions ON public.user_sessions FOR DELETE USING ((SELECT auth.uid())=user_id);
    CREATE POLICY users_insert_own_sessions ON public.user_sessions FOR INSERT WITH CHECK ((SELECT auth.uid())=user_id);
    CREATE POLICY users_read_own_sessions ON public.user_sessions FOR SELECT USING ((SELECT auth.uid())=user_id);
    CREATE POLICY users_update_own_sessions ON public.user_sessions FOR UPDATE USING ((SELECT auth.uid())=user_id);
    CREATE TABLE public.user_devices (id uuid DEFAULT gen_random_uuid(), user_id uuid, device_id text, last_active timestamptz);
    ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
    CREATE POLICY user_devices_self_select ON public.user_devices FOR SELECT TO authenticated USING (user_id=(SELECT auth.uid()));
    CREATE POLICY user_devices_self_update ON public.user_devices FOR UPDATE TO authenticated USING (user_id=(SELECT auth.uid()));
    GRANT ALL ON public.user_sessions, public.user_devices TO anon, authenticated, service_role;
    INSERT INTO public.user_sessions(id,user_id,device_name,ip_address,last_active) VALUES
      ('${S}','${P}','Phone','192.0.2.1','2027-01-01'),('${S_OTHER}','${OTHER}','Phone','192.0.2.1','2027-01-01');
    INSERT INTO public.user_devices(user_id,device_id) VALUES ('${P}','d1');
  `);
  db.sql(MIG.sql);
}, 120_000);
afterAll(() => db?.stop());

it('a player reads his devices and writes none', () => {
  expect(listed()).toBe('1');
  for (const statement of [
    `INSERT INTO public.user_sessions(user_id,device_name) VALUES ('${P}','x')`,
    `UPDATE public.user_sessions SET ip_address='203.0.113.9'`,
    `UPDATE public.user_devices SET device_id='x'`,
    `INSERT INTO public.user_devices(user_id,device_id) VALUES ('${P}','x')`,
    `DELETE FROM public.user_devices`,
  ])
    expect(() => db.asPlayer(P, `${statement};`)).toThrow(/permission denied/);
});

it('removing a device from the list works and keeps the row, and only his own', () => {
  db.asPlayer(P, `DELETE FROM public.user_sessions WHERE id='${S}' AND user_id='${P}';`);
  db.asPlayer(P, `DELETE FROM public.user_sessions WHERE id='${S_OTHER}';`);
  expect(listed()).toBe('0');
  expect(listed(OTHER)).toBe('1');
  expect(
    db.sql(
      `SELECT host(ip_address)||'/'||(removed_at IS NOT NULL) FROM public.user_sessions WHERE id='${S}'`
    )
  ).toBe('192.0.2.1/true');
  expect(db.sql(`SELECT removed_at IS NULL FROM public.user_sessions WHERE id='${S_OTHER}'`)).toBe(
    't'
  );
});

it('a device used again is listed again, and the server can still delete a row', () => {
  db.sql(
    `SET ROLE service_role; UPDATE public.user_sessions SET last_active=now(), user_agent='x' WHERE id='${S}';`
  );
  expect(listed()).toBe('1');
  db.sql(`DELETE FROM public.user_sessions WHERE user_id='${P}'`);
  expect(db.sql(`SELECT count(*) FROM public.user_sessions WHERE user_id='${P}'`)).toBe('0');
});

it('no later migration gives the browser the rows back, or drops the keeper', () => {
  for (const later of migrationCorpus().filter(
    (m) => m.name > MIG.name && /user_sessions|user_devices/.test(m.sql)
  )) {
    const sql = later.sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
    expect(sql, later.name).not.toMatch(
      /GRANT [^;]*(INSERT|UPDATE|DELETE|ALL)[^;]* ON [^;]*\b(user_sessions|user_devices)\b[^;]* TO [^;]*(anon|authenticated|PUBLIC)/i
    );
    expect(sql, later.name).not.toMatch(
      /(DROP|DISABLE) TRIGGER [^;]*user_sessions_removed_keeps_the_row/i
    );
  }
});

-- The two request tables as production has them, and what the union doors read and write (2027-01-02).
-- The notifications table carries its columns and keys; its delivery triggers are proved by their own suites.
SET check_function_bodies = off;
CREATE TABLE public.ca_money_rpc_registry (proname text PRIMARY KEY, status text NOT NULL DEFAULT 'approved', notes text, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    message text,
    data jsonb DEFAULT '{}'::jsonb,
    read boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    is_read boolean DEFAULT false,
    action_url text,
    metadata jsonb DEFAULT '{}'::jsonb,
    actor_id uuid,
    link text,
    read_at timestamp with time zone
);
CREATE TABLE public.ca_cert_accounts (
    user_id uuid NOT NULL,
    reason text NOT NULL,
    tagged_at timestamp with time zone DEFAULT now() NOT NULL,
    active boolean DEFAULT true NOT NULL
);
COMMENT ON TABLE public.ca_cert_accounts IS 'Zero-drift phase 4: known cert/test/bot accounts, segregated in supply and revenue reporting. Registry rows plus the zero-UUID pattern (fn_ca_is_cert_account) identify the fleet even when harness accounts are recreated.';
CREATE TABLE public.union_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    union_id uuid NOT NULL,
    club_id uuid NOT NULL,
    applicant_user_id uuid NOT NULL,
    club_name text NOT NULL,
    club_code integer,
    member_count integer DEFAULT 0,
    message text,
    status text DEFAULT 'pending'::text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    review_note text,
    CONSTRAINT union_applications_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);
CREATE TABLE public.union_leave_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    union_id uuid NOT NULL,
    club_id uuid NOT NULL,
    requester_user_id uuid NOT NULL,
    club_name text NOT NULL,
    club_code integer,
    reason text,
    status text DEFAULT 'pending'::text NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    CONSTRAINT union_leave_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'denied'::text])))
);
ALTER TABLE ONLY public.ca_cert_accounts
    ADD CONSTRAINT ca_cert_accounts_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_union_id_club_id_status_key UNIQUE (union_id, club_id, status) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE ONLY public.union_leave_requests
    ADD CONSTRAINT union_leave_requests_pkey PRIMARY KEY (id);
CREATE INDEX idx_union_applications_club_id_fk ON public.union_applications USING btree (club_id);
CREATE INDEX idx_union_leave_requests_club_id_fk ON public.union_leave_requests USING btree (club_id);
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_applicant_user_id_fkey FOREIGN KEY (applicant_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_club_id_fkey FOREIGN KEY (club_id) REFERENCES public.clubs(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.union_applications
    ADD CONSTRAINT union_applications_union_id_fkey FOREIGN KEY (union_id) REFERENCES public.unions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.union_leave_requests
    ADD CONSTRAINT union_leave_requests_club_id_fkey FOREIGN KEY (club_id) REFERENCES public.clubs(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.union_leave_requests
    ADD CONSTRAINT union_leave_requests_requester_user_id_fkey FOREIGN KEY (requester_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.union_leave_requests
    ADD CONSTRAINT union_leave_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.union_leave_requests
    ADD CONSTRAINT union_leave_requests_union_id_fkey FOREIGN KEY (union_id) REFERENCES public.unions(id) ON DELETE CASCADE;
ALTER TABLE public.ca_cert_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY club_owner_can_apply ON public.union_applications FOR INSERT WITH CHECK (((applicant_user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM public.clubs c
  WHERE ((c.id = union_applications.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY club_owner_can_view_own_applications ON public.union_applications FOR SELECT USING (((applicant_user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM public.clubs
  WHERE ((clubs.id = union_applications.club_id) AND (clubs.owner_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY requester_insert_leave_request ON public.union_leave_requests FOR INSERT WITH CHECK (((requester_user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM public.clubs c
  WHERE ((c.id = union_leave_requests.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY requester_view_leave_requests ON public.union_leave_requests FOR SELECT USING ((requester_user_id = ( SELECT auth.uid() AS uid)));
ALTER TABLE public.union_applications ENABLE ROW LEVEL SECURITY;
CREATE POLICY union_applications_applicant_update ON public.union_applications FOR UPDATE USING (((( SELECT auth.uid() AS uid) = applicant_user_id) OR (( SELECT auth.role() AS role) = 'service_role'::text)));
ALTER TABLE public.union_leave_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY union_leave_requests_owner_update ON public.union_leave_requests FOR UPDATE USING (((( SELECT auth.uid() AS uid) = requester_user_id) OR (( SELECT auth.role() AS role) = 'service_role'::text)));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.union_applications, public.union_leave_requests TO anon, authenticated;
CREATE OR REPLACE FUNCTION public.fn_accounting_invoice_party_users(p_kind text, p_id uuid)
 RETURNS TABLE(user_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 -- The people of record behind one party of an accounting transfer: the same
 -- rule as fn_accounting_party_users, without its caller filter. For invoice
 -- delivery only; no browser role may execute it. A deleted account and a
 -- departed membership are never people of record (owner, 2026-10-16 and
 -- 2026-11-14).
 SELECT DISTINCT p.id FROM public.profiles p WHERE p.status IS DISTINCT FROM 'deleted'
  AND NOT public.fn_ca_reserved_certification_identity(p.id) AND p.id IN (
  SELECT p_id WHERE p_kind IN('agent','player')
  UNION SELECT c.owner_id FROM public.clubs c WHERE p_kind='club' AND c.id=p_id
  UNION SELECT m.user_id FROM public.club_members m WHERE p_kind='club' AND m.club_id=p_id
   AND m.role IN('owner','co_owner','admin') AND COALESCE(m.status,'active') IN('active','approved')
   AND m.membership_lifecycle_status='active'
  UNION SELECT u.owner_id FROM public.unions u WHERE p_kind='union' AND u.id=p_id
  UNION SELECT a.user_id FROM public.union_admins a WHERE p_kind='union' AND a.union_id=p_id
   AND public.fn_union_overseer_of_record(p_id,a.user_id)
 );
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_is_fixture_account(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND COALESCE(p.is_horse, false))
    AND (
      p_user_id::text LIKE '00000000-0000-0000-0000-%'
      OR EXISTS (SELECT 1 FROM public.ca_cert_accounts c WHERE c.user_id = p_user_id AND c.active)
      OR EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id AND u.email LIKE '%.invalid')
    );
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND (p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
         OR p.email LIKE 'club-create-cert-%@smarter-poker.invalid')
       AND NOT COALESCE(p.is_horse, false)
       AND NOT COALESCE(p.is_admin, false)
  )
$function$
;
CREATE OR REPLACE FUNCTION public.fn_union_overseer_of_record(p_union_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_union_id IS NOT NULL AND p_user_id IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.union_id = p_union_id AND a.user_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = p_union_id AND COALESCE(c.is_union, false) AND c.owner_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.club_members m
                WHERE m.club_id = p_union_id AND m.user_id = p_user_id
                  AND m.role IN ('owner','co_owner','admin')
                  AND m.status IN ('active','approved'))
  );
$function$
;

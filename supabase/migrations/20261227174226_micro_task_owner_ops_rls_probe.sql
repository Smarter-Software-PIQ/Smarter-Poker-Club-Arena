CREATE TABLE public.micro_task_owner_ops_probe (id integer PRIMARY KEY);
ALTER TABLE public.micro_task_owner_ops_probe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.micro_task_owner_ops_probe FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.micro_task_owner_ops_probe TO service_role;
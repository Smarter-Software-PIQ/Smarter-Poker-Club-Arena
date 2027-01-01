CREATE TABLE public.micro_task_owner_ops_fn_probe (provider text PRIMARY KEY);
CREATE FUNCTION public.fn_micro_task_owner_ops_fn_probe() RETURNS public.micro_task_owner_ops_fn_probe LANGUAGE sql AS $$ SELECT NULL::public.micro_task_owner_ops_fn_probe $$;
ALTER TABLE public.micro_task_owner_ops_fn_probe ENABLE ROW LEVEL SECURITY;
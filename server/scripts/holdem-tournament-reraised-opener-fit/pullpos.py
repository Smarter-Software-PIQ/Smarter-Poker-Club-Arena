"""read-only: preflop public action seats + pattern for the fit node ids (position count). usage: pullpos.py part nparts"""
import subprocess, os, sys
L = '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa'
ids = open('pull/ids.txt').read().split(); part, nparts = int(sys.argv[1]), int(sys.argv[2]); CH = 3000
chunks = [ids[i:i + CH] for i in range(0, len(ids), CH)]
for ci, ch in enumerate(chunks):
    if ci % nparts != part: continue
    fn = f'pull/p{ci:03d}.json'
    if os.path.exists(fn): continue
    sql = """select coalesce(json_agg(json_build_array(h.id,
      (select string_agg(case x.v->>'action' when 'fold' then 'f' when 'raise' then 'r' when 'all_in' then 'j' when 'call' then 'c' when 'check' then 'k' else 'x' end, '' order by x.o) from jsonb_array_elements(h.actions) with ordinality x(v, o) where x.v->>'stage' = 'preflop' and x.v ? 'publicNode'),
      (select string_agg(x.v->>'seat', ',' order by x.o) from jsonb_array_elements(h.actions) with ordinality x(v, o) where x.v->>'stage' = 'preflop' and x.v ? 'publicNode'))), '[]')
      from hand_history h where h.id = any('{%s}'::uuid[]);""" % ','.join(ch)
    q = f'pull/q{part}.sql'; open(q, 'w').write(sql)
    for k in range(6):
        r = subprocess.run([L + '/audit-trn2/data/psql.sh', q], capture_output=True, text=True)
        out = r.stdout.strip()
        if r.returncode == 0 and out:
            open(fn, 'w').write(out[out.find('['):]); break
        print('retry', ci, r.stderr[:200], flush=True)
    else: sys.exit('failed')
    print('ok', ci, len(chunks), flush=True)
print('DONE', flush=True)

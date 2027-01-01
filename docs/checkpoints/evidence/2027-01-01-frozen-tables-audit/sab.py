# writes a sabotaged copy of a function, as the newest migration in this tree defines it
import re,sys,glob
out,name,*pairs=sys.argv[1:]
best=None
for f in sorted(glob.glob('supabase/migrations/*.sql')):
    if '20991231' in f: continue
    s=open(f).read()
    for m in re.finditer(r'(?m)^CREATE (?:OR REPLACE )?FUNCTION (?:\w+\.)?%s\s*\('%name,s):
        b=s[m.start():]; t=re.search(r'\bAS\s+(\$\w*\$)',b); e=b.index(t[1],t.end())+len(t[1]); best=(f,b[:e])
f,b=best
b=re.sub('^CREATE (OR REPLACE )?FUNCTION','CREATE OR REPLACE FUNCTION',b)
for i in range(0,len(pairs),2):
    a=pairs[i].encode().decode('unicode_escape') if '\\n' in pairs[i] else pairs[i]
    n=len(re.findall(a,b)); assert n>=1,(name,'no match',pairs[i])
    b=re.sub(a,pairs[i+1],b,count=1)
open(out,'w').write(b+';\n'); print(name,f.split('/')[-1],len(b))

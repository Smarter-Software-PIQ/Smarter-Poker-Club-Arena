"""The newest text of a database function: the last migration that writes it out whole.

A proof that runs one named migration stops proving anything the day a later migration rewrites the function. These proofs
ask here instead, so a later rewrite is what they run. An anchored edit (EXECUTE replace(pg_get_functiondef(...))) cannot be
followed as text; `edits_since` names it so the proof can refuse to answer for a body it has not seen.
"""
import re
from pathlib import Path

MIGRATIONS = Path(__file__).resolve().parents[2] / 'supabase/migrations'


def _files():
    return sorted(f for f in MIGRATIONS.glob('*.sql') if re.match(r'\d{14}_', f.name))


def newest(name):
    """(file name, whole CREATE OR REPLACE statement) of public.<name>."""
    head = re.compile(r'CREATE (?:OR REPLACE )?FUNCTION public\.' + name + r'\s*\(', re.I)
    for f in reversed(_files()):
        text = f.read_text()
        found = list(head.finditer(text))
        if not found:
            continue
        a = found[-1].start()
        tag = re.search(r'\bAS\s+(\$\w*\$)', text[a:])
        body = a + tag.end()
        b = text.index(tag[1], body) + len(tag[1])
        return f.name, re.sub(r'^CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION', text[a:b], flags=re.I) + ';\n'
    raise SystemExit(f'COULD NOT TELL: no migration writes public.{name}')


def edits_since(name, file):
    """Later migrations that rewrite the live body in place instead of writing it out."""
    edit = re.compile(r"pg_get_functiondef\(\s*'public\." + name + r'\b')
    return [f.name for f in _files() if f.name > file and edit.search(f.read_text()) and re.search(r'EXECUTE\s+(?!FUNCTION|ON\b|PROCEDURE)', f.read_text())]


def newest_all(names):
    out = []
    for name in names:
        file, text = newest(name)
        later = edits_since(name, file)
        if later:
            raise SystemExit(f'COULD NOT TELL: {later} edits public.{name} in place after {file}; write it out whole or teach this proof the edit')
        out.append(text)
    return '\n'.join(out)

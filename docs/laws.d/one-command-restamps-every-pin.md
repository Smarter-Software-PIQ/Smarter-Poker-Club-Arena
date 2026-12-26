# tests/one-command-restamps-every-pin.law.test.ts

`restamp-source-bindings.py` moves every source pin of a reviewed change at once, follows a binding that pins another, reads the hosted manifests, and never rewrites an earlier record (2026-12-26).

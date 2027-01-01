# tests/tournament-archive-seeks-visible-scopes.law.test.ts

Tournament Archive must seek completed events by readable club or union before merging the latest 100. A global scan timed out for members with no events. The PostgreSQL test checks indexed reads under row security, anonymous denial, private events, union precedence, filters before the limit, empty results and deterministic ordering.

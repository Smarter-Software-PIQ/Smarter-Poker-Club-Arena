# tests/an-embed-names-its-foreign-key.law.test.ts

`club_members` points at `profiles` twice, so a select that embeds one in the other names the foreign key; the live embed check fails on 300 (PGRST201) as well as 400, and reports what it could not judge.

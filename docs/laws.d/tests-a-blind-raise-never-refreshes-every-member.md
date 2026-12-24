# tests/a-blind-raise-never-refreshes-every-member.law.test.ts

A blind level rewrites the stakes of every table of an event under the event's settlement lock, so that change alone never signals the seated members.

The same file holds the class: a later migration that adds a trigger on `public.tables` which a blind raise fires must declare `-- @blind-raise-cost: <trigger> <why it is constant per table>`.

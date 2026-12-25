# tests/a-chat-line-at-an-anonymous-table-is-refused.law.test.ts

A browser account cannot write a table_chat line at an anonymous (or unknown) table, so no chat row ever names its author where seats are anonymous: a RESTRICTIVE INSERT policy asks fn_ca_chat_table_hides_identity, which does not depend on the account reading the tables row, and no later migration drops it (2026-12-09).

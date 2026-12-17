# tests/a-per-message-visibility-helper-keeps-its-plan.law.test.ts

Every public helper called from the Messages inbox visibility chain
(`fn_messenger_accounting_threads`, `fn_messenger_message_visible_to`,
`fn_messenger_invoice_visible_to`, `fn_accounting_correction_legacy_identity`)
must keep a cached plan: a `LANGUAGE sql` helper with `SECURITY DEFINER` or a
`SET` clause is re-planned on every call and ran once per message (1.87 s for
the owner's inbox on 2026-12-17). Write such helpers in plpgsql. Introduced by
migration 20261217162105.

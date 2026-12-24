# tests/a-client-never-ships-terms-production-refuses.law.test.ts

Before the publisher touches the origin it asks the live `fn_ca_accept_terms_revision` whether it accepts the terms revision this client sends. A refusal or an unreadable answer stops the publication and opens a Production Alerts row.

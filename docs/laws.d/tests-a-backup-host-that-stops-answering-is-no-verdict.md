# tests/a-backup-host-that-stops-answering-is-no-verdict.law.test.ts

A Backup host that stops answering mid-certification (ssh transport loss, no certificate) publishes `error` naming the host, never a refusal of the build.

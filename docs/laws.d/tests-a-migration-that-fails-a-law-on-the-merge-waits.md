# tests/a-migration-that-fails-a-law-on-the-merge-waits.law.test.ts

The required status `Migration merge window` stays failure, inside an open window too, for a pull request that adds or changes a migration while `Laws pass on the merge with current main` reads failure on its head; pending, error or no verdict never hold, and a written outage override still opens. The failure of 2026-12-23: #14120 merged with a stale list function although that status had named the law, the installer refused it, and later migrations waited behind it.

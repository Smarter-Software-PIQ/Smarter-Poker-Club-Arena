# tests/a-release-workflow-asks-github-for-the-newest-success.law.test.ts

A release workflow that wants the newest successful run asks GitHub with status=success, never searches a page of runs (2026-12-25 04:00 kept serving when ten running runs filled the page).

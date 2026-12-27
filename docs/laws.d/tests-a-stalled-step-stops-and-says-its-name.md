# tests/a-stalled-step-stops-and-says-its-name.law.test.ts

Every step of ci.yml that builds, downloads a build or runs a suite has its own time limit, about three times what it takes; the build download is asked for twice. On December 24 to 26, 2026 a build stood still for up to nine minutes in every run and nothing failed.
